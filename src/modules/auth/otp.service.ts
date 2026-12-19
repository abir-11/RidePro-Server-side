import type { OtpChallenge, User } from "@prisma/client";
import type { Request } from "express";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { prisma, type Tx } from "~/config/database";
import { env } from "~/config/env";
import { sendEmail } from "~/modules/email/email.service";
import { otpEmail } from "~/modules/email/email.templates";
import { notify, notifyAdmins } from "~/modules/notification/notification.service";
import { AppError, conflict } from "~/shared/errors";
import { rateLimit } from "~/shared/rate-limit";
import { saveFile, sniffMime } from "~/shared/storage";
import { createToken, hashToken } from "~/shared/tokens";
import { findUserByEmail, lockEmail } from "./auth.model";
import { type GoogleIdentity, SignInFailure } from "./google.service";
import { buildCookie, readCookie, revokeSessions } from "./session.service";

/**
 * The emailed 6-digit code. It finishes a Google sign-in, activates a new email and password account, and
 * confirms the address of a student who signs in before confirming it. No session exists until the code is
 * correct. The code is only stored as a keyed hash, works once, for 5 minutes and 5 tries, and a new code
 * replaces the old one. The website's HTTP-only cookie ties it to one browser.
 */
const OTP_COOKIE = "rp_otp";

const CHALLENGE_SECONDS = 30 * 60;

export const CODE_SECONDS = 5 * 60;

export const RESEND_SECONDS = 60;

export const MAX_ATTEMPTS = 5;

const MAX_SENDS = 5;

const codeHash = (challengeId: string, code: string) => createHmac("sha256", env.jwtSecret).update(`otp:${challengeId}:${code}`).digest("hex");

const newCode = () => randomInt(0, 1_000_000).toString().padStart(6, "0");

export const otpCookie = (token: string) => buildCookie(OTP_COOKIE, token, CHALLENGE_SECONDS, "/api/auth");

export const clearedOtpCookie = () => buildCookie(OTP_COOKIE, "", 0, "/api/auth");

const maskEmail = (e: string) => e.replace(/^(.{1,2})[^@]*(?=@)/, (_, a: string) => `${a}•••`);

async function findGoogleAccount(identity: { googleId: string; email: string }, db: Tx = prisma) {
  return (await db.user.findUnique({ where: { googleId: identity.googleId } })) ?? findUserByEmail(identity.email, db);
}

/** New addresses may sign up, and so may accounts an administrator prepared that nobody has used yet. */
export function assertCanSignUp(u: User | null) {
  if (!u) return;
  if (u.deletedAt) throw conflict("This email belongs to a closed account. Please contact support.", { field: "email" });
  if (u.status === "SUSPENDED") throw conflict("This email belongs to a suspended account. Please contact support.", { field: "email" });
  if (u.role !== "USER" || u.emailVerified || u.googleId || u.passwordHash) throw conflict("An account with this email already exists. Log in instead.", { field: "email" });
}

function assertUsable(u: { status: string; deletedAt: Date | null; googleId: string | null } | null, googleId: string) {
  if (!u) return;
  if (u.deletedAt) throw new SignInFailure("closed");
  if (u.status === "SUSPENDED") throw new SignInFailure("suspended");
  if (u.googleId && u.googleId !== googleId) throw new SignInFailure("linked");
}

async function sendCode(c: OtpChallenge): Promise<"sent" | "rate" | "failed"> {
  if (!(await rateLimit(`otp-send:${c.purpose}:${c.email}`, 8, 60 * 60)).allowed) return "rate";
  const code = newCode();
  // Saved before sending: from here on the earlier code no longer works.
  await prisma.otpChallenge.update({ where: { id: c.id }, data: { codeHash: codeHash(c.id, code), expiresAt: new Date(Date.now() + CODE_SECONDS * 1000), attempts: 0, sendCount: { increment: 1 }, lastSentAt: new Date() } });
  const r = await sendEmail({ to: c.email, secret: true, ...otpEmail({ name: c.name, code, minutes: CODE_SECONDS / 60, purpose: c.purpose }) });
  if (r.status === "accepted") return "sent";
  console.error(`[otp] code not sent: ${r.status === "skipped" ? r.reason : r.code}`);
  await prisma.otpChallenge.update({ where: { id: c.id }, data: { codeHash: null } });
  return "failed";
}

