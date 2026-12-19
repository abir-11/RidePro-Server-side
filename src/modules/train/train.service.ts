import type { BookingStatus, Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma, type Tx } from "~/config/database";
import type { SessionUser } from "~/modules/auth/auth.model";
import { ACTIVE_STATUSES, checkTrainersFor, getCourseSlots } from "~/modules/availability/availability.service";
import { ensureConversation } from "~/modules/chat/chat.service";
import { kickEmails, queueBookingMail } from "~/modules/email/email.service";
import { kickMessages, queueBookingMessage } from "~/modules/messaging/messaging.service";
import { notify, notifyAdmins } from "~/modules/notification/notification.service";
import { getSettings } from "~/modules/settings/settings.service";
import { getTrainerProfileByUser } from "~/modules/trainer/trainer.service";
import { audit } from "~/shared/audit";
import { badRequest, conflict, forbidden, notFound } from "~/shared/errors";
import { dhakaToUtc, formatDhaka } from "~/shared/time";
import { bookingCode } from "~/shared/tokens";
import { toNumber } from "~/shared/utils";
import { bookingInclude, type LoadedBooking as Loaded, presentBooking } from "./train.model";
import type { adminBookingQuery, bookingActionSchema, bookingListQuery } from "./train.validation";

/**
 * Booking workflow. Every move goes through this table and a guarded update:
 *   student requests (PENDING) → admin assigns a trainer (TRAINER_ASSIGNED) → admin confirms (CONFIRMED)
 *   → the trainer logs each session → COMPLETED after the last one.
 * Students may ask for a trainer, but only an admin assigns one. Trainers never assign themselves.
 */
const NEXT: Record<BookingStatus, BookingStatus[]> = {
  PENDING: ["TRAINER_ASSIGNED", "REJECTED", "CANCELLED"],
  TRAINER_ASSIGNED: ["PENDING", "CONFIRMED", "REJECTED", "CANCELLED"],
  CONFIRMED: ["COMPLETED", "CANCELLED"],
  REJECTED: [],
  COMPLETED: [],
  CANCELLED: [],
};

const label = (s: BookingStatus) => s.toLowerCase().replace("_", " ");

const STUDENT_LINK = "/dashboard/user/bookings";

const TRAINER_LINK = "/dashboard/trainer/bookings";

function overlapConflict(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("booking_student_no_overlap")) return conflict("There is already a session for this student at that time.");
  if (msg.includes("booking_bike_no_overlap")) return conflict("This bike is already booked at that time. Please choose another time or bike.");
  if (msg.includes("booking_no_overlap") || msg.includes("23P01")) return conflict("This trainer was just booked for that time. Please choose another trainer.");
  return err;
}

