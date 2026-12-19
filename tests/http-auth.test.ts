import type { AddressInfo } from "net";
import type { Server } from "http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "~/app";
import { resetDb, makeUser } from "./helpers";

// End-to-end over real HTTP: the Express adapter, cookies, CSRF origin check and session revocation.
let server: Server;
let base = "";
const ORIGIN = "https://rideprod-client-side.vercel.app";

beforeAll(async () => {
  await resetDb();
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const cookieOf = (res: Response) => (res.headers.getSetCookie().find((c) => c.startsWith("rp_access=")) ?? "").split(";")[0]!;

async function login(email: string, password: string, origin = ORIGIN) {
  return fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ email, password }) });
}

describe("HTTP auth", () => {
  it("logs in with an HTTP-only cookie and never returns the password hash", async () => {
    const u = await makeUser("TRAINER", { password: "Passw0rd!" });
    const res = await login(u.email, "Passw0rd!");
    expect(res.status).toBe(200);
    const raw = res.headers.getSetCookie().find((c) => c.startsWith("rp_access="))!;
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Lax/i);
    const body = await res.text();
    expect(body).not.toMatch(/passwordHash|\$2[aby]\$/);

    const s = await fetch(`${base}/api/auth/session`, { headers: { cookie: cookieOf(res) } }).then((r) => r.json());
    expect(s.data.user).toMatchObject({ id: u.id, role: "TRAINER" });
  });

  it("rejects a wrong password with 401 and no cookie", async () => {
    const u = await makeUser("TRAINER", { password: "Passw0rd!" });
    const res = await login(u.email, "Wrong-pass1");
    expect(res.status).toBe(401);
    expect(cookieOf(res)).toBe("");
  });

  it("answers CORS only for the website, with credentials", async () => {
    const ask = (origin: string) => fetch(`${base}/api/auth/login`, { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" } });
    const good = await ask(ORIGIN);
    expect([good.status, good.headers.get("access-control-allow-origin"), good.headers.get("access-control-allow-credentials")]).toEqual([204, ORIGIN, "true"]);
    expect((await ask("https://evil.example")).headers.get("access-control-allow-origin")).toBeNull();
  });

  it("explains a body that is not JSON, or too large", async () => {
    const send = (body: string) => fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body });
    const bad = await send("{oops");
    expect([bad.status, (await bad.json()).error.message]).toEqual([400, "Request body must be valid JSON."]);
    expect((await send(JSON.stringify({ email: "x".repeat(1_100_000) }))).status).toBe(413);
  });

  it("blocks state-changing requests from another origin (CSRF)", async () => {
    const u = await makeUser("TRAINER", { password: "Passw0rd!" });
    const res = await login(u.email, "Passw0rd!", "https://evil.example");
    expect(res.status).toBe(403);
  });

  it("ignores a forged cookie and a client-supplied role", async () => {
    const res = await fetch(`${base}/api/views/admin-users`, { headers: { cookie: "rp_access=forged.token.value", "x-role": "ADMIN" } });
    expect(res.status).toBe(401);
  });

  it("keeps trainers out of admin data even when signed in", async () => {
    const u = await makeUser("TRAINER", { password: "Passw0rd!" });
    const c = cookieOf(await login(u.email, "Passw0rd!"));
    const res = await fetch(`${base}/api/views/admin-users`, { headers: { cookie: c } });
    expect(res.status).toBe(403);
  });

  it("logout clears the cookie", async () => {
    const u = await makeUser("TRAINER", { password: "Passw0rd!" });
    const c = cookieOf(await login(u.email, "Passw0rd!"));
    const out = await fetch(`${base}/api/auth/logout`, { method: "POST", headers: { cookie: c, origin: ORIGIN } });
    expect(out.status).toBe(200);
    expect(out.headers.getSetCookie().join(";")).toMatch(/rp_access=;.*Max-Age=0/i);
  });

  it("a password change signs out older sessions but keeps the current one", async () => {
    const u = await makeUser("TRAINER", { password: "Passw0rd!" });
    const oldCookie = cookieOf(await login(u.email, "Passw0rd!"));
    await new Promise((r) => setTimeout(r, 5));
    const current = cookieOf(await login(u.email, "Passw0rd!"));
    const change = await fetch(`${base}/api/users/me/password`, {
      method: "POST",
      headers: { cookie: current, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "Passw0rd!", newPassword: "N3w-Passw0rd!", confirmPassword: "N3w-Passw0rd!" }),
    });
    expect(change.status).toBe(200);
    const fresh = cookieOf(change);
    expect(fresh).not.toBe("");

    const oldS = await fetch(`${base}/api/auth/session`, { headers: { cookie: oldCookie } }).then((r) => r.json());
    expect(oldS.data.user).toBeNull();
    const newS = await fetch(`${base}/api/auth/session`, { headers: { cookie: fresh } }).then((r) => r.json());
    expect(newS.data.user?.id).toBe(u.id);
  });

  it("returns a JSON 404 for unknown API routes", async () => {
    const res = await fetch(`${base}/api/nope`);
    expect(res.status).toBe(404);
    expect((await res.json()).success).toBe(false);
  });
});
