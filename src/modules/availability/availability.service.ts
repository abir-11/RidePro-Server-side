import type { BookingStatus, Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma, type Tx } from "~/config/database";
import type { SessionUser } from "~/modules/auth/auth.model";
import { getSettings } from "~/modules/settings/settings.service";
import { audit } from "~/shared/audit";
import { cached, type Model } from "~/shared/cache";
import { badRequest, notFound } from "~/shared/errors";
import { addDays, dateOnly, dhakaToUtc, todayInDhaka, utcToDhakaDate, utcToDhakaMinutes } from "~/shared/time";
import { generateSlots, openWindows } from "./availability.slots";
import type { availabilityReplaceSchema, slotOverrideSchema } from "./availability.validation";

/** Statuses that hold time in a trainer's or student's calendar. Mirrors the database exclusion constraints. */
export const ACTIVE_STATUSES: BookingStatus[] = ["PENDING", "TRAINER_ASSIGNED", "CONFIRMED"];

export type Slot = { startMinute: number; endMinute: number; startAt: string; endAt: string; available: boolean; reason?: "booked" | "blocked" | "past" };

/** Only approved, licence-verified, active trainers can ever be assigned. */
export const assignableTrainerWhere: Prisma.TrainerProfileWhereInput = {
  licenseVerified: true,
  isSuspended: false,
  user: { status: "ACTIVE", deletedAt: null, role: "TRAINER" },
};

/**
 * Slots for trainers on dates, marked unavailable where booked or too soon. Reads everything in one
 * go, however many trainers and dates are asked for.
 */
export async function getSlotsForTrainers(trainerIds: string[], dates: string[], now = new Date()) {
  const settings = await getSettings();
  const today = todayInDhaka();
  const open = dates.filter((d) => d >= today && d <= addDays(today, settings.bookingHorizonDays)).sort();
  const result = new Map<string, Slot[]>();
  const get = (trainerId: string, date: string) => result.get(`${trainerId} ${date}`) ?? [];
  const from = open[0], to = open[open.length - 1];
  if (!from || !to || !trainerIds.length) return get;

  const trainers = await prisma.trainerProfile.findMany({
    where: { id: { in: trainerIds }, isSuspended: false, isAcceptingBookings: true },
    select: {
      id: true,
      sessionMinutes: true,
      availability: true,
      slotOverrides: { where: { date: { gte: dateOnly(from), lte: dateOnly(to) } } },
      bookings: { where: { status: { in: ACTIVE_STATUSES }, startAt: { lt: dhakaToUtc(to, 1440) }, endAt: { gt: dhakaToUtc(from, 0) } }, select: { startAt: true, endAt: true } },
    },
  });
  const earliest = new Date(now.getTime() + settings.minLeadHours * 3600_000);
  for (const t of trainers)
    for (const date of open) {
      const overrides = t.slotOverrides.filter((o) => o.date.toISOString().slice(0, 10) === date);
      const slots = generateSlots({ date, rules: t.availability, overrides, defaultSlotMinutes: t.sessionMinutes }).map((s) => {
        const range = { startAt: dhakaToUtc(date, s.startMinute), endAt: dhakaToUtc(date, s.endMinute) };
        const reason = range.startAt < earliest ? ("past" as const) : t.bookings.some((b) => overlaps(b, range)) ? ("booked" as const) : undefined;
        return { ...s, startAt: range.startAt.toISOString(), endAt: range.endAt.toISOString(), available: !reason, ...(reason ? { reason } : {}) };
      });
      result.set(`${t.id} ${date}`, slots);
    }
  return get;
}

/** Slots for one trainer on a date. */
export async function getTrainerSlots(trainerId: string, date: string, now = new Date()): Promise<Slot[]> {
  return (await getSlotsForTrainers([trainerId], [date], now))(trainerId, date);
}

type Range = { startAt: Date; endAt: Date };

const overlaps = (a: Range, b: Range) => a.startAt < b.endAt && a.endAt > b.startAt;

const loadCourse = (courseId: string, db: Tx) =>
  db.course.findFirst({
    where: { id: courseId, status: "ACTIVE", deletedAt: null, category: { status: "ACTIVE" } },
    select: { sessionMinutes: true, category: { select: { vehicleType: true } } },
  });

/**
 * Everything needed to answer "can RidePro run this course here, then?" for a range of dates.
 * Without a chosen trainer, students only see the combined result.
 */
