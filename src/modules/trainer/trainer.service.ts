import { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import type { z } from "zod";
import { prisma } from "~/config/database";
import type { trainerAdminSchema } from "~/modules/admin/admin.validation";
import type { SessionUser } from "~/modules/auth/auth.model";
import { ACTIVE_STATUSES, getSlotsForTrainers } from "~/modules/availability/availability.service";
import { notify } from "~/modules/notification/notification.service";
import { audit } from "~/shared/audit";
import { cached, type Model } from "~/shared/cache";
import { conflict, notFound } from "~/shared/errors";
import { dateOnly, dayOfWeek } from "~/shared/time";
import { slice } from "~/shared/validation";
import type { adminTrainerListQuery, trainerProfileSchema, TrainerSearchInput } from "./trainer.validation";

export const publicTrainerWhere: Prisma.TrainerProfileWhereInput = {
  isSuspended: false,
  user: { status: "ACTIVE", deletedAt: null, role: "TRAINER" },
};

const cardSelect = {
  id: true,
  slug: true,
  headline: true,
  gender: true,
  drivingYears: true,
  teachingYears: true,
  licenseVerified: true,
  specializations: true,
  ratingAvg: true,
  ratingCount: true,
  completedSessions: true,
  isAcceptingBookings: true,
  user: { select: { id: true, name: true, avatarKey: true } },
  locations: { orderBy: { id: "asc" }, select: { area: { select: { id: true, name: true, district: { select: { name: true } } } } } },
  courses: { orderBy: { course: { createdAt: "asc" } }, where: { isActive: true, course: { status: "ACTIVE", deletedAt: null } }, select: { course: { select: { id: true, title: true, slug: true } } } },
} satisfies Prisma.TrainerProfileSelect;

export type TrainerCard = ReturnType<typeof toCard>;

function toCard(t: Prisma.TrainerProfileGetPayload<{ select: typeof cardSelect }>) {
  return {
    id: t.id,
    slug: t.slug,
    name: t.user.name,
    hasAvatar: !!t.user.avatarKey,
    userId: t.user.id,
    headline: t.headline,
    gender: t.gender,
    drivingYears: t.drivingYears,
    teachingYears: t.teachingYears,
    licenseVerified: t.licenseVerified,
    specializations: t.specializations,
    rating: Math.round(t.ratingAvg * 10) / 10,
    ratingCount: t.ratingCount,
    completedSessions: t.completedSessions,
    isAcceptingBookings: t.isAcceptingBookings,
    areas: t.locations.map((l) => ({ id: l.area.id, name: l.area.name, district: l.area.district.name })),
    courses: t.courses.map((c) => ({ id: c.course.id, title: c.course.title, slug: c.course.slug })),
  };
}

const TRAINER_MODELS: Model[] = ["TrainerProfile", "User", "TrainerLocation", "TrainerCourse", "Course", "Area", "District"];

export function searchTrainers(f: TrainerSearchInput) {
  // Free-text searches are rarely repeated, and caching them would let anyone fill the cache.
  if (f.q) return findTrainers(f);
  const key = createHash("sha256").update(JSON.stringify(Object.entries(f).filter(([, v]) => v !== undefined).sort())).digest("base64url").slice(0, 22);
  return cached(`trainers:${key}`, f.date ? 30 : 60, f.date ? [...TRAINER_MODELS, "Availability", "AvailabilitySlot", "Booking", "PlatformSetting"] : TRAINER_MODELS, () => findTrainers(f));
}

async function findTrainers(f: TrainerSearchInput) {
  const and: Prisma.TrainerProfileWhereInput[] = [publicTrainerWhere];
  if (f.areaId) and.push({ locations: { some: { areaId: f.areaId } } });
  else if (f.districtId) and.push({ locations: { some: { area: { districtId: f.districtId } } } });
  else if (f.divisionId) and.push({ locations: { some: { area: { district: { divisionId: f.divisionId } } } } });
  if (f.q) and.push({ OR: [{ user: { name: { contains: f.q, mode: "insensitive" } } }, { headline: { contains: f.q, mode: "insensitive" } }] });
  const courseFilter: Prisma.TrainerCourseWhereInput = { isActive: true, course: { status: "ACTIVE", deletedAt: null } };
  if (f.courseId) courseFilter.courseId = f.courseId;
  if (f.categoryId) courseFilter.course = { ...(courseFilter.course as object), categoryId: f.categoryId };
  if (f.courseId || f.categoryId) and.push({ courses: { some: courseFilter } });
  if (f.minRating) and.push({ ratingAvg: { gte: f.minRating } });
  if (f.minExperience) and.push({ drivingYears: { gte: f.minExperience } });
  if (f.gender) and.push({ gender: f.gender });
  if (f.date) {
    const dow = dayOfWeek(f.date);
    and.push({ isAcceptingBookings: true });
    and.push({
      OR: [
        { availability: { some: { dayOfWeek: dow, isActive: true } } },
        { slotOverrides: { some: { date: dateOnly(f.date), type: "EXTRA" } } },
      ],
    });
  }

  const orderBy: Prisma.TrainerProfileOrderByWithRelationInput[] =
    f.sort === "experience" ? [{ drivingYears: "desc" }]
    : f.sort === "popular" ? [{ completedSessions: "desc" }]
    : [{ ratingAvg: "desc" }, { ratingCount: "desc" }];

  const where = { AND: and };
  // Date / time-of-day filters need real slot availability, so they are applied after the query.
  if (f.date) {
    const all = await prisma.trainerProfile.findMany({ where, select: cardSelect, orderBy, take: 300 });
    const ranges = { morning: [0, 12 * 60], afternoon: [12 * 60, 17 * 60], evening: [17 * 60, 1440] } as const;
    const slotsOf = await getSlotsForTrainers(all.map((t) => t.id), [f.date]);
    const withSlots = [];
    for (const t of all) {
      const slots = slotsOf(t.id, f.date);
      const free = slots.filter((s) => s.available && (!f.timeOfDay || (s.startMinute >= ranges[f.timeOfDay][0] && s.startMinute < ranges[f.timeOfDay][1])));
      if (free.length) withSlots.push({ ...toCard(t), freeSlots: free.length });
    }
    const start = (f.page - 1) * f.pageSize;
    return { items: withSlots.slice(start, start + f.pageSize), total: withSlots.length, page: f.page, pageSize: f.pageSize };
  }
  const [rows, total] = await Promise.all([
    prisma.trainerProfile.findMany({ where, select: cardSelect, orderBy, skip: (f.page - 1) * f.pageSize, take: f.pageSize }),
    prisma.trainerProfile.count({ where }),
  ]);
  return { items: rows.map(toCard), total, page: f.page, pageSize: f.pageSize };
}

/** Public profile. Dates are ISO strings when it comes from the cache. */
export const getPublicTrainer = (slug: string) => cached(`trainer:${slug}`, 120, [...TRAINER_MODELS, "Availability", "Review", "Booking"], () => loadPublicTrainer(slug));

async function loadPublicTrainer(slug: string) {
  const [t, completedStudents] = await Promise.all([findPublicTrainer(slug), prisma.user.count({ where: { bookings: { some: { status: "COMPLETED", trainer: { slug } } } } })]);
  if (!t) throw notFound("Trainer not found.");
  return {
    ...toCard(t),
    bio: t.bio,
    languages: t.languages,
    licenseCategory: t.licenseCategory,
    sessionMinutes: t.sessionMinutes,
    memberSince: t.approvedAt,
    availability: t.availability,
    locations: t.locations.map((l) => ({ id: l.area.id, name: l.area.name, district: l.area.district.name, meetingPoint: l.meetingPoint })),
    reviews: t.reviews.map((r) => ({ id: r.id, rating: r.rating, behaviorRating: r.behaviorRating, comment: r.comment, createdAt: r.createdAt, author: r.user.name, course: r.booking.course.title })),
    completedStudents,
    contact: t.showContact ? { phone: t.user.phone, email: t.user.email } : null,
  };
}

function findPublicTrainer(slug: string) {
  return prisma.trainerProfile.findFirst({
    where: { ...publicTrainerWhere, slug },
    select: {
      ...cardSelect,
      bio: true,
      languages: true,
      licenseCategory: true,
      showContact: true,
      sessionMinutes: true,
      approvedAt: true,
      user: { select: { id: true, name: true, avatarKey: true, phone: true, email: true } },
      availability: { where: { isActive: true }, select: { dayOfWeek: true, startMinute: true, endMinute: true, breakStartMinute: true, breakEndMinute: true }, orderBy: [{ dayOfWeek: "asc" }, { startMinute: "asc" }] },
      locations: { orderBy: { id: "asc" }, select: { meetingPoint: true, area: { select: { id: true, name: true, district: { select: { name: true } } } } } },
      reviews: {
        where: { status: "VISIBLE" },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, rating: true, behaviorRating: true, comment: true, createdAt: true, user: { select: { name: true } }, booking: { select: { course: { select: { title: true } } } } },
      },
    },
  });
}

