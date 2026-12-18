import { prisma, type Tx } from "~/lib/prisma";
import { brandedHtml, brandedText, isTemporaryEmailError, sendEmail, type MailContent } from "~/lib/email";
import { seal, unseal } from "~/lib/jobs";
import { env } from "~/lib/env";
import { formatDhaka } from "~/lib/time";
import { conflict, notFound } from "~/lib/errors";
import { getContent } from "./content";
import type { LoadedBooking } from "./booking-view";

/**
 * Event emails. Each one is first saved in EmailDelivery, in the same transaction as the change it
 * reports, and sent afterwards. `key` names the event, so repeating a request never emails twice.
 * A provider problem never breaks the action itself: the row stays and is tried again.
 */
type EventMail = { key: string; event: string; to: string; subject: string; content: MailContent; secret?: boolean };

const MAX_ATTEMPTS = 5;
const LEASE_MS = 5 * 60_000;

export async function queueEventMail(list: EventMail | EventMail[], db: Tx = prisma) {
  const mails = Array.isArray(list) ? list : [list];
  if (!mails.length) return;
  await db.emailDelivery.createMany({
    skipDuplicates: true,
    // Activation links are sign-in material, so the content is encrypted while it waits.
    data: mails.map((m) => ({ key: m.key, event: m.event, toEmail: m.to, subject: m.subject, sealed: seal({ content: m.content, secret: !!m.secret }) })),
  });
}

/** Sends everything that is due. Several servers may run this together: every row is claimed first. */
export async function dispatchEmails(limit = 20) {
  const now = new Date();
  const due = await prisma.emailDelivery.findMany({ where: { status: { in: ["PENDING", "SENDING"] }, nextAttemptAt: { lte: now } }, orderBy: { createdAt: "asc" }, take: limit });
  if (!due.length) return 0;
  const { contact } = await getContent();
  const support = `Need help? ${[contact.email, contact.phone, `${env.appUrl}/contact`].filter(Boolean).join(" · ")}`;
  let sent = 0;
  const deliver = async (row: (typeof due)[number]) => {
    const claimed = await prisma.emailDelivery.updateMany({ where: { id: row.id, status: row.status, attempts: row.attempts }, data: { status: "SENDING", attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + LEASE_MS) } });
    if (!claimed.count || !row.sealed) return;
    const finish = (data: Parameters<typeof prisma.emailDelivery.update>[0]["data"]) => prisma.emailDelivery.update({ where: { id: row.id }, data });
    let mail: { content: MailContent; secret: boolean };
    try {
      mail = unseal(row.sealed);
    } catch {
      return void (await finish({ status: "FAILED", lastError: "Saved content could not be read (SESSION_SECRET changed)", nextAttemptAt: null, sealed: null }));
    }
    const content = { ...mail.content, support };
    const r = await sendEmail({ to: row.toEmail, subject: row.subject, text: brandedText(content), html: brandedHtml(content), secret: mail.secret }, row.id);
    if (r.status === "accepted") {
      sent++;
      await finish({ status: "SENT", providerId: r.id, sentAt: new Date(), sealed: null, lastError: null, nextAttemptAt: null });
    } else if (r.status === "skipped") await finish({ status: "SKIPPED", lastError: r.reason, nextAttemptAt: null });
    else {
      const retry = isTemporaryEmailError(r.code) && row.attempts + 1 < MAX_ATTEMPTS;
      await finish({ status: retry ? "PENDING" : "FAILED", lastError: r.code, nextAttemptAt: retry ? new Date(Date.now() + 30_000 * 4 ** row.attempts) : null });
    }
  };
  // Resend accepts two requests a second on its free plan.
  for (let i = 0; i < due.length; i += 2) await Promise.all(due.slice(i, i + 2).map(deliver));
  return sent;
}

/** Sends soon after a request. Serverless hosts stop work once the response is sent, so there it is awaited. */
export async function kickEmails() {
  if (process.env.NODE_ENV === "test") return;
  const run = () => dispatchEmails().catch((e) => console.error("[email] dispatch failed", (e as Error).message));
  if (env.serverless) await run();
  else setImmediate(run);
}

/** An administrator tries a failed or skipped email again. */
export async function retryEmail(id: string) {
  const row = await prisma.emailDelivery.findUnique({ where: { id } });
  if (!row) throw notFound("Email not found.");
  if (!row.sealed) throw conflict("This email can no longer be sent again.");
  const r = await prisma.emailDelivery.updateMany({ where: { id, status: { in: ["FAILED", "SKIPPED"] } }, data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date(), lastError: null } });
  if (!r.count) throw conflict("Only failed or unsent emails can be tried again.");
}

// ───────────────────────── Booking emails ─────────────────────────

type BookingEvent = "requested" | "assigned" | "unassigned" | "confirmed" | "rescheduled" | "cancelled" | "rejected" | "completed" | "bike_changed";

