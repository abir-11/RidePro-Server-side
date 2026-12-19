import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "~/config/database";
import { checkTrainersFor, getCourseAreas, getCourseDates, getCourseSlots, getTrainerSlots } from "~/modules/availability/availability.service";
import { assignTrainer, cancelBooking, completeSession, confirmBooking, createBooking, getBookingForActor, rejectBooking, scheduleSession, unassignTrainer } from "~/modules/train/train.service";
import { createReview } from "~/modules/review/review.service";
import { saveSettings, DEFAULT_SETTINGS } from "~/modules/settings/settings.service";
import { dateOnly, dhakaToUtc } from "~/shared/time";
import type { SessionUser } from "~/modules/auth/auth.model";
import { futureDate, makeTrainer, makeUser, makeWorld, resetDb } from "./helpers";

let world: Awaited<ReturnType<typeof makeWorld>>;
let trainer: Awaited<ReturnType<typeof makeTrainer>>;
let admin: SessionUser;

beforeEach(async () => {
  await resetDb();
  await saveSettings(DEFAULT_SETTINGS);
  world = await makeWorld();
  trainer = await makeTrainer(world);
  admin = await makeUser("ADMIN");
});

const input = (date: string, startMinute = 540) => ({ courseId: world.course.id, areaId: world.mirpur.id, date, startMinute });
const read = (id: string) => prisma.booking.findUniqueOrThrow({ where: { id }, include: { payment: true, assignments: true } });
const slots = (date: string) => getCourseSlots(world.course.id, world.mirpur.id, date);
async function confirmed(student: SessionUser, date = futureDate(3), startMinute = 540) {
  const b = await createBooking(student, input(date, startMinute));
  await assignTrainer(admin, b.id, { trainerId: trainer.profile.id, confirm: true });
  return b;
}

describe("availability shown to students", () => {
  it("offers times for a course and area, and counts free trainers against open requests", async () => {
    const date = futureDate(3);
    expect((await slots(date)).map((s) => s.startMinute)).toEqual([540, 600, 660]);
    await createBooking(await makeUser(), input(date, 600));
    expect((await slots(date)).find((s) => s.startMinute === 600)?.available).toBe(false);
    await makeTrainer(world); // a second trainer frees the time up again
    expect((await slots(date)).find((s) => s.startMinute === 600)?.available).toBe(true);
  });
  it("uses the course's own lesson length inside working hours", async () => {
    await prisma.course.update({ where: { id: world.course.id }, data: { sessionMinutes: 90 } });
    expect((await slots(futureDate(3))).map((s) => [s.startMinute, s.endMinute])).toEqual([[540, 630], [630, 720]]);
  });
  it("hides dates with nothing free, areas without trainers, and dates out of range", async () => {
    const blocked = futureDate(4);
    await prisma.availabilitySlot.create({ data: { trainerId: trainer.profile.id, date: dateOnly(blocked), startMinute: 0, endMinute: 1440, type: "BLOCKED" } });
    const { dates } = await getCourseDates(world.course.id, world.mirpur.id);
    expect(dates).toContain(futureDate(3));
    expect(dates).not.toContain(blocked);
    expect((await getCourseAreas(world.course.id)).map((a) => a.id)).toEqual([world.mirpur.id]);
    expect(await getCourseSlots(world.course.id, world.uttara.id, futureDate(3))).toEqual([]);
    expect(await slots("2020-01-01")).toEqual([]);
    expect(await slots(futureDate(400))).toEqual([]);
  });
  it("ignores trainers who are suspended, unverified or not accepting bookings", async () => {
    for (const data of [{ isSuspended: true }, { isSuspended: false, licenseVerified: false }, { licenseVerified: true, isAcceptingBookings: false }]) {
      await prisma.trainerProfile.update({ where: { id: trainer.profile.id }, data });
      expect(await slots(futureDate(3))).toEqual([]);
    }
  });
});

