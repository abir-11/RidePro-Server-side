import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";
import { prisma, type Tx } from "./prisma";
import { verifyPassword } from "./password";
import { rateLimit } from "./rate-limit";
import { env } from "./env";
import { clientIp } from "./client-ip";
import { AppError } from "./errors";
import { createToken, hashToken } from "./tokens";

/**
 * Sessions use two HTTP-only cookies:
 *  - the access cookie, a signed token that lasts 6 hours and is checked on every request;
 *  - the refresh cookie, a random secret that lasts 1 day and gets a new pair of cookies.
 * The refresh secret changes every time it is used and only its hash is stored (RefreshSession),
 * so signing out, suspending an account or changing a password ends sessions at once.
 */
export const ACCESS_COOKIE = "rp_access";
export const REFRESH_COOKIE = "rp_refresh";
export const ACCESS_SECONDS = 60 * 60 * 6;
export const REFRESH_SECONDS = 60 * 60 * 24;
/** Tabs that refresh at the same moment all send the same old secret. It stays usable this long after a change. */
const ROTATION_GRACE_MS = 60_000;

let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= bcrypt.hash("timing-equaliser", 12));
const key = () => new TextEncoder().encode(env.sessionSecret);

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(200),
});

/**
 * Email and password sign-in for trainers and administrators (rate limited, timing-safe).
 * Students only sign in with Google.
 */
export async function authenticate(input: z.infer<typeof loginSchema>, ip: string) {
  const [byIp, byEmail] = await Promise.all([rateLimit(`login:ip:${ip}`, 20, 15 * 60), rateLimit(`login:email:${input.email}`, 8, 15 * 60)]);
  if (!byIp.allowed || !byEmail.allowed) throw new AppError("RATE_LIMITED", "Too many sign-in attempts. Please wait a few minutes and try again.");
  const user = await prisma.user.findFirst({
    where: { email: { equals: input.email, mode: "insensitive" }, deletedAt: null },
    select: { id: true, name: true, email: true, role: true, status: true, passwordHash: true },
  });
  // Always run a bcrypt comparison so response time does not reveal whether the email exists.
  const ok = await verifyPassword(input.password, user?.passwordHash ?? (await getDummyHash()));
  if (!user?.passwordHash || !ok) throw new AppError("UNAUTHORIZED", "Incorrect email or password.");
  if (user.status === "SUSPENDED") throw new AppError("FORBIDDEN", "This account has been suspended. Please contact support.");
  if (user.role === "USER") throw new AppError("FORBIDDEN", "Student accounts sign in with Google. Use the Continue with Google button.");
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

// ───────────────────────── Tokens ─────────────────────────

const signAccess = (userId: string, sessionId: string) =>
  new SignJWT({ sid: sessionId, t: Date.now() }).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setAudience("access").setIssuedAt().setExpirationTime(`${ACCESS_SECONDS}s`).sign(key());

/** Returns the claims of a valid, unexpired access token, or null. */
export async function readAccessToken(token: string | undefined): Promise<{ userId: string; sessionId: string; issuedAtMs: number } | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(), { algorithms: ["HS256"], audience: "access" });
    return payload.sub && typeof payload.sid === "string" ? { userId: payload.sub, sessionId: payload.sid, issuedAtMs: typeof payload.t === "number" ? payload.t : (payload.iat ?? 0) * 1000 } : null;
  } catch {
    return null;
  }
}

/** Short-lived signed data that must come back unchanged, such as the state of a Google sign-in. */
export const signPayload = (audience: string, data: Record<string, unknown>, seconds: number) =>
  new SignJWT(data).setProtectedHeader({ alg: "HS256" }).setAudience(audience).setIssuedAt().setExpirationTime(`${seconds}s`).sign(key());