/**
 * Emails the student and the trainer about a booking. `stamp` separates events that can happen more
 * than once, such as rescheduling. People who turned booking emails off in their settings are skipped.
 */
export async function queueBookingMail(event: BookingEvent, b: LoadedBooking, db: Tx, opts: { stamp?: string; reason?: string; only?: "student" | "trainer" } = {}) {
  const trainerUser = b.trainer ? await db.user.findUnique({ where: { id: b.trainer.userId }, select: { name: true, email: true, phone: true } }) : null;
  const off = new Set((await db.userProfile.findMany({ where: { userId: { in: [b.userId, ...(b.trainer ? [b.trainer.userId] : [])] }, emailNotifications: false }, select: { userId: true } })).map((p) => p.userId));
  const when = formatDhaka(b.startAt);
  const confirmed = b.status === "CONFIRMED" || event === "confirmed";
  const facts = (forTrainer: boolean): [string, string][] => {
    const rows: [string, string | null | undefined][] = [
      ["Booking ID", b.code],
      ["Course", b.course.title],
      ["Bike", b.bike?.name],
      ["Student", b.user.name],
      ["Trainer", b.trainer?.user.name],
      ["Date and time", when],
      ["Location", `${b.area.name}, ${b.area.district.name}`],
      forTrainer ? ["Student phone", b.contactPhone] : ["Trainer phone", confirmed ? trainerUser?.phone : null],
      ["Status", STATUS_TEXT[event]],
      ["Reason", opts.reason],
    ];
    return rows.filter((r): r is [string, string] => !!r[1]);
  };
  const text = TEXT[event];
  const out: EventMail[] = [];
  const add = (role: "student" | "trainer", userId: string, to: string, name: string, t: [string, string] | undefined) => {
    if (!t || off.has(userId) || (opts.only && opts.only !== role)) return;
    out.push({
      key: `booking:${b.id}:${event}:${role}${opts.stamp ? `:${opts.stamp}` : ""}`,
      event: `booking.${event}`,
      to,
      subject: `${t[0]} (${b.code})`,
      content: { title: t[0], lines: [`Hi ${name},`, t[1]], facts: facts(role === "trainer"), cta: { label: "Open your dashboard", url: `${env.appUrl}/dashboard/${role === "trainer" ? "trainer/bookings" : "user/bookings"}` } },
    });
  };
  add("student", b.userId, b.user.email, b.user.name, text.student);
  if (b.trainer && trainerUser) add("trainer", b.trainer.userId, trainerUser.email, trainerUser.name, text.trainer);
  await queueEventMail(out, db);
}

const STATUS_TEXT: Record<BookingEvent, string> = { requested: "Pending", assigned: "Trainer assigned", unassigned: "Pending", confirmed: "Confirmed", rescheduled: "Rescheduled", cancelled: "Cancelled", rejected: "Declined", completed: "Completed", bike_changed: "Bike changed" };

const TEXT: Record<BookingEvent, { student?: [string, string]; trainer?: [string, string] }> = {
  requested: { student: ["We received your booking request", "Thanks for choosing RidePro. Our team is checking trainers for your time and will confirm your booking soon."] },
  assigned: {
    student: ["A trainer is assigned to your booking", "Good news, your trainer is set. You can now message them from your dashboard. We will confirm the booking shortly."],
    trainer: ["You have a new booking", "RidePro assigned this booking to you. Please check the date and time in your dashboard."],
  },
  unassigned: { student: ["We are finding you another trainer", "The trainer for this booking is no longer available. We will assign a new one and let you know."], trainer: ["A booking was removed from your schedule", "This booking is no longer assigned to you."] },
  confirmed: {
    student: ["Your booking is confirmed", "Everything is set. Please arrive a few minutes early and bring your NID and, if you have one, your licence."],
    trainer: ["Booking confirmed", "This booking is confirmed. Please be at the meeting point on time."],
  },
  rescheduled: { student: ["Your session has a new time", "The date and time of your session have been set. Please check the details below."], trainer: ["A session has a new time", "The date and time of this session have changed. Please check the details below."] },
  cancelled: { student: ["Your booking was cancelled", "This booking will not go ahead."], trainer: ["A booking was cancelled", "This booking will not go ahead. The time is free in your schedule again."] },
  rejected: { student: ["We could not accept your booking request", "We are sorry, this request was declined. You are welcome to choose another time."], trainer: ["A booking was declined", "This booking will not go ahead."] },
  completed: { student: ["You completed your course", "Congratulations on finishing your training. A short review helps the next learner choose."], trainer: ["A course is complete", "All sessions of this booking are logged. Thank you for your work."] },
  bike_changed: { student: ["Your training bike has changed", "We changed the bike for your booking. Please check the details below."], trainer: ["The bike for a booking has changed", "Please check the details below before the session."] },
};