describe("booking request", () => {
  it("is pending without a trainer, priced by the course, and notifies the admin instead of a trainer", async () => {
    const student = await makeUser();
    const b = await createBooking(student, input(futureDate(3)));
    expect(b.status).toBe("PENDING");
    expect(b.trainer).toBeNull();
    expect(b.price).toBe(4800);
    expect(b.sessionsTotal).toBe(4);
    const row = await read(b.id);
    expect(row.payment?.status).toBe("UNPAID");
    expect(Number(row.payment?.platformFee)).toBe(480);
    expect(await prisma.notification.count({ where: { userId: admin.id, type: "BOOKING_REQUEST" } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: student.id, type: "BOOKING_SUBMITTED" } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: trainer.user.id } })).toBe(0);
  });
  it("rejects times outside the schedule, areas without trainers, inactive courses and unverified emails", async () => {
    const student = await makeUser();
    await expect(createBooking(student, input(futureDate(3), 800))).rejects.toThrow(/not offered/);
    await expect(createBooking(student, { ...input(futureDate(3)), areaId: world.uttara.id })).rejects.toThrow(/not offered/);
    await expect(createBooking(await makeUser("USER", { verified: false }), input(futureDate(3)))).rejects.toThrow(/verify your email/);
    await prisma.course.update({ where: { id: world.course.id }, data: { status: "ARCHIVED" } });
    await expect(createBooking(student, input(futureDate(3)))).rejects.toThrow(/not available/);
  });
  it("does not let trainers or admins book as students", async () => {
    await expect(createBooking(trainer.user, input(futureDate(3)))).rejects.toThrow(/Only student/);
    await expect(createBooking(admin, input(futureDate(3)))).rejects.toThrow(/Only student/);
  });
  it("accepts only as many simultaneous requests as there are trainers", async () => {
    const students = await Promise.all(Array.from({ length: 6 }, () => makeUser()));
    const date = futureDate(5);
    const results = await Promise.allSettled(students.map((s) => createBooking(s, input(date, 660))));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
  it("stops a student holding two sessions at the same time", async () => {
    const s = await makeUser();
    await makeTrainer(world);
    await createBooking(s, input(futureDate(3)));
    await expect(createBooking(s, input(futureDate(3)))).rejects.toThrow(/already have a session/);
  });
});