export async function getTrainerProfileByUser(userId: string) {
  const t = await prisma.trainerProfile.findUnique({ where: { userId } });
  if (!t) throw notFound("Trainer profile not found.");
  return t;
}

/** The same profile for showing a trainer's own dashboard pages. Dates and price are left out because the cache returns them as text. */
export function getTrainerProfileForView(userId: string) {
  return cached(`own-trainer:${userId}`, 60, ["TrainerProfile"], async () => {
    const { createdAt: _c, updatedAt: _u, approvedAt: _a, pricePerSession: _p, ...t } = await getTrainerProfileByUser(userId);
    return t;
  });
}

export async function recalcTrainerRating(trainerId: string) {
  const agg = await prisma.review.aggregate({ where: { trainerId, status: "VISIBLE" }, _avg: { rating: true }, _count: true });
  await prisma.trainerProfile.update({ where: { id: trainerId }, data: { ratingAvg: agg._avg.rating ?? 0, ratingCount: agg._count } });
}

export async function addTrainerLocation(trainerId: string, areaId: string, meetingPoint?: string) {
  const area = await prisma.area.findFirst({ where: { id: areaId, isActive: true } });
  if (!area) throw notFound("Area not found.");
  return prisma.trainerLocation.upsert({
    where: { trainerId_areaId: { trainerId, areaId } },
    create: { trainerId, areaId, meetingPoint },
    update: { meetingPoint },
  });
}