type NewChallenge = { email: string; name: string } & ({ purpose: "GOOGLE"; googleId: string; pictureUrl: string | null } | { purpose: "SIGNUP" | "LOGIN"; passwordHash: string | null });

async function createChallenge(input: NewChallenge, next: string | null, ip: string): Promise<{ token: string; sent: "sent" | "rate" | "failed" }> {
  if (!(await rateLimit(`otp-start:${ip}`, 20, 15 * 60)).allowed) return { token: "", sent: "rate" };
  // Anybody can start a signup for any address, so that must not end the owner's own sign-in.
  await prisma.otpChallenge.updateMany({ where: { email: input.email, purpose: input.purpose, consumedAt: null }, data: { consumedAt: new Date(), codeHash: null, passwordHash: null } });
  const { token, hash } = createToken();
  const c = await prisma.otpChallenge.create({ data: { ...input, nextPath: next, tokenHash: hash, expiresAt: new Date(), ipAddress: ip } });
  return { token, sent: await sendCode(c) };
}

/** Starts the code step of an email and password signup or sign-in. Returns the value for the browser's cookie. */
export async function startChallenge(input: NewChallenge, next: string | null, ip: string) {
  const { token, sent } = await createChallenge(input, next, ip);
  if (sent === "rate") throw new AppError("RATE_LIMITED", "Too many codes were requested. Please wait a while and try again.", { reason: "limit" });
  if (sent === "failed") throw new AppError("INTERNAL_ERROR", "We could not send the verification email. Please try again in a moment.", { reason: "email" });
  return token;
}

/** Starts the code step for an identity Google has just confirmed. */
export async function startGoogleChallenge(identity: GoogleIdentity, next: string | null, ip: string) {
  assertUsable(await findGoogleAccount(identity), identity.googleId);
  const { token, sent } = await createChallenge({ purpose: "GOOGLE", ...identity }, next, ip);
  if (sent !== "sent") throw new SignInFailure(sent === "rate" ? "rate" : "email");
  return token;
}

const restart = () => new AppError("UNAUTHORIZED", "This step has expired. Please start again.", { reason: "restart" });

async function currentChallenge(req: Request) {
  const token = readCookie(req.headers.cookie, OTP_COOKIE);
  const c = token ? await prisma.otpChallenge.findUnique({ where: { tokenHash: hashToken(token) } }) : null;
  if (!c || c.consumedAt || c.createdAt.getTime() + CHALLENGE_SECONDS * 1000 < Date.now()) throw restart();
  return c;
}

