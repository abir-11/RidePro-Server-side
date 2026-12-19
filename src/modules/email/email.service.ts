import { UnrecoverableError } from "bullmq";
import { prisma, type Tx } from "~/config/database";
import { env } from "~/config/env";
import { mailer } from "~/config/mailer";
import type { SessionUser } from "~/modules/auth/auth.model";
import { getContent } from "~/modules/site/site.service";
import type { LoadedBooking } from "~/modules/train/train.model";
import { audit } from "~/shared/audit";
import { conflict, notFound } from "~/shared/errors";
import { queueEmail, seal, unseal } from "~/shared/jobs";
import { formatDhaka, formatDhakaDate, formatDhakaTime } from "~/shared/time";
import { brandedHtml, brandedText, type MailContent, type TrainPass, trainPassId } from "./email.templates";

/** `secret` marks mail with a sign-in code or activation link: its text is never written to a log. */
export type Mail = { to: string; subject: string; text: string; html?: string; secret?: boolean };

export type EmailResult =
  /** The provider accepted the message. This does not mean it was delivered. */
  | { status: "accepted"; id: string }
  /** Not handed to the provider, on purpose. */
  | { status: "skipped"; reason: string }
  | { status: "failed"; code: string; temporary: boolean; error: string };

const isLocal = () => ["localhost", "127.0.0.1"].includes(env.email.host);

/** Why this email must not be sent, or null if sending is allowed. */
function blockedReason(to: string): string | null {
  if (!env.emailConfigured) return "EMAIL_USER and EMAIL_PASS are not set";
  // The demo accounts use addresses that cannot exist. Mail to them would only bounce back to the sender.
  if (!isLocal() && /(@|\.)(test|example|invalid|localhost|example\.(com|org|net))$/i.test(to.trim())) return "the address is a test address that cannot receive email";
  return null;
}

/** Connection problems and "try again later" answers (4xx, and Gmail's daily limit). Everything else is final. */
const isTemporary = (e: { code?: string; responseCode?: number; message: string }) =>
  ["ETIMEDOUT", "ECONNECTION", "ESOCKET", "EDNS", "ECONNRESET", "ECONNREFUSED"].includes(e.code ?? "") || (!!e.responseCode && e.responseCode < 500) || /5\.4\.5|limit exceeded/i.test(e.message);

/**
 * Sends one email through Nodemailer and Gmail. Without EMAIL_USER and EMAIL_PASS the message is only
 * written to the development log. Failures are logged and returned, and never break the calling request.
 * `key` becomes the Message-ID, so a message that is sent twice by accident is shown once.
 */
export async function sendEmail(mail: Mail, key?: string): Promise<EmailResult> {
  const reason = blockedReason(mail.to);
  if (reason) {
    // Bodies contain sign-in and reset links, so they are never logged in production.
    if (process.env.NODE_ENV === "production") console.warn(`[email] not sent: ${reason}`);
    else if (process.env.NODE_ENV !== "test") console.info(`[email:dev] not sent (${reason}) to=${mail.to} subject="${mail.subject}"\n${mail.secret ? "[content hidden]" : mail.text}`);
    return { status: "skipped", reason };
  }
  const { user, pass } = env.email;
  try {
    const info = await mailer().sendMail({
      from: { name: "RidePro", address: user },
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      ...(key ? { messageId: `<${key}@${user.split("@")[1] ?? "ridepro"}>` } : {}),
    });
    return { status: "accepted", id: String(info.messageId) };
  } catch (err) {
    const e = err as Error & { code?: string; responseCode?: number };
    const code = e.code ?? "unexpected_error";
    const error = e.message.replaceAll(pass, "[redacted]");
    console.error(`[email] send failed (${code}${e.responseCode ? ` ${e.responseCode}` : ""}): ${error}`);
    return { status: "failed", code, temporary: isTemporary(e), error };
  }
}

/** Sends in the background, so nobody waits for the email provider. Sends directly when the queue is unavailable. */
export async function sendEmailSoon(mail: Mail) {
  if (!(await queueEmail(mail))) await sendEmail(mail);
}

