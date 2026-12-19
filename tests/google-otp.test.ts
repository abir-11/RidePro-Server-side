import type { Server } from "http";
import type { AddressInfo } from "net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { startFakes } from "./fakes";
import { makeUser, resetDb } from "./helpers";
import { prisma } from "~/config/database";

// The whole sign-in over real HTTP: Google redirect, ID token checks, emailed code, cookies, refresh and sign-out.
let fakes: Awaited<ReturnType<typeof startFakes>>;
let server: Server;
let base = "";
let ip = 0;
const ORIGIN = "https://rideprod-client-side.vercel.app";

beforeAll(async () => {
  fakes = await startFakes();
  const { createApp } = await import("~/app");
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await fakes.stop();
});
beforeEach(async () => {
  await resetDb();
  fakes.mails.length = 0;
  fakes.state.mailDown = false;
  ip++;
});

/** A browser: keeps cookies, follows nothing. */
class Browser {
  jar = new Map<string, string>();
  raw: string[] = [];
  ip = `10.0.${ip}.${Math.floor(Math.random() * 250)}`;
  async go(path: string, init: { method?: string; body?: unknown; origin?: string } = {}) {
    const res = await fetch(base + path, {
      method: init.method ?? "GET",
      redirect: "manual",
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), origin: init.origin ?? ORIGIN, "x-forwarded-host": new URL(ORIGIN).host, "x-forwarded-for": this.ip, ...(init.body ? { "content-type": "application/json" } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    this.raw = res.headers.getSetCookie();
    for (const c of this.raw) {
      const [, k, v] = /^([^=]+)=([^;]*)/.exec(c)!;
      if (/Max-Age=0/.test(c)) this.jar.delete(k!);
      else this.jar.set(k!, v!);
    }
    return res;
  }
  async google(claims: Record<string, unknown>, next?: string) {
    const start = await this.go(`/api/auth/google${next ? `?next=${encodeURIComponent(next)}` : ""}`);
    const back = await this.go(fakes.approve(start.headers.get("location")!, claims));
    return back.headers.get("location")!.replace(ORIGIN, "");
  }
  verify = (code: string) => this.go("/api/auth/otp/verify", { method: "POST", body: { code } });
  session = async () => (await (await this.go("/api/auth/session")).json()).data;
}
const rina = { sub: "google-1", email: "Rina@Gmail.test", name: "Rina Akter" };
const signIn = async (claims: Record<string, unknown> = rina) => {
  const b = new Browser();
  expect(await b.google(claims)).toBe("/verify-code");
  const res = await b.verify(fakes.codeFor(String(claims.email).toLowerCase())!);
  expect(res.status).toBe(200);
  return b;
};

describe("Google sign-in with an emailed code", () => {
  it("creates one USER account only after the code, then sets both cookies", async () => {
    const b = new Browser();
    expect(await b.google(rina, "/book?bike=x")).toBe("/verify-code");
    // Nothing exists and nobody is signed in before the code.
    expect(await prisma.user.count()).toBe(0);
    expect([...b.jar.keys()]).toEqual(["rp_otp"]);
    expect((await b.session()).user).toBeNull();

    const code = fakes.codeFor("rina@gmail.test")!;
    const status = await b.go("/api/auth/otp");
    const statusText = await status.text();
    expect(statusText).not.toContain(code);
    expect(statusText).not.toContain("rina@gmail.test");
    const res = await b.verify(code);
    const body = await res.text();
    expect(JSON.parse(body).data).toMatchObject({ user: { email: "rina@gmail.test", role: "USER", isNew: true }, next: "/book?bike=x" });
    const access = b.raw.find((c) => c.startsWith("rp_access="))!, refresh = b.raw.find((c) => c.startsWith("rp_refresh="))!;
    for (const c of [access, refresh]) expect(c).toMatch(/Path=\/; HttpOnly; SameSite=Lax/);
    expect(access).toContain("Max-Age=21600");
    expect(refresh).toContain("Max-Age=86400");
    expect(body).not.toContain(b.jar.get("rp_access")!);
    expect((await b.session()).user).toMatchObject({ role: "USER", emailVerified: true });
    const row = await prisma.user.findFirstOrThrow();
    expect(row).toMatchObject({ googleId: "google-1", passwordHash: null });
    expect((await prisma.otpChallenge.findFirstOrThrow()).codeHash).toBeNull();
  });

  it("stores the code only as a hash, for five minutes", async () => {
    const b = new Browser();
    await b.google(rina);
    const c = await prisma.otpChallenge.findFirstOrThrow();
    expect(JSON.stringify(c)).not.toContain(fakes.codeFor("rina@gmail.test"));
    expect(c.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(300_000);
    expect(c.expiresAt.getTime() - Date.now()).toBeGreaterThan(290_000);
  });

  it("links an existing account by email instead of creating a second one", async () => {
    const u = await makeUser("USER", { password: "OldPass123" });
    const b = await signIn({ sub: "g-2", email: u.email.toUpperCase(), name: "X" });
    expect((await b.session()).user.id).toBe(u.id);
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.user.findFirstOrThrow()).toMatchObject({ googleId: "g-2", passwordHash: expect.any(String) });
    await signIn({ sub: "g-2", email: u.email, name: "X" });
    expect(await prisma.user.count()).toBe(1);
  });

  it("drops a password that was set before the address was confirmed", async () => {
    const u = await makeUser("USER", { password: "OldPass123", verified: false });
    await signIn({ sub: "g-9", email: u.email, name: "X" });
    expect(await prisma.user.findFirstOrThrow()).toMatchObject({ googleId: "g-9", passwordHash: null });
  });

  it("keeps the role and password of trainers and admins", async () => {
    const t = await makeUser("TRAINER", { password: "Trainer123" });
    const b = await signIn({ sub: "g-3", email: t.email, name: "T" });
    expect((await b.session()).user.role).toBe("TRAINER");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: t.id } })).passwordHash).not.toBeNull();
  });

  it("refuses suspended and deleted accounts, and a second Google account on one email", async () => {
    const s = await makeUser("USER");
    await prisma.user.update({ where: { id: s.id }, data: { status: "SUSPENDED" } });
    expect(await new Browser().google({ sub: "a", email: s.email, name: "S" })).toBe("/login?error=suspended");
    const d = await makeUser("USER");
    await prisma.user.update({ where: { id: d.id }, data: { deletedAt: new Date() } });
    expect(await new Browser().google({ sub: "b", email: d.email, name: "D" })).toBe("/login?error=closed");
    await signIn();
    expect(await new Browser().google({ ...rina, sub: "other" })).toBe("/login?error=linked");
    expect(fakes.mails).toHaveLength(1);
  });

  it("rejects forged or wrong ID tokens", async () => {
    for (const bad of [{ aud: "someone-else" }, { iss: "https://evil.example" }, { nonce: "replayed" }, { exp: "-1h" }]) expect(await new Browser().google({ ...rina, ...bad })).toBe("/login?error=google");
    expect(await new Browser().google({ ...rina, email_verified: false })).toBe("/login?error=unverified");
    expect(await prisma.otpChallenge.count()).toBe(0);
  });

  it("rejects a callback with another browser's state, and cancelled sign-ins", async () => {
    const a = new Browser(), b = new Browser();
    const link = fakes.approve((await a.go("/api/auth/google")).headers.get("location")!, rina);
    await b.go("/api/auth/google");
    expect((await b.go(link)).headers.get("location")).toBe(`${ORIGIN}/login?error=expired`);
    expect((await a.go("/api/auth/google/callback?error=access_denied")).headers.get("location")).toBe(`${ORIGIN}/login?error=cancelled`);
  });

  it("sends the right request to Google and never leaks the secret", async () => {
    const res = await new Browser().go("/api/auth/google?next=https://evil.example");
    const q = new URL(res.headers.get("location")!).searchParams;
    expect(q.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/google/callback`);
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(res.headers.get("location")! + res.headers.getSetCookie().join()).not.toContain("test-secret");
    const { safeNextPath } = await import("~/shared/safe-path");
    for (const p of ["https://evil.example", "//evil.example", "/\\evil.example", "/api/auth/logout", "javascript:alert(1)"]) expect(safeNextPath(p)).toBeNull();
    expect(safeNextPath("/book?bike=a&x=1")).toBe("/book?bike=a&x=1");
  });

  it("counts wrong codes, locks after five, and a new code replaces the old one", async () => {
    const b = new Browser();
    await b.google(rina);
    const first = fakes.codeFor("rina@gmail.test")!;
    const wrong = first === "000000" ? "111111" : "000000";
    const r1 = await (await b.verify(wrong)).json();
    expect(r1.error).toMatchObject({ code: "BAD_REQUEST", details: { reason: "invalid", attemptsLeft: 4 } });
    // Parallel guesses cannot get more than five tries together.
    await Promise.all(Array.from({ length: 8 }, () => b.verify(wrong)));
    expect((await prisma.otpChallenge.findFirstOrThrow()).attempts).toBe(5);
    expect((await (await b.verify(first)).json()).error.details.reason).toBe("locked");
    expect((await b.session()).user).toBeNull();

    expect((await b.go("/api/auth/otp/resend", { method: "POST" })).status).toBe(429); // one minute between codes
    await prisma.otpChallenge.updateMany({ data: { lastSentAt: new Date(Date.now() - 61_000) } });
    const resent = await b.go("/api/auth/otp/resend", { method: "POST" });
    const text = await resent.text();
    expect(resent.status).toBe(200);
    const second = fakes.codeFor("rina@gmail.test")!;
    expect(text).not.toContain(second);
    if (second !== first) expect((await b.verify(first)).status).toBe(400);
    expect((await b.verify(second)).status).toBe(200);
    expect((await b.verify(second)).status).toBe(401); // single use
  });

  it("rejects an expired code", async () => {
    const b = new Browser();
    await b.google(rina);
    await prisma.otpChallenge.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await (await b.verify(fakes.codeFor("rina@gmail.test")!)).json()).error.details.reason).toBe("expired");
    expect(await prisma.user.count()).toBe(0);
  });

  it("stops the sign-in when the email cannot be sent", async () => {
    fakes.state.mailDown = true;
    const b = new Browser();
    expect(await b.google(rina)).toBe("/login?error=email");
    expect(b.jar.has("rp_otp")).toBe(false);
  });

  it("limits how many codes one address can get", async () => {
    let last = "";
    for (let i = 0; i < 9; i++) last = await new Browser().google(rina);
    expect(last).toBe("/login?error=rate");
    expect(fakes.mails).toHaveLength(8);
  });

  it("never writes a code to the log", async () => {
    const out: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a) => void out.push(a.join(" "))));
    const b = await signIn();
    await b.session();
    spies.forEach((s) => s.mockRestore());
    expect(out.join("\n")).not.toContain(fakes.codeFor("rina@gmail.test"));
    // Also when email is not set up in development.
    const env = { ...process.env };
    Object.assign(process.env, { NODE_ENV: "development", EMAIL_USER: "" });
    const info = vi.spyOn(console, "info").mockImplementation((...a) => void out.push(a.join(" ")));
    const { sendEmail } = await import("~/modules/email/email.service");
    await sendEmail({ to: "a@b.test", subject: "s", text: "code 424242", secret: true });
    info.mockRestore();
    Object.assign(process.env, env);
    expect(out.join("\n")).toContain("[content hidden]");
    expect(out.join("\n")).not.toContain("424242");
  });
});

describe("access and refresh tokens", () => {
  const refresh = (b: Browser) => b.go("/api/auth/refresh", { method: "POST" });

  it("refreshes with a new secret and keeps parallel tabs signed in", async () => {
    const b = await signIn();
    const old = b.jar.get("rp_refresh")!;
    b.jar.delete("rp_access");
    expect(await b.session()).toEqual({ user: null, canRefresh: true });
    const tabs = Array.from({ length: 5 }, () => Object.assign(new Browser(), { jar: new Map(b.jar) }));
    const results = await Promise.all(tabs.map(refresh));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(tabs.filter((t) => t.jar.get("rp_refresh") !== old)).toHaveLength(1); // rotated exactly once
    for (const t of tabs) expect((await t.session()).user?.email).toBe("rina@gmail.test");
  });

  it("ends the session when an old refresh token comes back later", async () => {
    const b = await signIn();
    const stolen = Object.assign(new Browser(), { jar: new Map(b.jar) });
    await refresh(b);
    await prisma.refreshSession.updateMany({ data: { rotatedAt: new Date(Date.now() - 120_000) } });
    const r = await refresh(stolen);
    expect(r.status).toBe(401);
    expect(stolen.jar.has("rp_refresh")).toBe(false);
    expect((await b.session()).user).toBeNull();
    expect((await refresh(b)).status).toBe(401);
    expect((await prisma.refreshSession.findFirstOrThrow()).revokedReason).toBe("REUSED");
  });

  it("refuses expired, unknown and cross-site refreshes", async () => {
    const b = await signIn();
    expect((await b.go("/api/auth/refresh", { method: "POST", origin: "https://evil.example" })).status).toBe(403);
    await prisma.refreshSession.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await refresh(b)).status).toBe(401);
    const x = new Browser();
    x.jar.set("rp_refresh", "abcdefghijkl.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect((await refresh(x)).status).toBe(401);
    // A refresh token is not an access token, and the other way round.
    const y = await signIn();
    const a = y.jar.get("rp_access")!;
    y.jar.set("rp_access", y.jar.get("rp_refresh")!);
    y.jar.set("rp_refresh", a);
    expect((await y.session()).user).toBeNull();
    expect((await refresh(y)).status).toBe(401);
  });

  it("sign-out ends the session on the server, so copied cookies stop working", async () => {
    const b = await signIn();
    const copy = Object.assign(new Browser(), { jar: new Map(b.jar) });
    expect((await b.go("/api/auth/logout", { method: "POST" })).status).toBe(200);
    expect(b.jar.size).toBe(0);
    expect((await copy.session()).user).toBeNull();
    expect((await refresh(copy)).status).toBe(401);
  });

  it("suspending an account blocks its open session and its refresh", async () => {
    const b = await signIn();
    await prisma.user.updateMany({ data: { status: "SUSPENDED" } });
    expect((await b.session()).user).toBeNull();
    expect((await refresh(b)).status).toBe(401);
  });

  it("marks cookies Secure in production", async () => {
    const { buildCookie } = await import("~/modules/auth/session.service");
    const before = { ...process.env };
    Object.assign(process.env, { NODE_ENV: "production" });
    delete process.env.COOKIE_SECURE;
    expect(buildCookie("x", "1", 5)).toContain("; Secure");
    process.env.NODE_ENV = before.NODE_ENV;
    expect(buildCookie("x", "1", 5)).not.toContain("Secure");
  });
});
