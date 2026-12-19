import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "~/config/database";
import type { userStatusSchema } from "~/modules/admin/admin.validation";
import type { SessionUser } from "~/modules/auth/auth.model";
import { sendVerificationEmail } from "~/modules/auth/auth.service";
import { revokeSessions } from "~/modules/auth/session.service";
import { notify } from "~/modules/notification/notification.service";
import { bookingInclude } from "~/modules/train/train.model";
import { audit } from "~/shared/audit";
import { cached } from "~/shared/cache";
import { badRequest, conflict, notFound } from "~/shared/errors";
import { deleteStoredFile, saveFile, type ValidatedFile } from "~/shared/storage";
import { dateOnly } from "~/shared/time";
import { slice } from "~/shared/validation";
import type { userListQuery } from "./user.validation";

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

export const getMyAccount = (userId: string) =>
  prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { ...safeUserSelect, profile: { include: { preferredArea: { include: { district: { include: { division: true } } } } } } },
  });

export async function setEmailNotifications(userId: string, emailNotifications: boolean) {
  await prisma.userProfile.upsert({ where: { userId }, create: { userId, emailNotifications }, update: { emailNotifications } });
}

export async function setAvatar(userId: string, image: ValidatedFile) {
  const key = await saveFile("avatars", image);
  const old = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { avatarKey: true } });
  await prisma.user.update({ where: { id: userId }, data: { avatarKey: key } });
  if (old.avatarKey) await deleteStoredFile(old.avatarKey);
}

export async function getAvatarKey(id: string) {
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return null;
  const u = await cached(`avatar:${id}`, 120, ["User"], () => prisma.user.findUnique({ where: { id }, select: { avatarKey: true, deletedAt: true } }));
  return u?.deletedAt ? null : u?.avatarKey;
}

// ───────────────────────── For administrators ─────────────────────────

export async function listUsers(f: z.output<typeof userListQuery>) {
  const where: Prisma.UserWhereInput = { deletedAt: null };
  if (f.q) where.OR = [{ name: { contains: f.q, mode: "insensitive" } }, { email: { contains: f.q, mode: "insensitive" } }, { phone: { contains: f.q } }];
  if (f.role) where.role = f.role;
  if (f.status) where.status = f.status;
  const [items, total] = await Promise.all([prisma.user.findMany({ where, select: { ...safeUserSelect, _count: { select: { bookings: true } } }, orderBy: { createdAt: "desc" }, ...slice(f) }), prisma.user.count({ where })]);
  return { items, total, page: f.page, pageSize: f.pageSize };
}

export async function getUserWithBookings(id: string) {
  const user = await prisma.user.findUnique({
    where: { id },
    select: { ...safeUserSelect, lastLoginAt: true, profile: { include: { preferredArea: true } }, trainerProfile: { select: { id: true, slug: true } } },
  });
  if (!user) throw notFound("User not found.");
  const bookings = await prisma.booking.findMany({ where: { userId: user.id }, include: bookingInclude, orderBy: { startAt: "desc" }, take: 50 });
  return { user, bookings };
}

/** Suspends or reactivates an account. A suspension ends every session at once. */
export async function setUserStatus(admin: SessionUser, id: string, { status, reason }: z.output<typeof userStatusSchema>, ip: string) {
  if (id === admin.id) throw badRequest("You cannot change your own account status.");
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw notFound("User not found.");
  if (user.role === "ADMIN") throw badRequest("Administrator accounts cannot be suspended here.");
  await prisma.user.update({ where: { id }, data: { status } });
  if (status === "SUSPENDED") await revokeSessions(id, "SUSPENDED");
  await audit({ actorId: admin.id, action: status === "SUSPENDED" ? "USER_SUSPENDED" : "USER_ACTIVATED", targetType: "User", targetId: id, metadata: { reason: reason ?? null, from: user.status }, ipAddress: ip });
  if (status === "ACTIVE") await notify({ userId: id, type: "SYSTEM", title: "Account reactivated", body: "Your RidePro account is active again." });
}
