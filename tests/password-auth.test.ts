import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "~/config/database";
import { hashPassword } from "~/shared/password";
import { startFakes } from "./fakes";
import { makeUser, resetDb } from "./helpers";
import { ORIGIN, startServer } from "./server";

// Email and password signup and login over real HTTP, with codes read from a local mail server.
let fakes: Awaited<ReturnType<typeof startFakes>>;
let api: Awaited<ReturnType<typeof startServer>>;
let n = 0;

beforeAll(async () => {
  fakes = await startFakes();
  api = await startServer();
});
afterAll(async () => {
  await api.stop();
  await fakes.stop();
});
beforeEach(async () => {
  await resetDb();
  fakes.mails.length = 0;
  fakes.state.mailDown = false;
});

class Browser {
  jar = new Map<string, string>();
  ip = `10.1.${Math.floor(n++ / 250)}.${n % 250}`;
  async post(path: string, body: unknown = {}) {
    const res = await fetch(`${api.base}/api/auth${path}`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": this.ip, cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") }, body: JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) {
      const [, k, v] = /^([^=]+)=([^;]*)/.exec(c)!;
      if (/Max-Age=0/.test(c)) this.jar.delete(k!);
      else this.jar.set(k!, v!);
    }
    const json = await res.json();
    return { status: res.status, data: json.data, error: json.error, raw: JSON.stringify(json) };
  }
  signup = (extra: Record<string, unknown> = {}) => this.post("/register", { name: "Rina Akter", email: "rina@mail.test", password: GOOD, confirmPassword: GOOD, ...extra });
  login = (email: string, password: string, next?: string) => this.post("/login", { email, password, next });
  verify = (code: string) => this.post("/otp/verify", { code });
}
const GOOD = "Strong-pass1";
const code = (email = "rina@mail.test") => fakes.codeFor(email)!;

describe("signup", () => {
  it("creates the account only after the emailed code, with a bcrypt hash", async () => {
    const b = new Browser();
    const r = await b.signup({ email: " Rina@Mail.test ", next: "/book?bike=x", role: "ADMIN" });
    expect([r.status, r.data]).toEqual([201, { verify: true }]);
    expect(await prisma.user.count()).toBe(0);
    expect([...b.jar.keys()]).toEqual(["rp_otp"]);
    const waiting = await prisma.otpChallenge.findFirstOrThrow();
    expect(waiting).toMatchObject({ purpose: "SIGNUP", googleId: null });
    expect(JSON.stringify(waiting)).not.toMatch(new RegExp(`${GOOD}|${code()}`));
    expect((await new Browser().login("rina@mail.test", GOOD)).status).toBe(401); // not active yet

    const v = await b.verify(code());
    expect(v.data).toMatchObject({ user: { email: "rina@mail.test", role: "USER", isNew: true }, next: "/book?bike=x" });
    const u = await prisma.user.findFirstOrThrow();
    expect(u.passwordHash).toMatch(/^\$2[aby]\$12\$/);
    expect(u.emailVerified).not.toBeNull();
    expect((await prisma.otpChallenge.findFirstOrThrow()).passwordHash).toBeNull();
    expect(b.jar.has("rp_access") && b.jar.has("rp_refresh")).toBe(true);
    expect((await new Browser().login("RINA@mail.test", GOOD)).data.user).toMatchObject({ id: u.id, role: "USER" });
  });

  it("explains invalid input for each field", async () => {
    const b = new Browser();
    expect((await b.signup({ email: "not-an-email" })).error.details.fieldErrors.email).toEqual(["Enter a valid email address"]);
    for (const [password, message] of [["Sh0rt!", /8 characters/], ["alllower1!", /uppercase/], ["ALLUPPER1!", /lowercase/], ["NoNumbers!", /number/], ["NoSymbol12", /symbol/]] as const)
      expect((await b.signup({ password, confirmPassword: password })).error.details.fieldErrors.password.join()).toMatch(message);
    expect((await b.signup({ confirmPassword: "Other-pass1" })).error.details.fieldErrors.confirmPassword).toEqual(["Passwords do not match"]);
    expect(fakes.mails).toHaveLength(0);
  });

  it("says when the email already has an account, also when it is closed or uses Google", async () => {
    const u = await makeUser("USER");
    const taken = await new Browser().signup({ email: u.email.toUpperCase() });
    expect([taken.status, taken.error.message, taken.error.details]).toEqual([409, "An account with this email already exists. Log in instead.", { field: "email" }]);
    await prisma.user.create({ data: { name: "G", email: "g@mail.test", googleId: "g1", emailVerified: new Date() } });
    expect((await new Browser().signup({ email: "g@mail.test" })).status).toBe(409);
    await prisma.user.update({ where: { id: u.id }, data: { deletedAt: new Date() } });
    expect((await new Browser().signup({ email: u.email })).error.message).toMatch(/closed account/);
    expect(fakes.mails).toHaveLength(0);
  });

  it("lets the owner take over a student account an administrator prepared", async () => {
    const u = await prisma.user.create({ data: { name: "Prepared", email: "rina@mail.test", profile: { create: {} } } });
    const b = new Browser();
    await b.signup();
    expect((await b.verify(code())).data.user.id).toBe(u.id);
    expect(await prisma.user.count()).toBe(1);
  });

  it("makes one account when two signups of one address finish", async () => {
    const a = new Browser(), b = new Browser();
    await a.signup();
    const first = code();
    await b.signup({ password: "Other-pass2", confirmPassword: "Other-pass2" });
    // The second signup replaced the first one.
    expect((await a.verify(first)).status).toBe(401);
    expect((await b.verify(code())).status).toBe(200);
    expect(await prisma.user.count()).toBe(1);
  });

  it("refuses wrong, expired and reused codes, and reports a mail outage", async () => {
    const b = new Browser();
    await b.signup();
    const right = code();
    expect((await b.verify(right === "000000" ? "111111" : "000000")).error.details).toMatchObject({ reason: "invalid", attemptsLeft: 4 });
    await prisma.otpChallenge.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    expect((await b.verify(right)).error.details.reason).toBe("expired");
    expect((await new Browser().verify(right)).status).toBe(401); // another browser
    expect(await prisma.user.count()).toBe(0);
    fakes.state.mailDown = true;
    expect((await new Browser().signup({ email: "other@mail.test" })).error.details.reason).toBe("email");
  });

  it("limits signups from one address", async () => {
    const b = new Browser();
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await b.signup({ email: "bad" })).status;
    expect(last).toBe(429);
  });
});

