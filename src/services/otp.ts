import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { OtpChallenge } from "@prisma/client";
import { prisma, type Tx } from "~/lib/prisma";
import { env } from "~/lib/env";
import { AppError } from "~/lib/errors";
import { buildCookie, readCookie, revokeSessions } from "~/lib/auth";
import { rateLimit } from "~/lib/rate-limit";
import { createToken, hashToken } from "~/lib/tokens";
import { brandedHtml, brandedText, sendEmail } from "~/lib/email";
import { saveFile, sniffMime } from "~/lib/storage";
import { SignInFailure, type GoogleIdentity } from "./google";
import { notify, notifyAdmins } from "./notifications";

/**
 * Second step of a Google sign-in: a 6-digit code sent by email.
 * No session exists until the code is verified. The code is only stored as a keyed hash, works once,
 * for 5 minutes and 5 tries, and a new code replaces the old one.
 */
const OTP_COOKIE = "rp_otp";
const CHALLENGE_SECONDS = 30 * 60;
export const CODE_SECONDS = 5 * 60;
export const RESEND_SECONDS = 60;
export const MAX_ATTEMPTS = 5;
const MAX_SENDS = 5;

const codeHash = (challengeId: string, code: string) => createHmac("sha256", env.sessionSecret).update(`otp:${challengeId}:${code}`).digest("hex");
const newCode = () => randomInt(0, 1_000_000).toString().padStart(6, "0");
export const otpCookie = (token: string) => buildCookie(OTP_COOKIE, token, CHALLENGE_SECONDS, "/api/auth");
export const clearedOtpCookie = () => buildCookie(OTP_COOKIE, "", 0, "/api/auth");
const maskEmail = (e: string) => e.replace(/^(.{1,2})[^@]*(?=@)/, (_, a: string) => `${a}•••`);

async function findAccount(identity: { googleId: string; email: string }, db: Tx = prisma) {
  const byGoogle = await db.user.findUnique({ where: { googleId: identity.googleId } });
  return byGoogle ?? db.user.findFirst({ where: { email: { equals: identity.email, mode: "insensitive" } } });
}

function assertUsable(u: { status: string; deletedAt: Date | null; googleId: string | null } | null, googleId: string) {
  if (!u) return;
  if (u.deletedAt) throw new SignInFailure("closed");
  if (u.status === "SUSPENDED") throw new SignInFailure("suspended");
  if (u.googleId && u.googleId !== googleId) throw new SignInFailure("linked");
}

async function sendCode(c: OtpChallenge): Promise<"sent" | "rate" | "failed"> {
  if (!(await rateLimit(`otp-send:${c.email}`, 8, 60 * 60)).allowed) return "rate";
  const code = newCode();
  // Saved before sending: from here on the earlier code no longer works.
  await prisma.otpChallenge.update({ where: { id: c.id }, data: { codeHash: codeHash(c.id, code), expiresAt: new Date(Date.now() + CODE_SECONDS * 1000), attempts: 0, sendCount: { increment: 1 }, lastSentAt: new Date() } });
  const content = {
    title: "Your verification code",
    lines: [`Hi ${c.name},`, "Enter this code to finish signing in to RidePro. It works for 5 minutes and can be used once."],
    code,
    footnote: "If you did not try to sign in, ignore this email and do not share the code. RidePro staff will never ask for it.",
  };
  const r = await sendEmail({ to: c.email, subject: "Your RidePro verification code", text: brandedText(content), html: brandedHtml(content), secret: true });
  if (r.status === "accepted") return "sent";
  console.error(`[otp] code not sent: ${r.status === "skipped" ? r.reason : r.code}`);
  await prisma.otpChallenge.update({ where: { id: c.id }, data: { codeHash: null } });
  return "failed";
}

/** Starts the code step for an identity Google has just confirmed. */
export async function startChallenge(identity: GoogleIdentity, next: string | null, ip: string) {
  if (!(await rateLimit(`otp-start:${ip}`, 20, 15 * 60)).allowed) throw new SignInFailure("rate");
  assertUsable(await findAccount(identity), identity.googleId);
  await prisma.otpChallenge.updateMany({ where: { email: identity.email, consumedAt: null }, data: { consumedAt: new Date(), codeHash: null } });
  const { token, hash } = createToken();
  const c = await prisma.otpChallenge.create({ data: { ...identity, nextPath: next, tokenHash: hash, expiresAt: new Date(), ipAddress: ip } });
  const sent = await sendCode(c);
  if (sent !== "sent") throw new SignInFailure(sent === "rate" ? "rate" : "email");
  return token;
}

const restart = () => new AppError("UNAUTHORIZED", "This sign-in has expired. Please continue with Google again.", { reason: "restart" });

async function currentChallenge(req: Request) {
  const token = readCookie(req.headers.get("cookie"), OTP_COOKIE);
  const c = token ? await prisma.otpChallenge.findUnique({ where: { tokenHash: hashToken(token) } }) : null;
  if (!c || c.consumedAt || c.createdAt.getTime() + CHALLENGE_SECONDS * 1000 < Date.now()) throw restart();
  return c;
}

const timing = (c: OtpChallenge) => ({
  email: maskEmail(c.email),
  expiresInSeconds: c.codeHash ? Math.max(0, Math.round((c.expiresAt.getTime() - Date.now()) / 1000)) : 0,
  resendInSeconds: c.lastSentAt ? Math.max(0, Math.ceil((c.lastSentAt.getTime() + RESEND_SECONDS * 1000 - Date.now()) / 1000)) : 0,
  attemptsLeft: Math.max(0, MAX_ATTEMPTS - c.attempts),
});

/** What the code page shows: a masked address and the timers. Never the code. */
export const challengeStatus = async (req: Request) => timing(await currentChallenge(req));

