import { prisma, type Tx } from "~/lib/prisma";
import { badRequest, conflict, notFound } from "~/lib/errors";
import { hashPassword, verifyPassword } from "~/lib/password";
import { createToken, hashToken } from "~/lib/tokens";
import { sendEmailSoon, simpleHtml } from "~/lib/email";
import { env } from "~/lib/env";
import { dateOnly } from "~/lib/time";
import { revokeSessions } from "~/lib/auth";
import { notify } from "./notifications";
import { kickEmails, queueEventMail } from "./mailer";

/** Public-safe user fields. Never includes the password hash. */
export const safeUserSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  role: true,
  status: true,
  emailVerified: true,
  avatarKey: true,
  createdAt: true,
} as const;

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

/** For trainers and administrators; students have no password. Always succeeds from the caller's view so it cannot be used to discover accounts. */
export async function requestPasswordReset(email: string) {
  const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" }, deletedAt: null } });
  if (!user || user.status === "SUSPENDED" || user.role === "USER") return null;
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
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: { select: { role: true, name: true, email: true, status: true, deletedAt: true } } } });
  if (!row || row.usedAt || row.purpose !== "RESET" || row.expiresAt < new Date() || row.user.role === "USER" || row.user.status !== "ACTIVE" || row.user.deletedAt) throw badRequest("This reset link is invalid or has expired.");
  const passwordHash = await hashPassword(newPassword);
  await prisma.$transaction(async (tx) => {
    await useToken(tx, row.id);
    await setPassword(tx, row.userId, passwordHash, "PASSWORD_RESET");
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

export async function updateProfile(
  userId: string,
  input: { name: string; email: string; phone: string; address?: string; preferredAreaId?: string | null; dateOfBirth?: string | null; gender?: "MALE" | "FEMALE" | "OTHER" | null; bio?: string },
) {
  const current = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const clash = await prisma.user.findFirst({
    where: { id: { not: userId }, OR: [{ email: { equals: input.email, mode: "insensitive" } }, { phone: input.phone }] },
    select: { id: true },
  });
  if (clash) throw conflict("That email or phone number is used by another account.");
  if (input.preferredAreaId) {
    const area = await prisma.area.findFirst({ where: { id: input.preferredAreaId, isActive: true } });
    if (!area) throw badRequest("Unknown area.");
  }
  // Google proves this address at every sign-in, so it cannot drift away from the Google account.
  if (current.googleId && current.email.toLowerCase() !== input.email.toLowerCase()) throw badRequest("Your email address comes from your Google account and cannot be changed here.");
  const emailChanged = current.email.toLowerCase() !== input.email.toLowerCase();
  const profileData = {
    address: input.address ?? null,
    preferredAreaId: input.preferredAreaId ?? null,
    dateOfBirth: input.dateOfBirth ? dateOnly(input.dateOfBirth) : null,
    gender: input.gender ?? null,
    bio: input.bio ?? null,
  };
  const user = await prisma.user.update({
    where: { id: userId },
    data: {
      name: input.name,
      email: input.email,
      phone: input.phone,
      ...(emailChanged ? { emailVerified: null } : {}),
      profile: { upsert: { create: profileData, update: profileData } },
    },
    select: safeUserSelect,
  });
  if (emailChanged) await sendVerificationEmail(userId);
  return { user, emailChanged };
}