describe("trainer assignment", () => {
  it("assigns, then confirms, with history, audit and notifications", async () => {
    const s = await makeUser();
    const b = await createBooking(s, input(futureDate(3)));
    await expect(confirmBooking(admin, b.id)).rejects.toThrow(/Assign a trainer/);
    await assignTrainer(admin, b.id, { trainerId: trainer.profile.id, note: "Closest trainer" });
    let row = await read(b.id);
    expect(row.status).toBe("TRAINER_ASSIGNED");
    expect(row.assignments[0]).toMatchObject({ action: "ASSIGNED", assignedById: admin.id, note: "Closest trainer" });
    const seen = await getBookingForActor(s, b.id);
    expect(seen.trainer?.user.name).toBe(trainer.user.name);
    expect(seen.trainer?.user.phone).toBeNull(); // phone only after confirmation
    await confirmBooking(admin, b.id);
    row = await read(b.id);
    expect(row.status).toBe("CONFIRMED");
    expect((await getBookingForActor(s, b.id)).trainer?.user.phone).toBeTruthy();
    expect(await prisma.notification.count({ where: { userId: trainer.user.id, type: "BOOKING_CONFIRMED" } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: s.id, type: "BOOKING_CONFIRMED" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { targetId: b.id, action: { in: ["BOOKING_TRAINER_ASSIGNED", "BOOKING_CONFIRMED"] } } })).toBe(2);
  });
  it("is closed to students and trainers", async () => {
    const s = await makeUser();
    const b = await createBooking(s, input(futureDate(3)));
    for (const who of [s, trainer.user]) {
      await expect(assignTrainer(who, b.id, { trainerId: trainer.profile.id })).rejects.toThrow(/permission/);
      await expect(confirmBooking(who, b.id)).rejects.toThrow(/permission/);
      await expect(rejectBooking(who, b.id, "no thanks")).rejects.toThrow(/permission/);
      await expect(unassignTrainer(who, b.id)).rejects.toThrow(/permission/);
    }
    // A trainer cannot even see a request that is not theirs.
    await expect(getBookingForActor(trainer.user, b.id)).rejects.toThrow(/not found/i);
  });
  it("refuses trainers who are unapproved, suspended, busy, off duty or in another area", async () => {
    const b = await createBooking(await makeUser(), input(futureDate(3)));
    const other = await makeTrainer(world);
    const id = other.profile.id;
    const attempt = () => assignTrainer(admin, b.id, { trainerId: id });
    await prisma.trainerProfile.update({ where: { id }, data: { licenseVerified: false } });
    await expect(attempt()).rejects.toThrow(/approved and active/);
    await prisma.trainerProfile.update({ where: { id }, data: { licenseVerified: true, isSuspended: true } });
    await expect(attempt()).rejects.toThrow(/approved and active/);
    await prisma.trainerProfile.update({ where: { id }, data: { isSuspended: false } });
    await prisma.availabilitySlot.create({ data: { trainerId: id, date: dateOnly(futureDate(3)), startMinute: 0, endMinute: 1440, type: "BLOCKED" } });
    await expect(attempt()).rejects.toThrow(/Not working/);
    await prisma.availabilitySlot.deleteMany();
    await prisma.trainerLocation.updateMany({ where: { trainerId: id }, data: { areaId: world.uttara.id } });
    await expect(attempt()).rejects.toThrow(/does not train in this area/i);
    const options = await checkTrainersFor(await prisma.booking.findUniqueOrThrow({ where: { id: b.id } }));
    expect(options.map((o) => [o.id, o.available])).toEqual([[trainer.profile.id, true], [id, false]]);
  });
  it("never double-books a trainer, even when two admins assign at once", async () => {
    const second = await makeTrainer(world);
    const date = futureDate(4);
    const a = await createBooking(await makeUser(), input(date));
    const b = await createBooking(await makeUser(), input(date));
    const r = await Promise.allSettled([a, b].map((x) => assignTrainer(admin, x.id, { trainerId: trainer.profile.id, confirm: true })));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const loser = r[0]!.status === "rejected" ? a : b;
    await assignTrainer(admin, loser.id, { trainerId: second.profile.id, confirm: true });
    expect((await read(loser.id)).status).toBe("CONFIRMED");
  });
  it("is backed by database constraints when the app checks are bypassed", async () => {
    const startAt = dhakaToUtc(futureDate(6), 540);
    const endAt = dhakaToUtc(futureDate(6), 600);
    const later = { startAt: new Date(startAt.getTime() + 30 * 60_000), endAt: new Date(endAt.getTime() + 30 * 60_000) };
    const base = async () => ({ userId: (await makeUser()).id, trainerId: trainer.profile.id, courseId: world.course.id, areaId: world.mirpur.id, price: 1000 });
    const first = await prisma.booking.create({ data: { ...(await base()), code: "RAW1", startAt, endAt, status: "CONFIRMED" } });
    await expect(prisma.booking.create({ data: { ...(await base()), code: "RAW2", ...later, status: "TRAINER_ASSIGNED" } })).rejects.toThrow(/booking_no_overlap|23P01/);
    await expect(prisma.booking.create({ data: { ...(await base()), trainerId: null, userId: first.userId, code: "RAW3", ...later } })).rejects.toThrow(/booking_student_no_overlap|23P01/);
    await expect(prisma.booking.create({ data: { ...(await base()), trainerId: null, code: "RAW4", startAt, endAt, status: "CONFIRMED" } })).rejects.toThrow(/booking_trainer_matches_status|23514/);
    await prisma.booking.create({ data: { ...(await base()), code: "RAW5", startAt, endAt, status: "CANCELLED" } }); // holds no time
  });
  it("changes and removes a trainer, keeping the history", async () => {
    const s = await makeUser();
    const second = await makeTrainer(world);
    const b = await createBooking(s, input(futureDate(3)));
    await assignTrainer(admin, b.id, { trainerId: trainer.profile.id });
    await expect(assignTrainer(admin, b.id, { trainerId: trainer.profile.id })).rejects.toThrow(/already assigned/);
    await assignTrainer(admin, b.id, { trainerId: second.profile.id });
    await expect(getBookingForActor(trainer.user, b.id)).rejects.toThrow(/not found/i);
    await unassignTrainer(admin, b.id, "Trainer is ill");
    const row = await read(b.id);
    expect([row.status, row.trainerId]).toEqual(["PENDING", null]);
    expect(row.assignments.map((a) => a.action).sort()).toEqual(["ASSIGNED", "CHANGED", "UNASSIGNED"]);
    await assignTrainer(admin, b.id, { trainerId: trainer.profile.id, confirm: true });
    await assignTrainer(admin, b.id, { trainerId: second.profile.id }); // still possible once confirmed
    expect((await read(b.id)).status).toBe("CONFIRMED");
  });
  it("will not confirm a trainer who became unavailable after being assigned", async () => {
    const b = await createBooking(await makeUser(), input(futureDate(3)));
    await assignTrainer(admin, b.id, { trainerId: trainer.profile.id });
    await prisma.trainerProfile.update({ where: { id: trainer.profile.id }, data: { isSuspended: true } });
    await expect(confirmBooking(admin, b.id)).rejects.toThrow(/can no longer take/);
  });
});

