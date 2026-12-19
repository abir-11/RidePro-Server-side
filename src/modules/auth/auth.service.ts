import { prisma, type Tx } from "~/config/database";
import { env } from "~/config/env";
import { kickEmails, queueEventMail, sendEmailSoon } from "~/modules/email/email.service";
import { simpleHtml } from "~/modules/email/email.templates";
import { notify } from "~/modules/notification/notification.service";
import { AppError, badRequest, forbidden, notFound } from "~/shared/errors";
import { hashPassword, verifyPassword } from "~/shared/password";
import { rateLimit } from "~/shared/rate-limit";
import { safeNextPath } from "~/shared/safe-path";
import { createToken, hashToken } from "~/shared/tokens";
import { findUserByEmail } from "./auth.model";
import { assertCanSignUp, startChallenge } from "./otp.service";
import { revokeSessions } from "./session.service";

type Credentials = { email: string; password: string };

const wrong = (field: "email" | "password", message: string) => new AppError("UNAUTHORIZED", message, { field });

/**
 * Email and password sign-in, for every role. Both limits count before the password is checked.
 * The messages say what is wrong, as the website shows them next to the field, and the limits stop anybody
 * from trying long lists of addresses or passwords.
 */
export async function authenticate(input: Credentials, ip: string) {
  const [byIp, byEmail] = await Promise.all([rateLimit(`login:ip:${ip}`, 20, 15 * 60), rateLimit(`login:email:${input.email}`, 8, 15 * 60)]);
  if (!byIp.allowed || !byEmail.allowed) throw new AppError("RATE_LIMITED", "Too many sign-in attempts. Please wait a few minutes and try again.");
  const user = await findUserByEmail(input.email);
  if (!user || user.deletedAt) throw wrong("email", "We could not find an account with this email address.");
  if (!user.passwordHash) throw wrong("email", "This account has no password yet. Continue with Google, or use Forgot password to set one.");
  if (!(await verifyPassword(input.password, user.passwordHash))) throw wrong("password", "Incorrect password. Please try again.");
  if (user.status === "SUSPENDED") throw forbidden("This account has been suspended. Please contact support.");
  return user;
}

/** Signs in, or sends a code first when a student has not confirmed the email address yet. */
export async function loginWithPassword(input: Credentials & { next?: string | null }, ip: string) {
  const user = await authenticate(input, ip);
  if (user.role === "USER" && !user.emailVerified && env.requireEmailVerification) {
    const otpToken = await startChallenge({ purpose: "LOGIN", email: user.email, name: user.name, passwordHash: user.passwordHash }, safeNextPath(input.next), ip);
    return { otpToken, user: null };
  }
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return { otpToken: null, user: { id: user.id, name: user.name, email: user.email, role: user.role } };
}

/**
 * Email and password signup. Nothing is added to User until the emailed code is correct, so an address
 * that was never confirmed cannot block its real owner. Only the bcrypt hash waits with the code.
 */
export async function startSignup(input: { name: string; email: string; password: string; next?: string | null }, ip: string) {
  assertCanSignUp(await findUserByEmail(input.email));
  return startChallenge({ purpose: "SIGNUP", email: input.email, name: input.name, passwordHash: await hashPassword(input.password) }, safeNextPath(input.next), ip);
}

export async function sendVerificationEmail(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.emailVerified) return null;
  const { token, hash } = createToken();
  await prisma.emailVerificationToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
  await prisma.emailVerificationToken.create({ data: { userId, tokenHash: hash, expiresAt: new Date(Date.now() + 24 * 3600_000) } });
  const url = `${env.appUrl}/verify-email?token=${token}`;
  await sendEmailSoon({
    to: user.email,
    subject: "Verify your RidePro email",
    text: `Hi ${user.name},\n\nConfirm your email address: ${url}\n\nThis link expires in 24 hours.`,
    html: simpleHtml("Confirm your email", [`Hi ${user.name},`, "Please confirm your email address."], { label: "Verify email", url }),
  });
  return token;
}

export async function verifyEmail(token: string) {
  const row = await prisma.emailVerificationToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row || row.usedAt || row.expiresAt < new Date()) throw badRequest("This verification link is invalid or has expired.");
  await prisma.$transaction([
    prisma.emailVerificationToken.update({ where: { id: row.id }, data: { usedAt: new Date() } }),
    prisma.user.update({ where: { id: row.userId }, data: { emailVerified: new Date() } }),
  ]);
}

/** For every role, also to set a first password. Always succeeds from the caller's view so it cannot be used to discover accounts. */
export async function requestPasswordReset(email: string) {
  const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" }, deletedAt: null } });
  if (!user || user.status === "SUSPENDED") return null;
  const { token, hash } = createToken();
  await prisma.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null, purpose: "RESET" }, data: { usedAt: new Date() } });
  await prisma.passwordResetToken.create({ data: { userId: user.id, tokenHash: hash, expiresAt: new Date(Date.now() + 60 * 60_000) } });
  const url = `${env.appUrl}/reset-password?token=${token}`;
  await sendEmailSoon({
    to: user.email,
    subject: "Reset your RidePro password",
    text: `Hi ${user.name},\n\nReset your password: ${url}\n\nThis link expires in 1 hour. If you did not ask for this, ignore this email.`,
    html: simpleHtml("Reset your password", [`Hi ${user.name},`, "Use the button below to choose a new password. The link expires in 1 hour."], { label: "Reset password", url }),
  });
  return token;
}