export async function resendCode(req: Request) {
  const c = await currentChallenge(req);
  const wait = timing(c).resendInSeconds;
  if (wait > 0) throw new AppError("RATE_LIMITED", `Please wait ${wait} seconds before asking for another code.`, { reason: "cooldown", resendInSeconds: wait });
  if (c.sendCount >= MAX_SENDS) throw new AppError("RATE_LIMITED", "Too many codes were sent. Please continue with Google again later.", { reason: "limit" });
  const r = await sendCode(c);
  if (r === "rate") throw new AppError("RATE_LIMITED", "Too many codes were sent to this address. Please try again in an hour.", { reason: "limit" });
  if (r === "failed") throw new AppError("INTERNAL_ERROR", "We could not send the email. Please try again in a moment.", { reason: "email" });
  return timing(await prisma.otpChallenge.findUniqueOrThrow({ where: { id: c.id } }));
}

/** Checks the code. Returns the signed-in account; the caller then starts the session. */
export async function verifyCode(req: Request, code: string, ip: string) {
  const c = await currentChallenge(req);
  const limits = await Promise.all([rateLimit(`otp-verify:ip:${ip}`, 30, 15 * 60), rateLimit(`otp-verify:${c.email}`, 20, 15 * 60)]);
  if (limits.some((l) => !l.allowed)) throw new AppError("RATE_LIMITED", "Too many attempts. Please wait 15 minutes and try again.", { reason: "limit" });
  if (!c.codeHash || c.expiresAt <= new Date()) throw new AppError("BAD_REQUEST", "This code has expired. Request a new one.", { reason: "expired" });
  // The try is counted before the comparison, so parallel guesses cannot get extra tries.
  const counted = await prisma.otpChallenge.updateMany({ where: { id: c.id, codeHash: c.codeHash, consumedAt: null, attempts: { lt: MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } });
  if (!counted.count) throw new AppError("BAD_REQUEST", "Too many wrong codes. Request a new one.", { reason: "locked", attemptsLeft: 0 });
  if (!timingSafeEqual(Buffer.from(codeHash(c.id, code), "hex"), Buffer.from(c.codeHash, "hex"))) {
    const left = Math.max(0, MAX_ATTEMPTS - c.attempts - 1);
    throw new AppError("BAD_REQUEST", left ? `That code is not correct. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong codes. Request a new one.", { reason: left ? "invalid" : "locked", attemptsLeft: left });
  }
  const claimed = await prisma.otpChallenge.updateMany({ where: { id: c.id, codeHash: c.codeHash, consumedAt: null }, data: { consumedAt: new Date(), codeHash: null } });
  if (!claimed.count) throw restart();
  try {
    return { user: await signInAccount(c), next: c.nextPath };
  } catch (e) {
    if (e instanceof SignInFailure) throw new AppError("FORBIDDEN", "This account cannot sign in. Please contact support.", { reason: e.reason });
    throw e;
  }
}

/** Finds, links or creates the account. One Google account and one email address always mean one user. */
async function signInAccount(c: OtpChallenge) {
  const { user, isNew } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`account:${c.email}`}))`;
    const found = await findAccount(c, tx);
    assertUsable(found, c.googleId);
    const now = new Date();
    if (!found) {
      const user = await tx.user.create({ data: { name: c.name, email: c.email, googleId: c.googleId, role: "USER", emailVerified: now, lastLoginAt: now, profile: { create: {} } } });
      await notify({ userId: user.id, type: "AUTH", title: "Welcome to RidePro", body: "Your account is ready. Choose a bike or course to book your first session.", link: "/book" }, tx);
      await notifyAdmins({ type: "NEW_USER", title: "New student registered", body: `${user.name} (${user.email}) signed up with Google.`, link: `/dashboard/admin/users?q=${encodeURIComponent(user.email)}` }, tx);
      return { user, isNew: true };
    }
    const linking = !found.googleId;
    // Students no longer use passwords. A password set before the email was proven must not survive either.
    const dropPassword = linking && !!found.passwordHash && (found.role === "USER" || !found.emailVerified);
    if (dropPassword) await revokeSessions(found.id, "GOOGLE_LINKED", tx);
    const user = await tx.user.update({ where: { id: found.id }, data: { googleId: c.googleId, emailVerified: found.emailVerified ?? now, lastLoginAt: now, ...(dropPassword ? { passwordHash: null } : {}) } });
    if (linking) await notify({ userId: user.id, type: "AUTH", title: "Google sign-in is on", body: "Your account is now linked to your Google account." }, tx);
    return { user, isNew: false };
  });
  if (!user.avatarKey && c.pictureUrl) await saveGooglePhoto(user.id, c.pictureUrl);
  return { id: user.id, name: user.name, email: user.email, role: user.role, isNew };
}

/** Copies the Google profile photo into private storage. A missing photo never blocks a sign-in. */
async function saveGooglePhoto(userId: string, url: string) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || !/(^|\.)googleusercontent\.com$/.test(u.hostname)) return;
    const res = await fetch(u, { signal: AbortSignal.timeout(4_000), redirect: "error" });
    const buffer = Buffer.from(await res.arrayBuffer());
    const mime = sniffMime(buffer);
    const ext = mime === "image/jpeg" ? ".jpg" : mime === "image/png" ? ".png" : mime === "image/webp" ? ".webp" : null;
    if (!res.ok || !mime || !ext || buffer.length > 2 * 1024 * 1024) return;
    const avatarKey = await saveFile("avatars", { buffer, mime, ext, originalName: "google", size: buffer.length, sha256: "" });
    await prisma.user.updateMany({ where: { id: userId, avatarKey: null }, data: { avatarKey } });
  } catch (e) {
    console.warn("[google] profile photo not saved:", (e as Error).name);
  }
}
