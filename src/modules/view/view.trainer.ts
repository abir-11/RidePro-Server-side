import type { Prisma } from "@prisma/client";
import { prisma } from "~/config/database";
import { trainerOverview } from "~/modules/analytics/analytics.service";
import { listMyApplications } from "~/modules/application/application.service";
import type { SessionUser } from "~/modules/auth/auth.model";
import { ACTIVE_STATUSES, getSlotsForTrainers } from "~/modules/availability/availability.service";
import { getLocationTree } from "~/modules/location/location.service";
import { trainerEarnings } from "~/modules/payment/payment.service";
import { getSettings } from "~/modules/settings/settings.service";
import { listBookings } from "~/modules/train/train.service";
import { getTrainerProfileForView } from "~/modules/trainer/trainer.service";
import { addDays, dhakaToUtc, isDateString, todayInDhaka, utcToDhakaDate } from "~/shared/time";
import { toNumber } from "~/shared/utils";
import type { Q } from "./view.public";

const profileOf = (me: SessionUser) => getTrainerProfileForView(me.id);

export async function trainerHome(me: SessionUser) {
  const t = await profileOf(me);
  return { trainer: { slug: t.slug, isAcceptingBookings: t.isAcceptingBookings }, ...(await trainerOverview(t.id)) };
}

export async function trainerProfile(me: SessionUser) {
  const t = await profileOf(me);
  return {
    slug: t.slug, headline: t.headline, bio: t.bio, sessionMinutes: t.sessionMinutes,
    showContact: t.showContact, isAcceptingBookings: t.isAcceptingBookings, languages: t.languages, specializations: t.specializations,
    licenseVerified: t.licenseVerified, licenseCategory: t.licenseCategory, drivingYears: t.drivingYears, teachingYears: t.teachingYears,
  };
}

export const trainerApplications = (me: SessionUser) => listMyApplications(me.id);

const FILTERS = ["UPCOMING", "TRAINER_ASSIGNED", "CONFIRMED", "COMPLETED", "CANCELLED", "REJECTED", "ALL"] as const;

export async function trainerBookings(me: SessionUser, q: Q) {
  const t = await profileOf(me);
  const f = FILTERS.includes(q.status as never) ? (q.status as (typeof FILTERS)[number]) : "UPCOMING";
  const page = Math.max(1, Number(q.page) || 1);
  const where: Prisma.BookingWhereInput = { trainerId: t.id };
  if (f === "UPCOMING") where.status = { in: ["TRAINER_ASSIGNED", "CONFIRMED"] };
  else if (f !== "ALL") where.status = f;
  const r = await listBookings(where, "TRAINER", page, 15, f === "UPCOMING" ? { startAt: "asc" } : { startAt: "desc" });
  return { filter: f, ...r };
}

export async function trainerStudents(me: SessionUser) {
  const t = await profileOf(me);
  const bookings = await prisma.booking.findMany({
    where: { trainerId: t.id, status: { in: ["CONFIRMED", "COMPLETED"] } },
    select: { status: true, startAt: true, sessionsDone: true, courseId: true, course: { select: { title: true, totalSessions: true } }, user: { select: { id: true, name: true, email: true, phone: true, avatarKey: true } } },
    orderBy: { startAt: "asc" },
  });
  const now = new Date();
  type Row = { user: { id: string; name: string; email: string; phone: string | null; hasAvatar: boolean }; completed: number; upcoming: number; courses: Map<string, { title: string; total: number; done: number }>; next?: Date };
  const map = new Map<string, Row>();
  for (const b of bookings) {
    const s: Row = map.get(b.user.id) ?? { user: { id: b.user.id, name: b.user.name, email: b.user.email, phone: b.user.phone, hasAvatar: !!b.user.avatarKey }, completed: 0, upcoming: 0, courses: new Map() };
    const c = s.courses.get(b.courseId) ?? { title: b.course.title, total: b.course.totalSessions, done: 0 };
    s.completed += b.sessionsDone;
    c.done += b.sessionsDone;
    if (b.status === "CONFIRMED" && b.startAt >= now) { s.upcoming++; s.next ??= b.startAt; }
    s.courses.set(b.courseId, c);
    map.set(b.user.id, s);
  }
  return [...map.values()]
    .sort((a, b) => (b.next ? 1 : 0) - (a.next ? 1 : 0) || b.completed - a.completed)
    .map((s) => ({ user: s.user, completed: s.completed, upcoming: s.upcoming, next: s.next ?? null, courses: [...s.courses.values()] }));
}

