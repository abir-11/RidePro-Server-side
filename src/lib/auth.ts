import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";
import { prisma } from "./prisma";
import { verifyPassword } from "./password";
import { rateLimit } from "./rate-limit";
import { env } from "./env";
import { AppError } from "./errors";

export const SESSION_COOKIE = "dm_session";
const SHORT_SESSION_SECONDS = 60 * 60 * 12; // 12 hours without "remember me"
const LONG_SESSION_SECONDS = 60 * 60 * 24 * 30; // 30 days with "remember me"

let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= bcrypt.hash("timing-equaliser", 12));
const key = () => new TextEncoder().encode(env.sessionSecret);

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(200),
  remember: z.boolean().optional(),
});

/** Verifies credentials (rate limited, timing-safe) and returns the user to sign in. */
export async function authenticate(input: z.infer<typeof loginSchema>, ip: string) {
  const [byIp, byEmail] = await Promise.all([rateLimit(`login:ip:${ip}`, 20, 15 * 60), rateLimit(`login:email:${input.email}`, 8, 15 * 60)]);
  if (!byIp.allowed || !byEmail.allowed) throw new AppError("RATE_LIMITED", "Too many sign-in attempts. Please wait a few minutes and try again.");
  const user = await prisma.user.findFirst({
    where: { email: { equals: input.email, mode: "insensitive" }, deletedAt: null },
    select: { id: true, name: true, email: true, role: true, status: true, passwordHash: true },
  });
  // Always run a bcrypt comparison so response time does not reveal whether the email exists.
  const ok = await verifyPassword(input.password, user?.passwordHash ?? (await getDummyHash()));
  if (!user || !ok) throw new AppError("UNAUTHORIZED", "Incorrect email or password.");
  if (user.status === "SUSPENDED") throw new AppError("FORBIDDEN", "This account has been suspended. Please contact support.");
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

export async function createSessionToken(userId: string, remember: boolean) {
  const maxAge = remember ? LONG_SESSION_SECONDS : SHORT_SESSION_SECONDS;
  const token = await new SignJWT({ t: Date.now() }).setProtectedHeader({ alg: "HS256" }).setSubject(userId).setIssuedAt().setExpirationTime(`${maxAge}s`).sign(key());
  return { token, maxAge };
}

/** Returns the user id from a valid, unexpired token, or null. */
export async function readSessionToken(token: string | undefined): Promise<{ userId: string; issuedAtMs: number } | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(), { algorithms: ["HS256"] });
    return payload.sub ? { userId: payload.sub, issuedAtMs: typeof payload.t === "number" ? payload.t : (payload.iat ?? 0) * 1000 } : null;
  } catch {
    return null;
  }
}

export function sessionCookie(token: string, maxAge: number) {
  return [`${SESSION_COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`, env.cookieSecure ? "Secure" : ""].filter(Boolean).join("; ");
}

export function clearedSessionCookie() {
  return [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0", env.cookieSecure ? "Secure" : ""].filter(Boolean).join("; ");
}

export function readCookie(header: string | null, name: string) {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}
