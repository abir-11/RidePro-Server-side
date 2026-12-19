import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma, type Tx } from "~/config/database";
import { queueApprovalMail, uniqueTrainerSlug } from "~/modules/application/application.service";
import type { SessionUser } from "~/modules/auth/auth.model";
import { revokeSessions } from "~/modules/auth/session.service";
import { ACTIVE_STATUSES } from "~/modules/availability/availability.service";
import { kickEmails } from "~/modules/email/email.service";
import { notify } from "~/modules/notification/notification.service";
import { audit } from "~/shared/audit";
import { badRequest, conflict, notFound } from "~/shared/errors";
import { slice } from "~/shared/validation";
import type { adminTrainerSchema, adminUserSchema, auditLogQuery } from "./admin.validation";

/** Administrator tools for user and trainer accounts. Accounts are never erased, only closed and restored. */

async function assertFree(input: { email?: string; phone?: string | null }, exceptId?: string, db: Tx = prisma) {
  const or: Prisma.UserWhereInput[] = [...(input.email ? [{ email: { equals: input.email, mode: "insensitive" as const } }] : []), ...(input.phone ? [{ phone: input.phone }] : [])];
  if (!or.length) return;
  const clash = await db.user.findFirst({ where: { OR: or, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { email: true } });
  if (clash) throw conflict(input.email && clash.email.toLowerCase() === input.email.toLowerCase() ? "An account with this email already exists." : "This phone number belongs to another account.");
}

async function findAccount(id: string) {
  const u = await prisma.user.findUnique({ where: { id }, include: { trainerProfile: { select: { id: true } } } });
  if (!u) throw notFound("User not found.");
  return u;
}

/** Prepares a student account. The person signs in with the Google account of this email address. */
export async function createStudent(admin: SessionUser, input: z.output<typeof adminUserSchema>, ip?: string) {
  await assertFree(input);
  const u = await prisma.user.create({ data: { name: input.name, email: input.email, phone: input.phone || null, role: "USER", profile: { create: {} } }, select: { id: true } });
  await audit({ actorId: admin.id, action: "USER_CREATED", targetType: "User", targetId: u.id, metadata: { email: input.email }, ipAddress: ip });
  return u;
}

export async function editUser(admin: SessionUser, id: string, input: z.output<typeof adminUserSchema>, ip?: string) {
  const u = await findAccount(id);
  if (u.role === "ADMIN" && u.id !== admin.id) throw badRequest("Administrators edit their own details.");
  const emailChanged = u.email.toLowerCase() !== input.email;
  if (emailChanged && u.googleId) throw badRequest("This account signs in with Google, so its email address cannot be changed.");
  await assertFree(input, id);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data: { name: input.name, email: input.email, phone: input.phone || null, ...(emailChanged ? { emailVerified: null } : {}) } });
    await audit({ actorId: admin.id, action: "USER_UPDATED", targetType: "User", targetId: id, metadata: { from: { name: u.name, email: u.email, phone: u.phone }, to: { name: input.name, email: input.email, phone: input.phone || null } }, ipAddress: ip }, tx);
  });
}

/** Closes an account and signs it out everywhere. History stays, and the account can be restored. */
export async function closeAccount(admin: SessionUser, id: string, ip?: string) {
  const u = await findAccount(id);
  if (u.id === admin.id || u.role === "ADMIN") throw badRequest("Administrator accounts cannot be deleted here.");
  if (u.deletedAt) throw conflict("This account is already deleted.");
  const open = await prisma.booking.count({ where: { status: { in: ACTIVE_STATUSES }, OR: [{ userId: id }, ...(u.trainerProfile ? [{ trainerId: u.trainerProfile.id }] : [])] } });
  if (open) throw conflict(`This person has ${open} open booking(s). Cancel or reassign them first.`);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data: { deletedAt: new Date() } });
    await revokeSessions(id, "ACCOUNT_DELETED", tx);
    await audit({ actorId: admin.id, action: "USER_DELETED", targetType: "User", targetId: id, metadata: { email: u.email, role: u.role }, ipAddress: ip }, tx);
  });
}