const timing = (c: OtpChallenge) => ({
  purpose: c.purpose,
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
  if (c.sendCount >= MAX_SENDS) throw new AppError("RATE_LIMITED", "Too many codes were sent. Please start again later.", { reason: "limit" });
  const r = await sendCode(c);
  if (r === "rate") throw new AppError("RATE_LIMITED", "Too many codes were sent to this address. Please try again in an hour.", { reason: "limit" });
  if (r === "failed") throw new AppError("INTERNAL_ERROR", "We could not send the email. Please try again in a moment.", { reason: "email" });
  return timing(await prisma.otpChallenge.findUniqueOrThrow({ where: { id: c.id } }));
}

/** Checks the code. Returns the signed-in account; the caller then starts the session. */
export async function verifyCode(req: Request, code: string, ip: string) {
  const c = await currentChallenge(req);
  const limits = await Promise.all([rateLimit(`otp-verify:ip:${ip}`, 30, 15 * 60), rateLimit(`otp-verify:${c.purpose}:${c.email}`, 20, 15 * 60)]);
  if (limits.some((l) => !l.allowed)) throw new AppError("RATE_LIMITED", "Too many attempts. Please wait 15 minutes and try again.", { reason: "limit" });
  if (!c.codeHash || c.expiresAt <= new Date()) throw new AppError("BAD_REQUEST", "This code has expired. Request a new one.", { reason: "expired" });
  // The try is counted before the comparison, so parallel guesses cannot get extra tries.
  const counted = await prisma.otpChallenge.updateMany({ where: { id: c.id, codeHash: c.codeHash, consumedAt: null, attempts: { lt: MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } });
  if (!counted.count) throw new AppError("BAD_REQUEST", "Too many wrong codes. Request a new one.", { reason: "locked", attemptsLeft: 0 });
  if (!timingSafeEqual(Buffer.from(codeHash(c.id, code), "hex"), Buffer.from(c.codeHash, "hex"))) {
    const left = Math.max(0, MAX_ATTEMPTS - c.attempts - 1);
    throw new AppError("BAD_REQUEST", left ? `That code is not correct. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong codes. Request a new one.", { reason: left ? "invalid" : "locked", attemptsLeft: left });
  }
  const claimed = await prisma.otpChallenge.updateMany({ where: { id: c.id, codeHash: c.codeHash, consumedAt: null }, data: { consumedAt: new Date(), codeHash: null, passwordHash: null } });
  if (!claimed.count) throw restart();
  try {
    return { user: await finish[c.purpose](c), next: c.nextPath };
  } catch (e) {
    if (e instanceof SignInFailure) throw new AppError("FORBIDDEN", "This account cannot sign in. Please contact support.", { reason: e.reason });
    throw e;
  }
}

const signedIn = (u: User, isNew: boolean) => ({ id: u.id, name: u.name, email: u.email, role: u.role, isNew });

async function welcome(tx: Tx, u: User, how: string) {
  await notify({ userId: u.id, type: "AUTH", title: "Welcome to RidePro", body: "Your account is ready. Choose a bike or course to book your first session.", link: "/book" }, tx);
  await notifyAdmins({ type: "NEW_USER", title: "New student registered", body: `${u.name} (${u.email}) signed up with ${how}.`, link: `/dashboard/admin/users?q=${encodeURIComponent(u.email)}` }, tx);
}

/** Creates the account of an email and password signup. This is the moment it becomes active. */
async function finishSignup(c: OtpChallenge) {
  return prisma.$transaction(async (tx) => {
    await lockEmail(c.email, tx);
    const found = await findUserByEmail(c.email, tx);
    assertCanSignUp(found); // somebody may have finished another signup meanwhile
    const now = new Date();
    const data = { name: c.name, passwordHash: c.passwordHash, emailVerified: now, lastLoginAt: now };
    const user = found ? await tx.user.update({ where: { id: found.id }, data }) : await tx.user.create({ data: { ...data, email: c.email, role: "USER", profile: { create: {} } } });
    await welcome(tx, user, "email");
    return signedIn(user, true);
  });
}

/** A correct password came before this code, and the password must still be the same. */
async function finishLogin(c: OtpChallenge) {
  const user = await findUserByEmail(c.email);
  if (!user || user.deletedAt || user.status !== "ACTIVE" || user.passwordHash !== c.passwordHash) throw restart();
  return signedIn(await prisma.user.update({ where: { id: user.id }, data: { emailVerified: user.emailVerified ?? new Date(), lastLoginAt: new Date() } }), false);
}

/** Finds, links or creates the account of a Google sign-in. One Google account and one email address always mean one user. */
async function finishGoogle(c: OtpChallenge) {
  const { email, googleId } = c;
  if (!googleId) throw restart();
  const { user, isNew } = await prisma.$transaction(async (tx) => {
    await lockEmail(email, tx);
    const found = await findGoogleAccount({ email, googleId }, tx);
    assertUsable(found, googleId);
    const now = new Date();
    if (!found) {
      const user = await tx.user.create({ data: { name: c.name, email, googleId, role: "USER", emailVerified: now, lastLoginAt: now, profile: { create: {} } } });
      await welcome(tx, user, "Google");
      return { user, isNew: true };
    }
    const linking = !found.googleId;
    // Whoever set a password before the address was proven may not be its owner, so that password must not survive.
    const dropPassword = linking && !!found.passwordHash && !found.emailVerified;
    if (dropPassword) await revokeSessions(found.id, "GOOGLE_LINKED", tx);
    const user = await tx.user.update({ where: { id: found.id }, data: { googleId, emailVerified: found.emailVerified ?? now, lastLoginAt: now, ...(dropPassword ? { passwordHash: null } : {}) } });
    if (linking) await notify({ userId: user.id, type: "AUTH", title: "Google sign-in is on", body: "Your account is now linked to your Google account." }, tx);
    return { user, isNew: false };
  });
  if (!user.avatarKey && c.pictureUrl) await saveGooglePhoto(user.id, c.pictureUrl);
  return signedIn(user, isNew);
}

const finish = { GOOGLE: finishGoogle, SIGNUP: finishSignup, LOGIN: finishLogin };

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