/** Queue worker for sendEmailSoon(). Only temporary problems are tried again. */
export async function deliverQueuedEmail(mail: Mail, jobId: string) {
  const r = await sendEmail(mail, jobId);
  if (r.status === "failed") throw r.temporary ? new Error(r.code) : new UnrecoverableError(r.code);
}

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
    // The time comes from this server, like the check in dispatchEmails(), so a new email is due at once.
    data: mails.map((m) => ({ nextAttemptAt: new Date(), key: m.key, event: m.event, toEmail: m.to, subject: m.subject, sealed: seal({ content: m.content, secret: !!m.secret }) })),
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
      return void (await finish({ status: "FAILED", lastError: "Saved content could not be read (JWT_SECRET changed)", nextAttemptAt: null, sealed: null }));
    }
    const content = { ...mail.content, support };
    const r = await sendEmail({ to: row.toEmail, subject: row.subject, text: brandedText(content), html: brandedHtml(content), secret: mail.secret }, row.id);
    if (r.status === "accepted") {
      sent++;
      await finish({ status: "SENT", providerId: r.id, sentAt: new Date(), sealed: null, lastError: null, nextAttemptAt: null });
    } else if (r.status === "skipped") await finish({ status: "SKIPPED", lastError: r.reason, nextAttemptAt: null });
    else {
      const retry = r.temporary && row.attempts + 1 < MAX_ATTEMPTS;
      await finish({ status: retry ? "PENDING" : "FAILED", lastError: r.code, nextAttemptAt: retry ? new Date(Date.now() + 30_000 * 4 ** row.attempts) : null });
    }
  };
  // Two at a time, over the two connections of the mailer.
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
 * than once, such as rescheduling. People who turned booking emails off in their settings are skipped,
 * except for the Train Pass: it is the student's ticket. The student gets it when an administrator approves
 * (confirms) the booking, and again, as a replacement, when a detail printed on it changes.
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
  const ended = event === "cancelled" || event === "rejected" || event === "completed";
  const pass: TrainPass | undefined =
    confirmed && !ended
      ? {
          id: trainPassId(b.code),
          bookingCode: b.code,
          passenger: b.user.name,
          route: `${b.area.name}, ${b.area.district.name}`,
          course: b.course.title,
          date: formatDhakaDate(b.startAt),
          time: `${formatDhakaTime(b.startAt)} to ${formatDhakaTime(b.endAt)}`,
          trainer: b.trainer?.user.name ?? "To be announced",
          trainerPhone: trainerUser?.phone ?? null,
          vehicle: b.bike?.name ?? "As arranged with your trainer",
        }
      : undefined;
  const voided = event === "cancelled" && b.status === "CONFIRMED";
  const out: EventMail[] = [];
  const add = (role: "student" | "trainer", userId: string, to: string, name: string, t: [string, string] | undefined) => {
    const ticket = role === "student" && (!!pass || voided);
    if (!t || (off.has(userId) && !ticket) || (opts.only && opts.only !== role)) return;
    const lines = [`Hi ${name},`, t[1]];
    if (role === "student" && pass && event !== "confirmed") lines.push("Here is your updated Train Pass. It replaces the one we sent before.");
    if (role === "student" && voided) lines.push(`Your Train Pass ${trainPassId(b.code)} is no longer valid.`);
    out.push({
      key: `booking:${b.id}:${event}:${role}${opts.stamp ? `:${opts.stamp}` : ""}`,
      event: `booking.${event}`,
      to,
      subject: `${t[0]} (${b.code})`,
      content: { title: t[0], lines, ...(role === "student" && pass ? { pass } : { facts: facts(role === "trainer") }), cta: { label: "Open your dashboard", url: `${env.appUrl}/dashboard/${role === "trainer" ? "trainer/bookings" : "user/bookings"}` } },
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
    student: ["Your Train Pass is approved", "Your booking is approved and this is your official Train Pass. Show it to your trainer at the start of the session. Please arrive a few minutes early and bring your NID and, if you have one, your licence."],
    trainer: ["Booking confirmed", "This booking is confirmed. Please be at the meeting point on time."],
  },
  rescheduled: { student: ["Your session has a new time", "The date and time of your session have been set. Please check the details below."], trainer: ["A session has a new time", "The date and time of this session have changed. Please check the details below."] },
  cancelled: { student: ["Your booking was cancelled", "This booking will not go ahead."], trainer: ["A booking was cancelled", "This booking will not go ahead. The time is free in your schedule again."] },
  rejected: { student: ["We could not accept your booking request", "We are sorry, this request was declined. You are welcome to choose another time."], trainer: ["A booking was declined", "This booking will not go ahead."] },
  completed: { student: ["You completed your course", "Congratulations on finishing your training. A short review helps the next learner choose."], trainer: ["A course is complete", "All sessions of this booking are logged. Thank you for your work."] },
  bike_changed: { student: ["Your training bike has changed", "We changed the bike for your booking. Please check the details below."], trainer: ["The bike for a booking has changed", "Please check the details below before the session."] },
};

/** An administrator's "try again" for one email. */
export async function retryDelivery(admin: SessionUser, id: string) {
  await retryEmail(id);
  await audit({ actorId: admin.id, action: "EMAIL_RETRIED", targetType: "EmailDelivery", targetId: id });
  await kickEmails();
}