export async function restoreAccount(admin: SessionUser, id: string, ip?: string) {
  const r = await prisma.user.updateMany({ where: { id, deletedAt: { not: null } }, data: { deletedAt: null } });
  if (!r.count) throw notFound("Deleted account not found.");
  await audit({ actorId: admin.id, action: "USER_RESTORED", targetType: "User", targetId: id, ipAddress: ip });
}

/** Lets an administrator read chats. Nobody can give it to themselves, unless there is only one administrator. */
export async function setModerator(admin: SessionUser, id: string, allowed: boolean, ip?: string) {
  const u = await findAccount(id);
  if (u.role !== "ADMIN" || u.deletedAt) throw badRequest("Only administrators can have this permission.");
  if (allowed && id === admin.id && (await prisma.user.count({ where: { role: "ADMIN", status: "ACTIVE", deletedAt: null } })) > 1) throw badRequest("Another administrator has to give you this permission.");
  await prisma.user.update({ where: { id }, data: { canModerateMessages: allowed } });
  await audit({ actorId: admin.id, action: "USER_MODERATOR_CHANGED", targetType: "User", targetId: id, metadata: { allowed }, ipAddress: ip });
}

// ───────────────────────── Trainers ─────────────────────────

type TrainerInput = z.output<typeof adminTrainerSchema>;

async function assertRefs(input: TrainerInput) {
  const [areas, courses] = await Promise.all([prisma.area.count({ where: { id: { in: input.areaIds }, isActive: true } }), prisma.course.count({ where: { id: { in: input.courseIds }, deletedAt: null, status: "ACTIVE" } })]);
  if (areas !== new Set(input.areaIds).size) throw badRequest("One or more training areas are not available.");
  if (courses !== new Set(input.courseIds).size) throw badRequest("One or more courses are not available.");
}

const profileFields = (i: TrainerInput) => ({ headline: i.headline, bio: i.bio, gender: i.gender ?? null, drivingYears: i.drivingYears, teachingYears: i.teachingYears, licenseNumber: i.licenseNumber, licenseCategory: i.licenseCategory, specializations: i.specializations });

async function syncAreasAndCourses(tx: Tx, trainerId: string, input: TrainerInput) {
  const removed = await tx.trainerLocation.findMany({ where: { trainerId, areaId: { notIn: input.areaIds } }, select: { areaId: true, area: { select: { name: true } } } });
  if (removed.length) {
    const busy = await tx.booking.findFirst({ where: { trainerId, status: { in: ACTIVE_STATUSES }, areaId: { in: removed.map((r) => r.areaId) } }, select: { area: { select: { name: true } } } });
    if (busy) throw conflict(`This trainer still has open bookings in ${busy.area.name}.`);
    await tx.trainerLocation.deleteMany({ where: { trainerId, areaId: { in: removed.map((r) => r.areaId) } } });
  }
  await tx.trainerLocation.createMany({ data: input.areaIds.map((areaId) => ({ trainerId, areaId })), skipDuplicates: true });
  const courses = await tx.course.findMany({ where: { id: { in: input.courseIds } }, select: { id: true, minPricePerSession: true } });
  await tx.trainerCourse.updateMany({ where: { trainerId, courseId: { notIn: input.courseIds } }, data: { isActive: false } });
  for (const c of courses) await tx.trainerCourse.upsert({ where: { trainerId_courseId: { trainerId, courseId: c.id } }, create: { trainerId, courseId: c.id, pricePerSession: c.minPricePerSession, isActive: true }, update: { isActive: true } });
}

