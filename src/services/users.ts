import { prisma } from "~/lib/prisma";
import { badRequest, conflict, notFound } from "~/lib/errors";
import { hashPassword, verifyPassword } from "~/lib/password";
import { createToken, hashToken } from "~/lib/tokens";
import { sendEmailSoon, simpleHtml } from "~/lib/email";
import { env } from "~/lib/env";
import { dateOnly } from "~/lib/time";
import { notifyAdmins } from "./notifications";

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

export async function registerUser(input: { name: string; email: string; phone: string; password: string }) {
  const existing = await prisma.user.findFirst({
    where: { OR: [{ email: { equals: input.email, mode: "insensitive" } }, { phone: input.phone }] },
    select: { email: true, phone: true },
  });
  if (existing) {
    throw conflict(existing.email.toLowerCase() === input.email.toLowerCase() ? "An account with this email already exists." : "This phone number is already registered.");
  }
  const user = await prisma.user.create({
    data: { name: input.name, email: input.email, phone: input.phone, passwordHash: await hashPassword(input.password), role: "USER", profile: { create: {} } },
    select: safeUserSelect,
  });
  await sendVerificationEmail(user.id);
  await notifyAdmins({ type: "NEW_USER", title: "New student registered", body: `${user.name} (${user.email}) created an account.`, link: `/dashboard/admin/users?q=${encodeURIComponent(user.email)}` });
  return user;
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
    html: simpleHtml("Confirm your email", [`Hi ${user.name},`, "Please confirm your email address to start booking driving lessons."], { label: "Verify email", url }),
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

/** Always succeeds from the caller's view so it cannot be used to discover accounts. */
export async function requestPasswordReset(email: string) {
  const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" }, deletedAt: null } });
  if (!user || user.status === "SUSPENDED") return null;
  const { token, hash } = createToken();
  await prisma.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } });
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
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!row || row.usedAt || row.expiresAt < new Date()) throw badRequest("This reset link is invalid or has expired.");
  const passwordHash = await hashPassword(newPassword);
  await prisma.$transaction([
    // Single use: mark this and any other outstanding tokens as used.
    prisma.passwordResetToken.updateMany({ where: { userId: row.userId, usedAt: null }, data: { usedAt: new Date() } }),
    prisma.user.update({ where: { id: row.userId }, data: { passwordHash, passwordChangedAt: new Date() } }),
  ]);
}

export async function changePassword(userId: string, current: string, next: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (!user) throw notFound();
  if (!(await verifyPassword(current, user.passwordHash))) throw badRequest("Your current password is incorrect.");
  await prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(next), passwordChangedAt: new Date() } });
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