describe("login", () => {
  it("names the field that is wrong", async () => {
    const u = await makeUser("USER", { password: GOOD });
    const b = new Browser();
    expect((await b.login("nobody@mail.test", GOOD)).error).toMatchObject({ message: "We could not find an account with this email address.", details: { field: "email" } });
    expect((await b.login(u.email, "Wrong-pass1")).error).toMatchObject({ message: "Incorrect password. Please try again.", details: { field: "password" } });
    await prisma.user.update({ where: { id: u.id }, data: { passwordHash: null } });
    expect((await b.login(u.email, GOOD)).error.message).toMatch(/Continue with Google/);
    expect(b.jar.size).toBe(0);
  });

  it("stops suspended accounts, and guessing", async () => {
    const u = await makeUser("USER", { password: GOOD });
    await prisma.user.update({ where: { id: u.id }, data: { status: "SUSPENDED" } });
    expect((await new Browser().login(u.email, GOOD)).status).toBe(403);
    for (let i = 0; i < 8; i++) await new Browser().login(u.email, "Wrong-pass1"); // from other addresses too
    expect((await new Browser().login(u.email, GOOD)).status).toBe(429);
  });

  it("asks an unconfirmed student for a code, and then confirms the address", async () => {
    const u = await makeUser("USER", { password: GOOD, verified: false });
    const b = new Browser();
    expect((await b.login(u.email, GOOD, "//evil.example")).data).toEqual({ user: null, verify: true });
    expect([...b.jar.keys()]).toEqual(["rp_otp"]);
    const v = await b.verify(code(u.email));
    expect(v.data).toMatchObject({ user: { id: u.id, isNew: false }, next: null });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).emailVerified).not.toBeNull();
  });

  it("drops a waiting login when the password changes before the code", async () => {
    const u = await makeUser("USER", { password: GOOD, verified: false });
    const b = new Browser();
    await b.login(u.email, GOOD);
    await prisma.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword("Changed-1!") } });
    expect((await b.verify(code(u.email))).status).toBe(401);
    expect(b.jar.has("rp_access")).toBe(false);
  });
});