/** Adds a trainer directly. An existing student account with this email is upgraded, never duplicated. */
export async function createTrainer(admin: SessionUser, input: TrainerInput, ip?: string) {
  await assertRefs(input);
  const existing = await prisma.user.findFirst({ where: { email: { equals: input.email, mode: "insensitive" } }, include: { trainerProfile: { select: { id: true } } } });
  if (existing && (existing.role !== "USER" || existing.trainerProfile || existing.deletedAt || existing.status !== "ACTIVE")) throw conflict("This email address already belongs to an account that cannot be turned into a trainer.");
  if (existing && (await prisma.booking.count({ where: { userId: existing.id, status: { in: ACTIVE_STATUSES } } }))) throw conflict("This person still has open bookings as a student.");
  await assertFree({ phone: input.phone }, existing?.id);
  const slug = await uniqueTrainerSlug(input.name);
  const id = await prisma.$transaction(async (tx) => {
    const account = { name: input.name, phone: input.phone, role: "TRAINER" as const };
    const user = existing ? await tx.user.update({ where: { id: existing.id }, data: account }) : await tx.user.create({ data: { ...account, email: input.email, profile: { create: {} } } });
    const t = await tx.trainerProfile.create({ data: { ...profileFields(input), userId: user.id, slug, licenseVerified: input.licenseVerified, pricePerSession: 0, approvedAt: new Date() } });
    await syncAreasAndCourses(tx, t.id, input);
    await tx.availability.createMany({ data: input.workingDays.map((dayOfWeek) => ({ trainerId: t.id, dayOfWeek, startMinute: 540, endMinute: 1020, slotMinutes: 60, breakStartMinute: 780, breakEndMinute: 840 })) });
    await notify({ userId: user.id, type: "APPLICATION_UPDATE", title: "You are a RidePro trainer", body: "Your account is now a trainer account. Check your courses and weekly hours.", link: "/dashboard/trainer" }, tx);
    await queueApprovalMail(tx, user, t.id);
    await audit({ actorId: admin.id, action: "TRAINER_CREATED", targetType: "TrainerProfile", targetId: t.id, metadata: { email: user.email, upgraded: !!existing }, ipAddress: ip }, tx);
    return t.id;
  });
  await kickEmails();
  return { id };
}

export async function editTrainer(admin: SessionUser, id: string, input: TrainerInput, ip?: string) {
  const t = await prisma.trainerProfile.findUnique({ where: { id }, include: { user: true } });
  if (!t || t.user.deletedAt) throw notFound("Trainer not found.");
  if (t.user.email.toLowerCase() !== input.email) throw badRequest("A trainer's email address cannot be changed here.");
  await assertRefs(input);
  await assertFree({ phone: input.phone }, t.userId);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: t.userId }, data: { name: input.name, phone: input.phone } });
    await tx.trainerProfile.update({ where: { id }, data: { ...profileFields(input), licenseVerified: input.licenseVerified } });
    await syncAreasAndCourses(tx, id, input);
    await audit({ actorId: admin.id, action: "TRAINER_UPDATED", targetType: "TrainerProfile", targetId: id, metadata: { name: input.name, licenseVerified: input.licenseVerified }, ipAddress: ip }, tx);
  });
}

/** Form values for the edit screen. */
export async function getTrainerForEdit(id: string) {
  const t = await prisma.trainerProfile.findUnique({
    where: { id },
    include: { user: { select: { id: true, name: true, email: true, phone: true, status: true, deletedAt: true, passwordHash: true, googleId: true } }, locations: { select: { areaId: true } }, courses: { where: { isActive: true }, select: { courseId: true } }, availability: { where: { isActive: true }, select: { dayOfWeek: true } }, _count: { select: { bookings: true } } },
  });
  if (!t) throw notFound("Trainer not found.");
  return {
    id: t.id, slug: t.slug, name: t.user.name, email: t.user.email, phone: t.user.phone, headline: t.headline, bio: t.bio, gender: t.gender, drivingYears: t.drivingYears, teachingYears: t.teachingYears,
    licenseNumber: t.licenseNumber, licenseCategory: t.licenseCategory, licenseVerified: t.licenseVerified, specializations: t.specializations, isSuspended: t.isSuspended,
    areaIds: t.locations.map((l) => l.areaId), courseIds: t.courses.map((c) => c.courseId), workingDays: [...new Set(t.availability.map((a) => a.dayOfWeek))].sort(),
    userId: t.user.id, deleted: !!t.user.deletedAt, hasPassword: !!t.user.passwordHash, hasGoogle: !!t.user.googleId, bookings: t._count.bookings,
  };
}

export async function listAuditLogs(f: z.output<typeof auditLogQuery>) {
  const where: Prisma.AuditLogWhereInput = f.action ? { action: f.action } : {};
  const [items, total] = await Promise.all([prisma.auditLog.findMany({ where, include: { actor: { select: { name: true, email: true } } }, orderBy: { createdAt: "desc" }, ...slice(f) }), prisma.auditLog.count({ where })]);
  return { items, total, page: f.page, pageSize: f.pageSize };
}