describe("status changes", () => {
  it("rejecting frees the time and cannot be undone", async () => {
    const date = futureDate(3);
    const b = await createBooking(await makeUser(), input(date));
    await rejectBooking(admin, b.id, "No trainers that day");
    expect((await slots(date)).find((x) => x.startMinute === 540)?.available).toBe(true);
    expect((await read(b.id)).payment).toBeNull();
    await expect(assignTrainer(admin, b.id, { trainerId: trainer.profile.id })).rejects.toThrow(/rejected booking/);
    await expect(cancelBooking(admin, b.id, "Again")).rejects.toThrow(/cannot become/);
  });
  it("applies the cancellation window, and only to the student's own booking", async () => {
    const s = await makeUser();
    const b = await confirmed(s);
    const start = (await read(b.id)).startAt;
    await expect(cancelBooking(await makeUser(), b.id, "Not mine")).rejects.toThrow(/not found/i);
    await expect(cancelBooking(trainer.user, b.id, "Busy")).rejects.toThrow(/admin can reassign/);
    await expect(cancelBooking(s, b.id, "Change of plan", new Date(start.getTime() - 2 * 3600_000))).rejects.toThrow(/up to 12 hours/);
    await cancelBooking(s, b.id, "Change of plan", new Date(start.getTime() - 48 * 3600_000));
    expect((await read(b.id)).status).toBe("CANCELLED");
    expect(await prisma.notification.count({ where: { userId: trainer.user.id, type: "BOOKING_CANCELLED" } })).toBe(1);
  });
  it("runs a course session by session, completes it, then allows exactly one review", async () => {
    await prisma.course.update({ where: { id: world.course.id }, data: { totalSessions: 2 } });
    const s = await makeUser();
    const b = await confirmed(s);
    await expect(completeSession(trainer.user, b.id, {})).rejects.toThrow(/once it has started/);
    const after = async () => new Date((await read(b.id)).startAt.getTime() + 3600_000);
    await completeSession(trainer.user, b.id, { feedback: "Good progress", progressScore: 50 }, await after());
    expect((await read(b.id)).status).toBe("CONFIRMED");
    await expect(completeSession(trainer.user, b.id, {}, await after())).rejects.toThrow(/already logged/);
    await expect(createReview(s, { bookingId: b.id, rating: 5, behaviorRating: 5, comment: "Excellent lesson!" })).rejects.toThrow(/after the session is completed/);

    await expect(scheduleSession(trainer.user, b.id, { date: futureDate(5), startMinute: 1200 })).rejects.toThrow(/Not working/);
    await scheduleSession(trainer.user, b.id, { date: futureDate(5), startMinute: 600 });
    await completeSession(trainer.user, b.id, { progressScore: 80 }, await after());
    const row = await read(b.id);
    expect([row.status, row.sessionsDone]).toEqual(["COMPLETED", 2]);
    expect((await prisma.trainerProfile.findUniqueOrThrow({ where: { id: trainer.profile.id } })).completedSessions).toBe(2);

    await expect(createReview(await makeUser(), { bookingId: b.id, rating: 1, behaviorRating: 1, comment: "Not my booking" })).rejects.toThrow(/not found/i);
    await createReview(s, { bookingId: b.id, rating: 4, behaviorRating: 5, comment: "Very helpful instructor" });
    await expect(createReview(s, { bookingId: b.id, rating: 5, behaviorRating: 5, comment: "Second review" })).rejects.toThrow(/already reviewed/);
  });
  it("keeps a next session from overlapping the trainer's other bookings", async () => {
    const a = await confirmed(await makeUser(), futureDate(3), 540);
    await confirmed(await makeUser(), futureDate(4), 600);
    await expect(scheduleSession(trainer.user, a.id, { date: futureDate(4), startMinute: 630 })).rejects.toThrow(/Already booked/);
    const s = await getTrainerSlots(trainer.profile.id, futureDate(4));
    expect(s.find((x) => x.startMinute === 600)?.available).toBe(false);
  });
});