const lock = (tx: Tx, key: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;

// ───────────────────────── Student: request ─────────────────────────

export async function createBooking(
  student: SessionUser,
  input: { courseId: string; areaId: string; bikeId?: string; trainerId?: string; date: string; startMinute: number; contactPhone?: string; messagingConsent?: boolean; note?: string },
) {
  if (student.role !== "USER") throw forbidden("Only student accounts can book sessions.");
  const me = await prisma.user.findUniqueOrThrow({ where: { id: student.id }, select: { emailVerified: true, phone: true } });
  if (process.env.REQUIRE_EMAIL_VERIFICATION !== "false" && !me.emailVerified) throw forbidden("Please verify your email address before booking.");
  const contactPhone = input.contactPhone || me.phone;
  if (!contactPhone) throw badRequest("Please add a phone number we can reach you on.");

  const [course, area, settings, bike] = await Promise.all([
    prisma.course.findFirst({ where: { id: input.courseId, status: "ACTIVE", deletedAt: null }, select: { id: true, title: true, price: true, totalSessions: true, categoryId: true } }),
    prisma.area.findFirst({ where: { id: input.areaId, isActive: true }, select: { id: true, name: true } }),
    getSettings(),
    input.bikeId ? prisma.bike.findFirst({ where: { id: input.bikeId, deletedAt: null, status: "AVAILABLE" }, select: { id: true, categoryId: true } }) : null,
  ]);
  if (!course) throw badRequest("This course is not available right now.");
  if (!area) throw badRequest("This training location is not available right now.");
  if (input.bikeId && !bike) throw badRequest("This bike is not available right now. Please choose another one.");
  if (bike && bike.categoryId !== course.categoryId) throw badRequest("This bike is not used for the selected course.");

  try {
    const booking = await prisma.$transaction(
      async (tx) => {
        // Requests for one area are handled one at a time, so the last free place cannot go twice.
        await lock(tx, `area:${area.id}`);
        await lock(tx, `student:${student.id}`);
        if (input.trainerId) await lock(tx, `requested:${input.trainerId}`);
        const slot = (await getCourseSlots(course.id, area.id, input.date, tx, new Date(), { trainerId: input.trainerId, bikeId: bike?.id })).find((s) => s.startMinute === input.startMinute);
        if (!slot) throw conflict(input.trainerId ? "This trainer does not offer that time for this course and location." : "That time is not offered for this course and location.");
        const startAt = dhakaToUtc(input.date, slot.startMinute);
        const endAt = dhakaToUtc(input.date, slot.endMinute);
        const own = await tx.booking.findFirst({ where: { userId: student.id, status: { in: ACTIVE_STATUSES }, startAt: { lt: endAt }, endAt: { gt: startAt } }, select: { id: true } });
        if (own) throw conflict("You already have a session booked at this time.");
        if (!slot.available) throw conflict(slot.reason === "booked" ? "Sorry, that time was just taken. Please choose another time." : "That time is no longer available.");

        // The price always comes from the course record, never from the request.
        const amount = toNumber(course.price);
        const fee = Math.round(amount * settings.platformFeePercent) / 100;
        const b = await tx.booking.create({
          data: {
            code: bookingCode(),
            userId: student.id,
            courseId: course.id,
            areaId: area.id,
            bikeId: bike?.id ?? null,
            preferredTrainerId: input.trainerId ?? null,
            startAt,
            endAt,
            price: amount,
            sessionsTotal: course.totalSessions,
            contactPhone,
            messagingConsent: !!input.messagingConsent,
            studentNote: input.note || null,
            history: { create: { toStatus: "PENDING", changedById: student.id } },
            payment: { create: { amount, platformFee: fee, trainerAmount: amount - fee, method: "BKASH" } },
          },
          include: bookingInclude,
        });
        const when = formatDhaka(startAt);
        await notify({ userId: student.id, type: "BOOKING_SUBMITTED", title: "Booking request received", body: `We received your request for ${course.title} on ${when}. We will assign your trainer soon. Ref ${b.code}.`, link: STUDENT_LINK }, tx);
        await notifyAdmins({ type: "BOOKING_REQUEST", title: "New booking request", body: `${student.name} requested ${course.title} in ${area.name} on ${when}.${b.preferredTrainer ? ` Asked for ${b.preferredTrainer.user.name}.` : ""} Ref ${b.code}.`, link: `/dashboard/admin/bookings/${b.id}` }, tx);
        await queueBookingMessage("booking_submitted", b, tx);
        await queueBookingMessage("admin_new_booking", b, tx);
        await queueBookingMail("requested", b, tx);
        return b;
      },
      { timeout: 20_000, maxWait: 15_000 },
    );
    kickMessages();
    await kickEmails();
    return presentBooking(booking, "USER");
  } catch (err) {
    throw overlapConflict(err);
  }
}

// ───────────────────────── Shared helpers ─────────────────────────

async function loadForAction(id: string, db: Tx = prisma): Promise<Loaded> {
  const b = await db.booking.findUnique({ where: { id }, include: bookingInclude });
  if (!b) throw notFound("Booking not found.");
  return b;
}

function assertCanView(actor: SessionUser, b: Loaded) {
  if (actor.role === "ADMIN") return;
  if (actor.role === "USER" && b.userId === actor.id) return;
  if (actor.role === "TRAINER" && b.trainer?.userId === actor.id) return;
  throw notFound("Booking not found."); // do not reveal existence (IDOR)
}

function requireAdmin(actor: SessionUser) {
  if (actor.role !== "ADMIN") throw forbidden();
}

export async function getBookingForActor(actor: SessionUser, id: string) {
  const b = await loadForAction(id);
  assertCanView(actor, b);
  const history = await prisma.bookingStatusHistory.findMany({ where: { bookingId: id }, orderBy: { createdAt: "asc" }, select: { id: true, fromStatus: true, toStatus: true, reason: true, createdAt: true } });
  return { ...presentBooking(b, actor.role), history };
}

async function transition(tx: Tx, b: Loaded, to: BookingStatus, actorId: string, data: Prisma.BookingUncheckedUpdateManyInput, reason?: string) {
  if (!NEXT[b.status].includes(to)) throw conflict(`A ${label(b.status)} booking cannot become ${label(to)}.`);
  // The update only applies if nobody changed the booking since it was read.
  const r = await tx.booking.updateMany({ where: { id: b.id, status: b.status, trainerId: b.trainerId }, data: { ...data, status: to } });
  if (r.count === 0) throw conflict("This booking was changed by someone else. Please refresh.");
  await tx.bookingStatusHistory.create({ data: { bookingId: b.id, fromStatus: b.status, toStatus: to, changedById: actorId, reason } });
}

// ───────────────────────── Admin: review and assign ─────────────────────────

/** Everything the assign screen needs: the request, every verified trainer with availability, and the history. */
export async function getAssignmentView(id: string) {
  const b = await loadForAction(id);
  const canAssign = ACTIVE_STATUSES.includes(b.status) && b.startAt > new Date();
  const [trainers, assignments, history, messages, submissions, bikes] = await Promise.all([
    canAssign ? checkTrainersFor(b) : Promise.resolve([]),
    prisma.bookingAssignment.findMany({ where: { bookingId: id }, orderBy: { createdAt: "desc" }, include: { trainer: { select: { user: { select: { name: true } } } }, assignedBy: { select: { name: true } } } }),
    prisma.bookingStatusHistory.findMany({ where: { bookingId: id }, orderBy: { createdAt: "desc" }, include: { changedBy: { select: { name: true, role: true } } } }),
    prisma.messageDelivery.findMany({ where: { bookingId: id }, orderBy: { createdAt: "desc" } }),
    prisma.paymentSubmission.findMany({ where: { payment: { bookingId: id } }, orderBy: { createdAt: "desc" }, include: { reviewedBy: { select: { name: true } } } }),
    ACTIVE_STATUSES.includes(b.status) ? bikesFor(b) : Promise.resolve([]),
  ]);
  return { booking: presentBooking(b, "ADMIN"), canAssign, bikes, trainers: trainers.map((t) => ({ ...t, requested: t.id === b.preferredTrainerId })).sort((x, y) => Number(y.requested && y.available) - Number(x.requested && x.available)), assignments, history, messages, submissions: submissions.map((s) => ({ ...s, amount: toNumber(s.amount) })) };
}

/** Bikes of the course's category, with whether each one is free at the booking's time. */
async function bikesFor(b: Loaded) {
  const rows = await prisma.bike.findMany({
    where: { deletedAt: null, status: { not: "ARCHIVED" }, category: { courses: { some: { id: b.courseId } } } },
    orderBy: { name: "asc" },
    select: { id: true, name: true, status: true, bookings: { where: { id: { not: b.id }, status: { in: ACTIVE_STATUSES }, startAt: { lt: b.endAt }, endAt: { gt: b.startAt } }, select: { code: true }, take: 1 } },
  });
  return rows.map((x) => ({ id: x.id, name: x.name, problem: x.status !== "AVAILABLE" ? "In maintenance" : x.bookings[0] ? `Booked (${x.bookings[0].code})` : null }));
}

/** Gives a booking another bike, or none. The exclusion constraint stops double bookings. */
export async function changeBike(admin: SessionUser, id: string, bikeId: string | null) {
  requireAdmin(admin);
  try {
    await prisma.$transaction(async (tx) => {
      const b = await loadForAction(id, tx);
      if (!ACTIVE_STATUSES.includes(b.status)) throw conflict(`The bike of a ${label(b.status)} booking cannot change.`);
      if (b.bikeId === bikeId) throw conflict("This bike is already selected.");
      const bike = bikeId ? await tx.bike.findFirst({ where: { id: bikeId, deletedAt: null, status: "AVAILABLE", category: { courses: { some: { id: b.courseId } } } }, select: { name: true } }) : null;
      if (bikeId && !bike) throw conflict("This bike is not available for the course.");
      const r = await tx.booking.updateMany({ where: { id, status: b.status, bikeId: b.bikeId }, data: { bikeId } });
      if (!r.count) throw conflict("This booking was changed by someone else. Please refresh.");
      const people = [{ userId: b.userId, link: STUDENT_LINK }, ...(b.trainer ? [{ userId: b.trainer.userId, link: TRAINER_LINK }] : [])];
      await notify(people.map((p) => ({ ...p, type: "SCHEDULE_CHANGE" as const, title: "Training bike changed", body: `${b.code} now uses ${bike?.name ?? "no RidePro bike"}.` })), tx);
      await queueBookingMail("bike_changed", await loadForAction(id, tx), tx, { stamp: String(Date.now()) });
      await audit({ actorId: admin.id, action: "BOOKING_BIKE_CHANGED", targetType: "Booking", targetId: id, metadata: { code: b.code, from: b.bike?.name ?? null, to: bike?.name ?? null } }, tx);
    });
  } catch (err) {
    throw overlapConflict(err);
  }
  await kickEmails();
}

/** Assigns or changes the trainer. `confirm` also confirms the booking in the same transaction. */
export async function assignTrainer(admin: SessionUser, id: string, input: { trainerId: string; note?: string; confirm?: boolean }) {
  requireAdmin(admin);
  try {
    await prisma.$transaction(
      async (tx) => {
        await lock(tx, `booking:${input.trainerId}`);
        const b = await loadForAction(id, tx);
        if (!ACTIVE_STATUSES.includes(b.status)) throw conflict(`A ${label(b.status)} booking cannot be assigned.`);
        if (b.startAt <= new Date()) throw conflict("The start time has passed. Reschedule or cancel this booking first.");
        if (b.trainerId === input.trainerId) throw conflict("This trainer is already assigned.");
        const payout = await tx.payment.findUnique({ where: { bookingId: id }, select: { payoutStatus: true } });
        if (payout?.payoutStatus === "PAID") throw conflict("The current trainer has already been paid for this booking.");

        // Re-checked inside the lock; the exclusion constraint is the final guard.
        const [t] = await checkTrainersFor(b, tx, input.trainerId);
        if (!t) throw conflict("Only approved and active trainers can be assigned.");
        if (t.problem) throw conflict(`${t.name} cannot take this booking. ${t.problem}.`);

        const now = new Date();
        const previous = b.trainer;
        if (b.status === "PENDING") await transition(tx, b, "TRAINER_ASSIGNED", admin.id, { trainerId: t.id, assignedAt: now }, `Trainer assigned: ${t.name}`);
        else {
          const r = await tx.booking.updateMany({ where: { id, status: b.status, trainerId: b.trainerId }, data: { trainerId: t.id, assignedAt: now } });
          if (!r.count) throw conflict("This booking was changed by someone else. Please refresh.");
        }
        await tx.bookingAssignment.create({ data: { bookingId: id, trainerId: t.id, action: previous ? "CHANGED" : "ASSIGNED", assignedById: admin.id, note: input.note || null } });
        await audit({ actorId: admin.id, action: previous ? "BOOKING_TRAINER_CHANGED" : "BOOKING_TRAINER_ASSIGNED", targetType: "Booking", targetId: id, metadata: { code: b.code, from: previous?.user.name ?? null, to: t.name } }, tx);

        const when = formatDhaka(b.startAt);
        if (previous) await notify({ userId: previous.userId, type: "SCHEDULE_CHANGE", title: "Booking reassigned", body: `${b.code} (${b.course.title}, ${when}) was given to another trainer.`, link: TRAINER_LINK }, tx);
        if (previous) await queueBookingMail("unassigned", b, tx, { stamp: String(now.getTime()), only: "trainer" });
        const updated = await loadForAction(id, tx);
        await ensureConversation(tx, updated, t.id);
        if (input.confirm && updated.status === "TRAINER_ASSIGNED") {
          await confirmInTx(tx, admin, updated);
          return;
        }
        const confirmed = updated.status === "CONFIRMED";
        await notify(
          [
            { userId: t.userId, type: "TRAINER_ASSIGNED", title: "New booking assigned to you", body: `${b.course.title} with ${b.user.name} on ${when} in ${b.area.name}.${confirmed ? "" : " We will let you know when it is confirmed."}`, link: TRAINER_LINK },
            { userId: b.userId, type: "TRAINER_ASSIGNED", title: previous ? "Your trainer has changed" : "Trainer assigned", body: `${t.name} is your trainer for ${b.course.title} on ${when}.${confirmed ? "" : " We will confirm your booking shortly."}`, link: STUDENT_LINK },
          ],
          tx,
        );
        await queueBookingMessage("trainer_assigned", updated, tx);
        await queueBookingMail("assigned", updated, tx, { stamp: String(now.getTime()) });
      },
      { timeout: 20_000, maxWait: 15_000 },
    );
  } catch (err) {
    throw overlapConflict(err);
  }
  kickMessages();
  await kickEmails();
}

/** Takes the trainer off a booking that is not confirmed yet, so it waits for a new assignment. */
export async function unassignTrainer(admin: SessionUser, id: string, note?: string) {
  requireAdmin(admin);
  await prisma.$transaction(
    async (tx) => {
      const b = await loadForAction(id, tx);
      if (b.status !== "TRAINER_ASSIGNED" || !b.trainer) throw conflict("Only bookings waiting for confirmation can be unassigned. Change the trainer instead.");
      await transition(tx, b, "PENDING", admin.id, { trainerId: null, assignedAt: null }, note || "Trainer removed");
      await tx.bookingAssignment.create({ data: { bookingId: id, trainerId: b.trainer.id, action: "UNASSIGNED", assignedById: admin.id, note: note || null } });
      await audit({ actorId: admin.id, action: "BOOKING_TRAINER_UNASSIGNED", targetType: "Booking", targetId: id, metadata: { code: b.code, trainer: b.trainer.user.name } }, tx);
      const when = formatDhaka(b.startAt);
      await notify(
        [
          { userId: b.trainer.userId, type: "SCHEDULE_CHANGE", title: "Booking removed", body: `${b.code} (${b.course.title}, ${when}) is no longer assigned to you.`, link: TRAINER_LINK },
          { userId: b.userId, type: "SCHEDULE_CHANGE", title: "We are finding you another trainer", body: `The trainer for ${b.course.title} on ${when} is no longer available. We will assign a new one.`, link: STUDENT_LINK },
        ],
        tx,
      );
      await queueBookingMail("unassigned", b, tx, { stamp: String(Date.now()) });
    },
    { timeout: 20_000, maxWait: 15_000 },
  );
  await kickEmails();
}

async function confirmInTx(tx: Tx, admin: SessionUser, b: Loaded) {
  if (b.status !== "TRAINER_ASSIGNED" || !b.trainer) throw conflict(b.status === "PENDING" ? "Assign a trainer before confirming this booking." : `A ${label(b.status)} booking cannot be confirmed.`);
  if (b.startAt <= new Date()) throw conflict("This session's start time has passed.");
  // The trainer may have been suspended or blocked the time since being assigned.
  const [t] = await checkTrainersFor(b, tx, b.trainer.id);
  if (!t || t.problem) throw conflict(`${b.trainer.user.name} can no longer take this booking. ${t?.problem ?? "The trainer is not active"}. Choose another trainer.`);
  if (b.bike && b.bike.status !== "AVAILABLE") throw conflict(`${b.bike.name} is out of service. Choose another bike for this booking first.`);
  await transition(tx, b, "CONFIRMED", admin.id, { confirmedAt: new Date() });
  await ensureConversation(tx, b, b.trainer.id);
  await audit({ actorId: admin.id, action: "BOOKING_CONFIRMED", targetType: "Booking", targetId: b.id, metadata: { code: b.code, trainer: b.trainer.user.name } }, tx);
  const when = formatDhaka(b.startAt);
  await notify(
    [
      { userId: b.trainer.userId, type: "BOOKING_CONFIRMED", title: "Booking confirmed", body: `You are confirmed for ${b.course.title} with ${b.user.name} on ${when} in ${b.area.name}.`, link: TRAINER_LINK },
      { userId: b.userId, type: "BOOKING_CONFIRMED", title: "Booking confirmed", body: `${b.course.title} with ${b.trainer.user.name} on ${when} is confirmed.`, link: STUDENT_LINK },
    ],
    tx,
  );
  await queueBookingMessage("booking_confirmed", b, tx);
  await queueBookingMail("confirmed", b, tx);
}

export async function confirmBooking(admin: SessionUser, id: string) {
  requireAdmin(admin);
  await prisma.$transaction(
    async (tx) => {
      const head = await tx.booking.findUnique({ where: { id }, select: { trainerId: true } });
      if (head?.trainerId) await lock(tx, `booking:${head.trainerId}`);
      await confirmInTx(tx, admin, await loadForAction(id, tx));
    },
    { timeout: 20_000, maxWait: 15_000 },
  );
  kickMessages();
  await kickEmails();
}

/** Drops the unpaid payment of a booking that will not happen. Anything the student already sent stays on record. */
async function closePayment(tx: Tx, b: Loaded) {
  const p = await tx.payment.findUnique({ where: { bookingId: b.id }, include: { _count: { select: { submissions: true, transactions: true } } } });
  if (!p) return;
  if (p.status === "UNPAID" && !p._count.submissions && !p._count.transactions) await tx.payment.delete({ where: { id: p.id } });
  else if (p.status === "VERIFIED" || p.status === "PAYMENT_SUBMITTED") {
    const verified = p.status === "VERIFIED";
    await notifyAdmins({ type: "PAYMENT_UPDATE", title: verified ? "Refund needed" : "Check payment on a closed booking", body: `${b.code} was closed, but ${verified ? "its payment was already verified" : "the student had already sent a transaction ID"}.`, link: `/dashboard/admin/payments?q=${b.code}` }, tx);
  }
}

export async function rejectBooking(admin: SessionUser, id: string, reason: string) {
  requireAdmin(admin);
  await prisma.$transaction(
    async (tx) => {
      const b = await loadForAction(id, tx);
      await transition(tx, b, "REJECTED", admin.id, { rejectionReason: reason }, reason);
      await closePayment(tx, b);
      const when = formatDhaka(b.startAt);
      await notify({ userId: b.userId, type: "BOOKING_REJECTED", title: "Booking request declined", body: `We could not accept your ${b.course.title} request for ${when}. Reason: ${reason}`, link: "/dashboard/user/history" }, tx);
      if (b.trainer) await notify({ userId: b.trainer.userId, type: "BOOKING_REJECTED", title: "Booking declined", body: `${b.code} (${b.course.title}, ${when}) will not go ahead.`, link: TRAINER_LINK }, tx);
      await queueBookingMessage("booking_rejected", b, tx, reason);
      await queueBookingMail("rejected", b, tx, { reason });
      await audit({ actorId: admin.id, action: "BOOKING_REJECTED", targetType: "Booking", targetId: id, metadata: { code: b.code, reason } }, tx);
    },
    { timeout: 20_000, maxWait: 15_000 },
  );
  kickMessages();
  await kickEmails();
}

// ───────────────────────── Cancel ─────────────────────────

/** Students (within the window) and admins can cancel. Trainers ask an admin to reassign. */
export async function cancelBooking(actor: SessionUser, id: string, reason: string, now = new Date()) {
  const settings = await getSettings();
  await prisma.$transaction(
    async (tx) => {
      const b = await loadForAction(id, tx);
      assertCanView(actor, b);
      if (actor.role === "TRAINER") throw forbidden("Please contact RidePro so an admin can reassign this booking.");
      if (actor.role === "USER" && ACTIVE_STATUSES.includes(b.status)) {
        if (b.sessionsDone > 0) throw conflict("This course has already started. Please contact support to stop it.");
        if (b.startAt <= now) throw conflict("This session has already started.");
        const hoursLeft = (b.startAt.getTime() - now.getTime()) / 3600_000;
        if (b.status === "CONFIRMED" && hoursLeft < settings.cancellationWindowHours)
          throw conflict(`Confirmed sessions can be cancelled up to ${settings.cancellationWindowHours} hours before they start. Please contact support.`);
      }
      await transition(tx, b, "CANCELLED", actor.id, { cancelReason: reason, cancelledById: actor.id, cancelledAt: now }, reason);
      await closePayment(tx, b);
      const when = formatDhaka(b.startAt);
      if (actor.id !== b.userId) await notify({ userId: b.userId, type: "BOOKING_CANCELLED", title: "Booking cancelled", body: `Your ${b.course.title} booking for ${when} was cancelled. Reason: ${reason}`, link: "/dashboard/user/history" }, tx);
      else await notifyAdmins({ type: "BOOKING_CANCELLED", title: "Booking cancelled by student", body: `${b.user.name} cancelled ${b.code} (${b.course.title}, ${when}).`, link: `/dashboard/admin/bookings/${b.id}` }, tx);
      if (b.trainer) await notify({ userId: b.trainer.userId, type: "BOOKING_CANCELLED", title: "Booking cancelled", body: `${b.user.name}'s ${b.course.title} session on ${when} was cancelled.`, link: TRAINER_LINK }, tx);
      await queueBookingMessage("booking_cancelled", b, tx, reason);
      await queueBookingMail("cancelled", b, tx, { reason });
      if (actor.role === "ADMIN") await audit({ actorId: actor.id, action: "BOOKING_INTERVENTION", targetType: "Booking", targetId: b.id, metadata: { action: "cancel", reason } }, tx);
    },
    { timeout: 20_000, maxWait: 15_000 },
  );
  kickMessages();
  await kickEmails();
}

// ───────────────────────── Sessions of a confirmed course ─────────────────────────

/** Logs the current session. The booking completes with its last session. */
export async function completeSession(actor: SessionUser, id: string, input: { feedback?: string; progressScore?: number }, now = new Date()) {
  const done = await prisma.$transaction(
    async (tx) => {
      const b = await loadForAction(id, tx);
      assertCanView(actor, b);
      if (actor.role === "USER") throw forbidden();
      if (b.status !== "CONFIRMED" || !b.trainer) throw conflict("Only confirmed bookings can be marked completed.");
      if (b.startAt > now) throw conflict("You can mark a session completed once it has started.");
      if (b.sessions.some((s) => s.startAt.getTime() === b.startAt.getTime())) throw conflict("This session is already logged. Set the date of the next session first.");
      const number = b.sessionsDone + 1;
      const last = number >= b.sessionsTotal;
      const data = { sessionsDone: number, trainerFeedback: input.feedback || b.trainerFeedback, progressScore: input.progressScore ?? b.progressScore };
      if (last) await transition(tx, b, "COMPLETED", actor.id, { ...data, completedAt: now });
      else {
        const r = await tx.booking.updateMany({ where: { id: b.id, status: "CONFIRMED", sessionsDone: b.sessionsDone }, data });
        if (!r.count) throw conflict("This booking was changed by someone else. Please refresh.");
      }
      await tx.sessionLog.create({ data: { bookingId: b.id, number, startAt: b.startAt, endAt: b.endAt, feedback: input.feedback || null, progressScore: input.progressScore ?? null, loggedById: actor.id } });
      await tx.trainerProfile.update({ where: { id: b.trainer.id }, data: { completedSessions: { increment: 1 } } });
      await notify(
        last
          ? { userId: b.userId, type: "BOOKING_COMPLETED", title: "Course completed", body: `You finished ${b.course.title} with ${b.trainer.user.name}. Share a review to help other learners.`, link: "/dashboard/user/reviews" }
          : { userId: b.userId, type: "BOOKING_COMPLETED", title: `Session ${number} of ${b.sessionsTotal} completed`, body: `${b.trainer.user.name} logged your ${b.course.title} session.`, link: "/dashboard/user/progress" },
        tx,
      );
      if (actor.role === "ADMIN") await audit({ actorId: actor.id, action: "BOOKING_INTERVENTION", targetType: "Booking", targetId: b.id, metadata: { action: "complete", session: number } }, tx);
      if (last) await queueBookingMail("completed", b, tx);
      return { number, last };
    },
    { timeout: 20_000, maxWait: 15_000 },
  );
  await kickEmails();
  return done;
}

/** Moves the booking to its next session, or reschedules the current one. Trainer availability is checked again. */
export async function scheduleSession(actor: SessionUser, id: string, input: { date: string; startMinute: number }) {
  if (actor.role === "USER") throw forbidden();
  try {
    await prisma.$transaction(
      async (tx) => {
        const head = await loadForAction(id, tx);
        assertCanView(actor, head);
        if (!ACTIVE_STATUSES.includes(head.status)) throw conflict(`A ${label(head.status)} booking cannot be rescheduled.`);
        if (head.trainer) await lock(tx, `booking:${head.trainer.id}`);
        const startAt = dhakaToUtc(input.date, input.startMinute);
        const endAt = new Date(startAt.getTime() + head.course.sessionMinutes * 60_000);
        if (startAt <= new Date()) throw badRequest("Choose a time in the future.");
        if (head.trainer) {
          const [t] = await checkTrainersFor({ id, courseId: head.courseId, areaId: head.areaId, startAt, endAt }, tx, head.trainer.id);
          if (!t) throw conflict("This trainer is no longer active. Assign another trainer first.");
          // Pausing new bookings does not stop a trainer from finishing a course.
          if (t.problem && !t.paused) throw conflict(`The trainer cannot take that time. ${t.problem}.`);
        }
        const r = await tx.booking.updateMany({ where: { id, status: head.status, startAt: head.startAt }, data: { startAt, endAt, reminderSentAt: null } });
        if (!r.count) throw conflict("This booking was changed by someone else. Please refresh.");
        const when = formatDhaka(startAt);
        await notify({ userId: head.userId, type: "SCHEDULE_CHANGE", title: "Session scheduled", body: `Your next ${head.course.title} session is on ${when}.`, link: STUDENT_LINK }, tx);
        if (head.trainer && head.trainer.userId !== actor.id) await notify({ userId: head.trainer.userId, type: "SCHEDULE_CHANGE", title: "Session rescheduled", body: `${head.code} with ${head.user.name} is now on ${when}.`, link: TRAINER_LINK }, tx);
        if (actor.role === "ADMIN") await audit({ actorId: actor.id, action: "BOOKING_INTERVENTION", targetType: "Booking", targetId: id, metadata: { action: "reschedule", from: head.startAt.toISOString(), to: startAt.toISOString() } }, tx);
        await queueBookingMail("rescheduled", await loadForAction(id, tx), tx, { stamp: String(Date.now()) });
      },
      { timeout: 20_000, maxWait: 15_000 },
    );
  } catch (err) {
    throw overlapConflict(err);
  }
  await kickEmails();
}

// ───────────────────────── Lists and reminders ─────────────────────────

export async function listBookings(where: Prisma.BookingWhereInput, role: SessionUser["role"], page: number, pageSize: number, orderBy: Prisma.BookingOrderByWithRelationInput = { startAt: "desc" }) {
  const [items, total] = await Promise.all([
    prisma.booking.findMany({ where, include: bookingInclude, orderBy, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.booking.count({ where }),
  ]);
  return { items: items.map((b) => presentBooking(b, role)), total, page, pageSize };
}

/** Sends reminders for confirmed sessions starting within the next 24 hours (idempotent). */
export async function sendDueReminders(now = new Date()) {
  const due = await prisma.booking.findMany({
    where: { status: "CONFIRMED", reminderSentAt: null, startAt: { gt: now, lte: new Date(now.getTime() + 24 * 3600_000) } },
    include: bookingInclude,
    take: 500,
  });
  for (const b of due) {
    await prisma.$transaction(async (tx) => {
      const r = await tx.booking.updateMany({ where: { id: b.id, reminderSentAt: null, status: "CONFIRMED" }, data: { reminderSentAt: now } });
      if (r.count === 0 || !b.trainer) return;
      const when = formatDhaka(b.startAt);
      await notify(
        [
          { userId: b.userId, type: "SESSION_REMINDER", title: "Upcoming session", body: `Reminder: ${b.course.title} with ${b.trainer.user.name} on ${when} in ${b.area.name}.`, link: STUDENT_LINK },
          { userId: b.trainer.userId, type: "SESSION_REMINDER", title: "Upcoming session", body: `Reminder: ${b.user.name}, ${b.course.title} on ${when} in ${b.area.name}.`, link: "/dashboard/trainer/schedule" },
        ],
        tx,
      );
      await queueBookingMessage("session_reminder", b, tx);
    });
  }
  if (due.length) kickMessages();
  return due.length;
}

/** Filters for the admin booking list (shared by the API and the admin page). */
export function adminBookingWhere(f: z.output<typeof adminBookingQuery>): Prisma.BookingWhereInput {
  const where: Prisma.BookingWhereInput = {};
  if (f.q) where.OR = [{ code: { contains: f.q, mode: "insensitive" } }, { user: { name: { contains: f.q, mode: "insensitive" } } }, { user: { phone: { contains: f.q } } }, { trainer: { user: { name: { contains: f.q, mode: "insensitive" } } } }];
  if (f.status) where.status = f.status;
  if (f.trainerId) where.trainerId = f.trainerId;
  if (f.userId) where.userId = f.userId;
  if (f.areaId) where.areaId = f.areaId;
  if (f.courseId) where.courseId = f.courseId;
  if (f.from || f.to) where.startAt = { ...(f.from ? { gte: dhakaToUtc(f.from, 0) } : {}), ...(f.to ? { lt: dhakaToUtc(f.to, 1440) } : {}) };
  return where;
}

/** The caller's own bookings, as a student or as the trainer. */
export async function listMyBookings(me: SessionUser, q: z.output<typeof bookingListQuery>) {
  const now = new Date();
  const where: Prisma.BookingWhereInput = me.role === "TRAINER" ? { trainerId: (await getTrainerProfileByUser(me.id)).id } : { userId: me.id };
  if (q.scope === "upcoming") Object.assign(where, { status: { in: ACTIVE_STATUSES }, startAt: { gte: now } });
  if (q.scope === "history") Object.assign(where, { OR: [{ status: { in: ["COMPLETED", "CANCELLED", "REJECTED"] } }, { startAt: { lt: now } }] });
  if (q.status) where.status = q.status;
  return listBookings(where, me.role, q.page, q.pageSize, q.scope === "upcoming" ? { startAt: "asc" } : { startAt: "desc" });
}

/** Runs one action on a booking. Every action checks role, ownership and status again. Assigning and approving are admin-only. */
export async function runBookingAction(me: SessionUser, id: string, a: z.output<typeof bookingActionSchema>) {
  switch (a.action) {
    case "assign":
      return assignTrainer(me, id, a);
    case "unassign":
      return unassignTrainer(me, id, a.note);
    case "confirm": // the approval: this sends the student the Train Pass
      return confirmBooking(me, id);
    case "change-bike":
      return changeBike(me, id, a.bikeId);
    case "reject":
      return rejectBooking(me, id, a.reason);
    case "cancel":
      return cancelBooking(me, id, a.reason);
    case "complete":
      return completeSession(me, id, { feedback: a.feedback, progressScore: a.progressScore });
    case "schedule":
      return scheduleSession(me, id, { date: a.date, startMinute: a.startMinute });
  }
}