export async function resetPassword(token: string, newPassword: string) {
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: { select: { name: true, email: true, status: true, deletedAt: true } } } });
  if (!row || row.usedAt || row.purpose !== "RESET" || row.expiresAt < new Date() || row.user.status !== "ACTIVE" || row.user.deletedAt) throw badRequest("This reset link is invalid or has expired.");
  const passwordHash = await hashPassword(newPassword);
  await prisma.$transaction(async (tx) => {
    await useToken(tx, row.id);
    await setPassword(tx, row.userId, passwordHash, "PASSWORD_RESET");
    // The link only reached this mailbox, so the address is proven.
    await tx.user.updateMany({ where: { id: row.userId, emailVerified: null }, data: { emailVerified: new Date() } });
    await queueSecurityMail(tx, row.user, row.id);
  });
  await kickEmails();
}

/** Single use, also when two requests arrive together. */
async function useToken(tx: Tx, id: string) {
  const r = await tx.passwordResetToken.updateMany({ where: { id, usedAt: null }, data: { usedAt: new Date() } });
  if (!r.count) throw badRequest("This link was already used.");
}

async function setPassword(tx: Tx, userId: string, passwordHash: string, reason: string) {
  const now = new Date();
  await tx.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
  await revokeSessions(userId, reason, tx);
  await tx.user.update({ where: { id: userId }, data: { passwordHash, passwordChangedAt: now } });
}

const queueSecurityMail = (tx: Tx, user: { name: string; email: string }, stamp: string) =>
  queueEventMail(
    {
      key: `security:password:${stamp}`,
      event: "security.password_changed",
      to: user.email,
      subject: "Your RidePro password was changed",
      content: { title: "Your password was changed", lines: [`Hi ${user.name},`, "The password of your RidePro account was just changed and other devices were signed out.", "If this was not you, reset your password now and contact us."], cta: { label: "Reset password", url: `${env.appUrl}/forgot-password` } },
    },
    tx,
  );

// ───────────────────────── Trainer activation ─────────────────────────

const ACTIVATION_DAYS = 7;

/**
 * Creates the one-time link an approved trainer uses to choose a password, and returns it. Older
 * links stop working. Passwords themselves are never created or emailed by us.
 */
export async function createActivationLink(userId: string, db: Tx = prisma) {
  const { token, hash } = createToken();
  await db.passwordResetToken.updateMany({ where: { userId, usedAt: null, purpose: "TRAINER_ACTIVATION" }, data: { usedAt: new Date() } });
  const row = await db.passwordResetToken.create({ data: { userId, purpose: "TRAINER_ACTIVATION", tokenHash: hash, expiresAt: new Date(Date.now() + ACTIVATION_DAYS * 86_400_000) } });
  return { id: row.id, url: `${env.appUrl}/activate?token=${token}`, days: ACTIVATION_DAYS };
}

async function findActivation(token: string) {
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: { select: { id: true, name: true, email: true, role: true, status: true, deletedAt: true } } } });
  if (!row || row.purpose !== "TRAINER_ACTIVATION" || row.usedAt || row.expiresAt < new Date() || row.user.role !== "TRAINER" || row.user.status !== "ACTIVE" || row.user.deletedAt)
    throw badRequest("This activation link is invalid or has expired. Ask RidePro for a new one, or sign in with Google.");
  return row;
}

export async function checkActivationToken(token: string) {
  const { user } = await findActivation(token);
  return { name: user.name, email: user.email };
}

export async function activateTrainer(token: string, password: string) {
  const row = await findActivation(token);
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    await useToken(tx, row.id);
    await setPassword(tx, row.userId, passwordHash, "ACTIVATED");
    // The link only reached this mailbox, so the address is proven.
    await tx.user.updateMany({ where: { id: row.userId, emailVerified: null }, data: { emailVerified: new Date() } });
    await notify({ userId: row.userId, type: "AUTH", title: "Your trainer account is active", body: "You can now sign in with your email and password, or with Google.", link: "/dashboard/trainer" }, tx);
  });
  return row.userId;
}

export async function changePassword(userId: string, current: string, next: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true, name: true, email: true } });
  if (!user) throw notFound();
  if (!user.passwordHash) throw badRequest("You have no password yet. Use Forgot password to set one.");
  if (!(await verifyPassword(current, user.passwordHash))) throw badRequest("Your current password is incorrect.");
  const passwordHash = await hashPassword(next);
  await prisma.$transaction(async (tx) => {
    await setPassword(tx, userId, passwordHash, "PASSWORD_CHANGED");
    await queueSecurityMail(tx, user, `${userId}:${Date.now()}`);
  });
  await kickEmails();
}