async function loadPool(course: Awaited<ReturnType<typeof loadCourse>>, courseId: string, areaId: string, from: string, to: string, db: Tx, bikeId?: string) {
  if (!course) throw notFound("This course is not available.");
  const vehicleType = course.category.vehicleType;
  const during = { startAt: { lt: dhakaToUtc(to, 1440) }, endAt: { gt: dhakaToUtc(from, 0) } };
  const [trainers, waiting, bike] = await Promise.all([
    db.trainerProfile.findMany({
      where: {
        ...assignableTrainerWhere,
        isAcceptingBookings: true,
        locations: { some: { areaId } },
        courses: { some: { isActive: true, course: { category: { vehicleType } } }, none: { courseId, isActive: false } },
      },
      select: {
        id: true,
        availability: true,
        slotOverrides: { where: { date: { gte: dateOnly(from), lte: dateOnly(to) } } },
        bookings: { where: { status: { in: ACTIVE_STATUSES }, ...during }, select: { startAt: true, endAt: true } },
      },
    }),
    // Requests nobody is assigned to yet still need one of these trainers.
    db.booking.findMany({ where: { status: "PENDING", trainerId: null, areaId, course: { category: { vehicleType } }, ...during }, select: { startAt: true, endAt: true, preferredTrainerId: true } }),
    bikeId ? db.booking.findMany({ where: { bikeId, status: { in: ACTIVE_STATUSES }, ...during }, select: { startAt: true, endAt: true } }) : [],
  ]);
  return { sessionMinutes: course.sessionMinutes, trainers, waiting, bike };
}

/** With `trainerId`, only that trainer's hours count, and requests for the same trainer hold their time. */
function slotsFromPool(pool: Awaited<ReturnType<typeof loadPool>>, date: string, earliest: Date, trainerId?: string): Slot[] {
  const starts = new Set<number>();
  const perTrainer = pool.trainers.map((t) => {
    const overrides = t.slotOverrides.filter((o) => o.date.toISOString().slice(0, 10) === date);
    // Offer lessons of the course's own length inside each trainer's working hours.
    for (const s of generateSlots({ date, rules: t.availability.map((r) => ({ ...r, slotMinutes: pool.sessionMinutes })), overrides, defaultSlotMinutes: pool.sessionMinutes })) if (!trainerId || trainerId === t.id) starts.add(s.startMinute);
    return { id: t.id, windows: openWindows({ date, rules: t.availability, overrides }), bookings: t.bookings };
  });
  return [...starts].sort((a, b) => a - b).map((startMinute) => {
    const endMinute = startMinute + pool.sessionMinutes;
    const range = { startAt: dhakaToUtc(date, startMinute), endAt: dhakaToUtc(date, endMinute) };
    const free = perTrainer.filter((t) => t.windows.some((w) => w.start <= startMinute && w.end >= endMinute) && !t.bookings.some((b) => overlaps(b, range)));
    const waiting = pool.waiting.filter((b) => overlaps(b, range));
    const chosenBusy = !!trainerId && (!free.some((t) => t.id === trainerId) || waiting.some((b) => b.preferredTrainerId === trainerId));
    const reason = range.startAt < earliest ? ("past" as const) : free.length - waiting.length <= 0 || chosenBusy || pool.bike.some((b) => overlaps(b, range)) ? ("booked" as const) : undefined;
    return { startMinute, endMinute, startAt: range.startAt.toISOString(), endAt: range.endAt.toISOString(), available: !reason, ...(reason ? { reason } : {}) };
  });
}

async function bookingRange(now: Date) {
  const settings = await getSettings();
  const today = todayInDhaka();
  return { today, last: addDays(today, settings.bookingHorizonDays), earliest: new Date(now.getTime() + settings.minLeadHours * 3600_000) };
}

export type Choice = { trainerId?: string; bikeId?: string };

/** Times a student can request for a course in an area on one date, for a chosen trainer and bike if given. */
export async function getCourseSlots(courseId: string, areaId: string, date: string, db: Tx = prisma, now = new Date(), choice: Choice = {}): Promise<Slot[]> {
  const [{ today, last, earliest }, course] = await Promise.all([bookingRange(now), loadCourse(courseId, db)]);
  if (date < today || date > last) return [];
  return slotsFromPool(await loadPool(course, courseId, areaId, date, date, db, choice.bikeId), date, earliest, choice.trainerId);
}

/** What decides which trainers can teach a course in an area. */
const POOL_MODELS: Model[] = ["Course", "CourseCategory", "TrainerProfile", "TrainerCourse", "TrainerLocation", "User"];

/** Dates within the booking horizon that still have at least one free time. */
export const getCourseDates = (courseId: string, areaId: string, choice: Choice = {}) => cached(`dates:${courseId}:${areaId}:${choice.trainerId ?? ""}:${choice.bikeId ?? ""}`, 30, [...POOL_MODELS, "Availability", "AvailabilitySlot", "Booking", "PlatformSetting"], () => loadCourseDates(courseId, areaId, choice));