export async function readPayload(audience: string, token: string | undefined) {
  if (!token) return null;
  try {
    return (await jwtVerify(token, key(), { algorithms: ["HS256"], audience })).payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

// ───────────────────────── Sessions ─────────────────────────

type Client = { ip?: string | null; userAgent?: string | null };
export const clientOf = (req: Request): Client => ({ ip: clientIp(req), userAgent: req.headers.get("user-agent")?.slice(0, 300) ?? null });

/** Signs a user in on one browser. Only call this after every sign-in step has succeeded. */
export async function startSession(userId: string, client: Client = {}) {
  const { token, hash } = createToken();
  const s = await prisma.refreshSession.create({
    data: { userId, tokenHash: hash, expiresAt: new Date(Date.now() + REFRESH_SECONDS * 1000), ipAddress: client.ip ?? null, userAgent: client.userAgent ?? null },
    select: { id: true },
  });
  const access = await signAccess(userId, s.id);
  return { sessionId: s.id, access, refresh: `${s.id}.${token}`, cookies: [accessCookie(access), refreshCookie(`${s.id}.${token}`)] };
}

const splitRefresh = (value: string | undefined) => {
  const m = /^([a-z0-9]{10,40})\.([\w-]{20,100})$/i.exec(value ?? "");
  return m ? { id: m[1]!, hash: hashToken(m[2]!) } : null;
};

/** Exchanges a refresh cookie for new cookies, or returns null when the person has to sign in again. */
export async function refreshCookies(value: string | undefined, now = new Date()): Promise<string[] | null> {
  const given = splitRefresh(value);
  if (!given) return null;
  const s = await prisma.refreshSession.findUnique({ where: { id: given.id }, include: { user: { select: { status: true, deletedAt: true } } } });
  if (!s || s.revokedAt || s.expiresAt <= now || s.user.status !== "ACTIVE" || s.user.deletedAt) return null;
  if (s.tokenHash === given.hash) {
    const next = createToken();
    const r = await prisma.refreshSession.updateMany({
      where: { id: s.id, tokenHash: given.hash, revokedAt: null },
      data: { tokenHash: next.hash, previousTokenHash: given.hash, rotatedAt: now, expiresAt: new Date(now.getTime() + REFRESH_SECONDS * 1000) },
    });
    const access = accessCookie(await signAccess(s.userId, s.id));
    // Nothing updated: another tab changed the secret a moment ago and its response sets the new cookie.
    return r.count ? [access, refreshCookie(`${s.id}.${next.token}`)] : [access];
  }
  if (s.previousTokenHash === given.hash) {
    if (now.getTime() - s.rotatedAt.getTime() <= ROTATION_GRACE_MS) return [accessCookie(await signAccess(s.userId, s.id))];
    // An old secret that shows up later was copied. End the session for everyone who has it.
    await prisma.refreshSession.update({ where: { id: s.id }, data: { revokedAt: now, revokedReason: "REUSED" } });
    console.warn(`[auth] refresh token reuse detected, session ${s.id} revoked`);
  }
  return null;
}

/** Ends the session of this browser. Works with either cookie, also when the access token has expired. */
export async function endSession(cookieHeader: string | null) {
  const refresh = splitRefresh(readCookie(cookieHeader, REFRESH_COOKIE));
  const access = await readAccessToken(readCookie(cookieHeader, ACCESS_COOKIE));
  const or = [...(refresh ? [{ id: refresh.id, OR: [{ tokenHash: refresh.hash }, { previousTokenHash: refresh.hash }] }] : []), ...(access ? [{ id: access.sessionId }] : [])];
  if (or.length) await prisma.refreshSession.updateMany({ where: { OR: or, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: "SIGNED_OUT" } });
}

/** Signs a user out everywhere. */
export const revokeSessions = (userId: string, reason: string, db: Tx = prisma) =>
  db.refreshSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: reason } });

/** Removes rows nobody needs any more. Safe to run at any time. */
export async function purgeExpiredAuth(now = new Date()) {
  const day = 86_400_000;
  await prisma.otpChallenge.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - day) } } });
  await prisma.refreshSession.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 7 * day) } } });
}

// ───────────────────────── Cookies ─────────────────────────

/** Cookie attributes in one place. SameSite=Lax is needed because Google sends people back to us. */
export function buildCookie(name: string, value: string, maxAge: number, path = "/") {
  return [`${name}=${value}`, `Path=${path}`, "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`, env.cookieDomain ? `Domain=${env.cookieDomain}` : "", env.cookieSecure ? "Secure" : ""].filter(Boolean).join("; ");
}
const accessCookie = (v: string) => buildCookie(ACCESS_COOKIE, v, ACCESS_SECONDS);
const refreshCookie = (v: string) => buildCookie(REFRESH_COOKIE, v, REFRESH_SECONDS);
/** Also clears the cookie of the previous version of the site. */
export const clearedSessionCookies = () => [buildCookie(ACCESS_COOKIE, "", 0), buildCookie(REFRESH_COOKIE, "", 0), "dm_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"];
export const setCookies = (cookies: string[]): [string, string][] => cookies.map((c) => ["Set-Cookie", c]);

export function readCookie(header: string | null, name: string) {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k !== name) continue;
    try {
      return decodeURIComponent(v.join("="));
    } catch {
      return undefined;
    }
  }
  return undefined;
}