export async function trainerSchedule(me: SessionUser, q: Q) {
  const t = await profileOf(me);
  const today = todayInDhaka();
  const start = q.start && isDateString(q.start) ? q.start : today;
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const [bookings, slotsOf] = await Promise.all([
    prisma.booking.findMany({
      where: { trainerId: t.id, status: { in: ["TRAINER_ASSIGNED", "CONFIRMED", "COMPLETED"] }, startAt: { gte: dhakaToUtc(start, 0), lt: dhakaToUtc(addDays(start, 7), 0) } },
      select: { id: true, status: true, startAt: true, user: { select: { name: true, phone: true } }, course: { select: { title: true } }, area: { select: { name: true } } },
      orderBy: { startAt: "asc" },
    }),
    getSlotsForTrainers([t.id], days),
  ]);
  return {
    start, today,
    days: days.map((d) => ({ date: d, bookings: bookings.filter((b) => utcToDhakaDate(b.startAt) === d), openSlots: slotsOf(t.id, d).filter((s) => s.available).map((s) => s.startMinute) })),
  };
}

export async function trainerAvailability(me: SessionUser) {
  const t = await profileOf(me);
  const [rules, overrides] = await Promise.all([
    prisma.availability.findMany({ where: { trainerId: t.id, isActive: true }, orderBy: [{ dayOfWeek: "asc" }, { startMinute: "asc" }] }),
    prisma.availabilitySlot.findMany({ where: { trainerId: t.id, date: { gte: new Date(Date.now() - 86400_000) } }, orderBy: { date: "asc" } }),
  ]);
  return {
    sessionMinutes: t.sessionMinutes,
    rules: rules.map((r) => ({ dayOfWeek: r.dayOfWeek, startMinute: r.startMinute, endMinute: r.endMinute, slotMinutes: r.slotMinutes, bufferMinutes: r.bufferMinutes, breakStartMinute: r.breakStartMinute, breakEndMinute: r.breakEndMinute })),
    overrides: overrides.map((o) => ({ id: o.id, date: o.date.toISOString().slice(0, 10), startMinute: o.startMinute, endMinute: o.endMinute, type: o.type, reason: o.reason })),
  };
}

export async function trainerLocations(me: SessionUser) {
  const t = await profileOf(me);
  const [tree, locations, upcoming] = await Promise.all([
    getLocationTree(),
    prisma.trainerLocation.findMany({ where: { trainerId: t.id }, include: { area: { select: { name: true, district: { select: { name: true } } } } }, orderBy: { createdAt: "asc" } }),
    prisma.booking.groupBy({ by: ["areaId"], where: { trainerId: t.id, status: { in: ACTIVE_STATUSES }, startAt: { gt: new Date() } }, _count: true }),
  ]);
  const counts = new Map(upcoming.map((u) => [u.areaId, u._count]));
  return { tree, locations: locations.map((l) => ({ id: l.id, meetingPoint: l.meetingPoint, area: l.area, upcoming: counts.get(l.areaId) ?? 0 })) };
}

export async function trainerCourses(me: SessionUser) {
  const t = await profileOf(me);
  const [courses, mine] = await Promise.all([
    prisma.course.findMany({ where: { status: "ACTIVE", deletedAt: null }, include: { category: { select: { name: true } } }, orderBy: [{ category: { sortOrder: "asc" } }, { title: "asc" }] }),
    prisma.trainerCourse.findMany({ where: { trainerId: t.id } }),
  ]);
  const byId = new Map(mine.map((m) => [m.courseId, m]));
  const rows = courses.map((c) => {
    const m = byId.get(c.id);
    return { id: c.id, title: c.title, summary: c.summary, category: c.category.name, level: c.level, totalSessions: c.totalSessions, sessionMinutes: c.sessionMinutes, price: toNumber(c.price), offered: !!m?.isActive };
  });
  return rows.sort((a, b) => Number(b.offered) - Number(a.offered));
}

export async function trainerEarningsView(me: SessionUser) {
  const t = await profileOf(me);
  const [e, settings] = await Promise.all([trainerEarnings(t.id), getSettings()]);
  return { ...e, platformFeePercent: settings.platformFeePercent };
}

export async function trainerReviews(me: SessionUser) {
  const t = await profileOf(me);
  const reviews = await prisma.review.findMany({
    where: { trainerId: t.id, status: { not: "REMOVED" } },
    orderBy: { createdAt: "desc" },
    select: { id: true, rating: true, behaviorRating: true, comment: true, status: true, isReported: true, createdAt: true, user: { select: { id: true, name: true, avatarKey: true } }, booking: { select: { course: { select: { title: true } } } } },
  });
  return { ratingAvg: t.ratingAvg, ratingCount: t.ratingCount, reviews: reviews.map(({ user: { avatarKey, ...u }, ...r }) => ({ ...r, user: { ...u, hasAvatar: !!avatarKey } })) };
}