async function loadCourseDates(courseId: string, areaId: string, choice: Choice, now = new Date()) {
  const [{ today, last, earliest }, course] = await Promise.all([bookingRange(now), loadCourse(courseId, prisma)]);
  const pool = await loadPool(course, courseId, areaId, today, last, prisma, choice.bikeId);
  const dates: string[] = [];
  if (pool.trainers.length) for (let d = today; d <= last; d = addDays(d, 1)) if (slotsFromPool(pool, d, earliest, choice.trainerId).some((s) => s.available)) dates.push(d);
  return { dates, from: today, to: last };
}

/** Areas where a verified trainer can teach this kind of vehicle. */
export const getCourseAreas = (courseId: string) => cached(`areas:${courseId}`, 120, [...POOL_MODELS, "Area", "District"], () => loadCourseAreas(courseId));

async function loadCourseAreas(courseId: string) {
  const course = await prisma.course.findFirst({ where: { id: courseId, status: "ACTIVE", deletedAt: null }, select: { category: { select: { vehicleType: true } } } });
  if (!course) throw notFound("This course is not available.");
  const areas = await prisma.area.findMany({
    where: {
      isActive: true,
      trainerLocations: { some: { trainer: { ...assignableTrainerWhere, isAcceptingBookings: true, courses: { some: { isActive: true, course: { category: { vehicleType: course.category.vehicleType } } }, none: { courseId, isActive: false } } } } },
    },
    select: { id: true, name: true, district: { select: { name: true } } },
    orderBy: [{ district: { name: "asc" } }, { name: "asc" }],
  });
  return areas.map((a) => ({ id: a.id, name: a.name, district: a.district.name }));
}

/** Trainers a student can ask for: verified, active, and teaching this kind of vehicle in the area. */
export const getCourseTrainers = (courseId: string, areaId: string) =>
  cached(`course-trainers:${courseId}:${areaId}`, 60, POOL_MODELS, async () => {
    const course = await loadCourse(courseId, prisma);
    if (!course) throw notFound("This course is not available.");
    const { vehicleType } = course.category;
    const rows = await prisma.trainerProfile.findMany({
      where: { ...assignableTrainerWhere, isAcceptingBookings: true, locations: { some: { areaId } }, courses: { some: { isActive: true, course: { category: { vehicleType } } }, none: { courseId, isActive: false } } },
      orderBy: [{ ratingAvg: "desc" }, { completedSessions: "desc" }, { id: "asc" }],
      take: 50,
      select: { id: true, slug: true, headline: true, gender: true, teachingYears: true, ratingAvg: true, ratingCount: true, user: { select: { id: true, name: true, avatarKey: true } } },
    });
    return rows.map((t) => ({ id: t.id, slug: t.slug, userId: t.user.id, name: t.user.name, hasAvatar: !!t.user.avatarKey, headline: t.headline, gender: t.gender, teachingYears: t.teachingYears, rating: Math.round(t.ratingAvg * 10) / 10, ratingCount: t.ratingCount }));
  });

const PAUSED = "Not accepting new bookings";

type TargetBooking = { id: string; courseId: string; areaId: string; startAt: Date; endAt: Date };

/**
 * Verified trainers for a booking, each with the reason they cannot take it (if any).
 * The same check runs again inside the assignment transaction.
 */