export async function removeTrainerLocation(trainerId: string, locationId: string) {
  const loc = await prisma.trainerLocation.findFirst({ where: { id: locationId, trainerId } });
  if (!loc) throw notFound("Location not found.");
  const upcoming = await prisma.booking.count({ where: { trainerId, areaId: loc.areaId, status: { in: ACTIVE_STATUSES }, startAt: { gt: new Date() } } });
  if (upcoming) throw conflict(`You have ${upcoming} upcoming booking(s) in this area. Resolve them before removing it.`);
  await prisma.trainerLocation.delete({ where: { id: loc.id } });
}

/** Trainers choose which courses they can teach. Course prices are set by admins only. */
export async function upsertTrainerCourse(trainerId: string, courseId: string, isActive: boolean) {
  const course = await prisma.course.findFirst({ where: { id: courseId, status: "ACTIVE", deletedAt: null } });
  if (!course) throw notFound("Course not found.");
  const pricePerSession = course.minPricePerSession;
  return prisma.trainerCourse.upsert({
    where: { trainerId_courseId: { trainerId, courseId } },
    create: { trainerId, courseId, pricePerSession, isActive },
    update: { pricePerSession, isActive },
  });
}

export const getMyTrainerProfile = (userId: string) =>
  prisma.trainerProfile.findUniqueOrThrow({ where: { userId }, include: { locations: { include: { area: { include: { district: true } } } }, courses: { include: { course: true } } } });

export const updateTrainerProfile = (id: string, input: z.output<typeof trainerProfileSchema>) => prisma.trainerProfile.update({ where: { id }, data: input });

// ───────────────────────── For administrators ─────────────────────────

export async function listTrainers(f: z.output<typeof adminTrainerListQuery>) {
  const where: Prisma.TrainerProfileWhereInput = {};
  if (f.q) where.OR = [{ user: { name: { contains: f.q, mode: "insensitive" } } }, { user: { email: { contains: f.q, mode: "insensitive" } } }, { licenseNumber: { contains: f.q, mode: "insensitive" } }];
  if (f.status === "active") where.isSuspended = false;
  if (f.status === "suspended") where.isSuspended = true;
  if (f.status === "unverified") where.licenseVerified = false;
  const include = { user: { select: { id: true, name: true, email: true, phone: true, status: true } }, _count: { select: { bookings: true, reviews: true, locations: true } } } satisfies Prisma.TrainerProfileInclude;
  const [items, total] = await Promise.all([prisma.trainerProfile.findMany({ where, include, orderBy: { createdAt: "desc" }, ...slice(f) }), prisma.trainerProfile.count({ where })]);
  return { items, total, page: f.page, pageSize: f.pageSize };
}

/** Suspends or reinstates a trainer profile, and records whether the licence was checked. */
export async function setTrainerStatus(admin: SessionUser, id: string, input: z.output<typeof trainerAdminSchema>, ip: string) {
  const t = await prisma.trainerProfile.findUnique({ where: { id } });
  if (!t) throw notFound("Trainer not found.");
  await prisma.trainerProfile.update({ where: { id }, data: { isSuspended: input.isSuspended ?? undefined, licenseVerified: input.licenseVerified ?? undefined } });
  if (input.isSuspended !== undefined && input.isSuspended !== t.isSuspended) {
    await audit({ actorId: admin.id, action: input.isSuspended ? "TRAINER_SUSPENDED" : "TRAINER_REINSTATED", targetType: "TrainerProfile", targetId: id, metadata: { reason: input.reason ?? null }, ipAddress: ip });
    await notify({ userId: t.userId, type: "SYSTEM", title: input.isSuspended ? "Trainer profile suspended" : "Trainer profile reinstated", body: input.isSuspended ? `Your profile is hidden from students. ${input.reason ?? ""}`.trim() : "Your profile is visible to students again." });
  }
  if (input.licenseVerified !== undefined && input.licenseVerified !== t.licenseVerified)
    await audit({ actorId: admin.id, action: "TRAINER_LICENSE_VERIFIED", targetType: "TrainerProfile", targetId: id, metadata: { verified: input.licenseVerified }, ipAddress: ip });
}