export async function checkTrainersFor(b: TargetBooking, db: Tx = prisma, trainerId?: string) {
  const date = utcToDhakaDate(b.startAt);
  const startMinute = utcToDhakaMinutes(b.startAt);
  const endMinute = startMinute + (b.endAt.getTime() - b.startAt.getTime()) / 60_000;
  const course = await db.course.findUniqueOrThrow({ where: { id: b.courseId }, select: { category: { select: { vehicleType: true } } } });
  const trainers = await db.trainerProfile.findMany({
    where: { ...assignableTrainerWhere, ...(trainerId ? { id: trainerId } : {}) },
    select: {
      id: true, slug: true, userId: true, ratingAvg: true, ratingCount: true, completedSessions: true, teachingYears: true, isAcceptingBookings: true,
      user: { select: { id: true, name: true, phone: true, avatarKey: true } },
      locations: { select: { areaId: true, area: { select: { name: true } } } },
      courses: { select: { courseId: true, isActive: true, course: { select: { category: { select: { vehicleType: true } } } } } },
      availability: true,
      slotOverrides: { where: { date: dateOnly(date) } },
      bookings: { where: { status: { in: ACTIVE_STATUSES }, id: { not: b.id }, startAt: { lt: dhakaToUtc(date, 1440) }, endAt: { gt: dhakaToUtc(date, 0) } }, select: { startAt: true, endAt: true, code: true } },
    },
  });
  return trainers
    .map((t) => {
      const clash = t.bookings.find((x) => overlaps(x, b));
      const exact = t.courses.find((c) => c.courseId === b.courseId);
      const teaches = exact ? exact.isActive : t.courses.some((c) => c.isActive && c.course.category.vehicleType === course.category.vehicleType);
      const problem = !teaches
        ? "Does not teach this course"
        : !t.locations.some((l) => l.areaId === b.areaId)
          ? "Does not train in this area"
          : clash
            ? `Already booked at this time (${clash.code})`
            : !openWindows({ date, rules: t.availability, overrides: t.slotOverrides }).some((w) => w.start <= startMinute && w.end >= endMinute)
              ? "Not working at this time"
              : !t.isAcceptingBookings
                ? PAUSED
                : null;
      return {
        id: t.id, slug: t.slug, userId: t.userId, name: t.user.name, phone: t.user.phone, hasAvatar: !!t.user.avatarKey,
        rating: Math.round(t.ratingAvg * 10) / 10, ratingCount: t.ratingCount, completedSessions: t.completedSessions, teachingYears: t.teachingYears,
        areas: t.locations.map((l) => l.area.name), bookingsThatDay: t.bookings.length, available: !problem, problem, paused: problem === PAUSED,
      };
    })
    .sort((a, b) => Number(b.available) - Number(a.available) || a.bookingsThatDay - b.bookingsThatDay || b.rating - a.rating);
}

type Rules = z.output<typeof availabilityReplaceSchema>["rules"];

export async function getMySchedule(trainerId: string) {
  const [rules, overrides] = await Promise.all([
    prisma.availability.findMany({ where: { trainerId }, orderBy: [{ dayOfWeek: "asc" }, { startMinute: "asc" }] }),
    prisma.availabilitySlot.findMany({ where: { trainerId, date: { gte: new Date(Date.now() - 86400_000) } }, orderBy: { date: "asc" } }),
  ]);
  return { rules, overrides };
}

/** Replaces a trainer's weekly schedule. Existing bookings are kept. */
export async function replaceSchedule(trainerId: string, rules: Rules) {
  const overlap = rules.some((a, i) => rules.slice(i + 1).some((b) => a.dayOfWeek === b.dayOfWeek && a.startMinute < b.endMinute && b.startMinute < a.endMinute));
  if (overlap) throw badRequest("Two time windows on the same day overlap. Please adjust them.");
  await prisma.$transaction([
    prisma.availability.deleteMany({ where: { trainerId } }),
    prisma.availability.createMany({ data: rules.map((r) => ({ ...r, trainerId, breakStartMinute: r.breakStartMinute ?? null, breakEndMinute: r.breakEndMinute ?? null })) }),
  ]);
}

/** Admin intervention: replace a trainer's weekly schedule. */
export async function adminReplaceSchedule(admin: SessionUser, trainerId: string, rules: Rules, ip: string) {
  if (!(await prisma.trainerProfile.findUnique({ where: { id: trainerId }, select: { id: true } }))) throw notFound("Trainer not found.");
  await replaceSchedule(trainerId, rules);
  await audit({ actorId: admin.id, action: "AVAILABILITY_ADMIN_CHANGED", targetType: "TrainerProfile", targetId: trainerId, metadata: { rules: rules.length }, ipAddress: ip });
}

/** Extra or blocked time on one date. Blocking warns about bookings in that time but does not cancel them. */
export async function addOverride(trainerId: string, { date, startMinute, endMinute, type, reason }: z.output<typeof slotOverrideSchema>) {
  if (date < todayInDhaka()) throw badRequest("Choose today or a future date.");
  const clashes =
    type === "BLOCKED" ? await prisma.booking.count({ where: { trainerId, status: { in: ACTIVE_STATUSES }, startAt: { lt: dhakaToUtc(date, endMinute) }, endAt: { gt: dhakaToUtc(date, startMinute) } } }) : 0;
  const row = await prisma.availabilitySlot.create({ data: { trainerId, date: dateOnly(date), startMinute, endMinute, type, reason } });
  return { ...row, warning: clashes ? `${clashes} existing booking(s) fall in this blocked time. They are not cancelled automatically.` : undefined };
}

export async function removeOverride(trainerId: string, id: string) {
  const r = await prisma.availabilitySlot.deleteMany({ where: { id, trainerId } });
  if (r.count === 0) throw notFound("Override not found.");
}
