import type { MessageChannel, MessageStatus, Prisma } from "@prisma/client";
import { createHmac, timingSafeEqual } from "crypto";
import { prisma, type Tx } from "~/config/database";
import { env } from "~/config/env";
import type { SessionUser } from "~/modules/auth/auth.model";
import { getMessagingSettings } from "~/modules/settings/settings.service";
import { audit } from "~/shared/audit";
import { conflict, notFound } from "~/shared/errors";
import { queueMessages } from "~/shared/jobs";
import { formatDhaka } from "~/shared/time";
import { type SendResult, sendWhatsApp, smsConfigured, smsGateway, toMsisdn, whatsappConfigured } from "./messaging.providers";

export type MessageEvent =
  | "booking_submitted"
  | "trainer_assigned"
  | "booking_confirmed"
  | "booking_rejected"
  | "booking_cancelled"
  | "session_reminder"
  | "payment_verified"
  | "payment_rejected"
  | "admin_new_booking";

type MessageBooking = {
  id: string;
  code: string;
  startAt: Date;
  contactPhone: string | null;
  messagingConsent: boolean;
  user: { name: string; phone: string | null };
  course: { title: string };
  area: { name: string };
  trainer: { user: { name: string } } | null;
};

/** Text and template parameters per event. Parameter order is documented in README (WhatsApp templates). */
function compose(event: MessageEvent, b: MessageBooking, extra: string) {
  const when = formatDhaka(b.startAt);
  const trainer = b.trainer?.user.name ?? "your trainer";
  const c = b.course.title;
  const t: Record<MessageEvent, [string, string[]]> = {
    booking_submitted: [`RidePro: we received your request ${b.code} for ${c} on ${when}. We will assign your trainer soon.`, [b.user.name, b.code, c, when]],
    trainer_assigned: [`RidePro: ${trainer} is assigned to your booking ${b.code} (${c}, ${when}). We will confirm shortly.`, [b.user.name, b.code, trainer, when]],
    booking_confirmed: [`RidePro: booking ${b.code} is confirmed. ${c} with ${trainer} on ${when}, ${b.area.name}.`, [b.user.name, b.code, c, trainer, when]],
    booking_rejected: [`RidePro: we could not accept booking ${b.code} (${c}, ${when}). Reason: ${extra}`, [b.user.name, b.code, c, extra || "-"]],
    booking_cancelled: [`RidePro: booking ${b.code} (${c}, ${when}) was cancelled. Reason: ${extra}`, [b.user.name, b.code, c, extra || "-"]],
    session_reminder: [`RidePro reminder: ${c} with ${trainer} on ${when}, ${b.area.name}. Ref ${b.code}.`, [b.user.name, c, trainer, when]],
    payment_verified: [`RidePro: your payment of BDT ${extra} for booking ${b.code} is verified. Thank you.`, [b.user.name, extra || "-", b.code]],
    payment_rejected: [`RidePro: we could not verify the payment for booking ${b.code}. Reason: ${extra}`, [b.user.name, b.code, extra || "-"]],
    admin_new_booking: [`RidePro: new booking ${b.code}. ${c}, ${when}, ${b.area.name}. Student ${b.user.name}, ${b.contactPhone ?? b.user.phone ?? "no phone"}.`, [b.code, c, when, b.user.name, b.contactPhone ?? b.user.phone ?? "-"]],
  };
  return t[event];
}

/**
 * Writes messages to the outbox inside the caller's transaction; nothing is sent here.
 * Students are only messaged if they agreed to it when booking.
 */
export async function queueBookingMessage(event: MessageEvent, b: MessageBooking, tx: Tx, extra = "") {
  const s = await getMessagingSettings(tx);
  const to = event === "admin_new_booking" ? s.adminAlertPhone : b.messagingConsent ? (b.contactPhone ?? b.user.phone) : null;
  if (!to) return;
  const [body, params] = compose(event, b, extra.replace(/\s+/g, " ").trim().slice(0, 200));
  const rows: Prisma.MessageDeliveryCreateManyInput[] = [];
  const add = (channel: MessageChannel, configured: boolean) =>
    rows.push({ bookingId: b.id, channel, event, toPhone: to, body, params, status: configured ? "QUEUED" : "NOT_CONFIGURED", nextAttemptAt: configured ? new Date() : null });
  if (s.whatsappEnabled) add("WHATSAPP", whatsappConfigured());
  if (s.smsEnabled) add("SMS", smsConfigured());
  if (rows.length) await tx.messageDelivery.createMany({ data: rows });
}

const BACKOFF_MINUTES = [1, 5, 30, 120];

const MAX_ATTEMPTS = BACKOFF_MINUTES.length + 1;

/** Sends due outbox messages. Safe to run from several processes: each row is claimed before sending. */
export async function dispatchMessages(limit = 25, now = new Date()) {
  // A crash between sending and saving leaves the outcome unknown. Never resend those automatically.
  await prisma.messageDelivery.updateMany({
    where: { status: "SENDING", updatedAt: { lt: new Date(now.getTime() - 5 * 60_000) } },
    data: { status: "FAILED", lastError: "Sending was interrupted, so delivery is unknown. Check with the student before retrying." },
  });
  const due = await prisma.messageDelivery.findMany({ where: { status: "QUEUED", nextAttemptAt: { lte: now } }, orderBy: { createdAt: "asc" }, take: limit });
  let sent = 0;
  for (const m of due) {
    const claim = await prisma.messageDelivery.updateMany({ where: { id: m.id, status: "QUEUED" }, data: { status: "SENDING", attempts: { increment: 1 } } });
    if (!claim.count) continue;
    const out = { id: m.id, to: m.toPhone, body: m.body, template: `${env.whatsapp.templatePrefix}${m.event}`, params: m.params };
    let r: SendResult;
    try {
      if (m.channel === "WHATSAPP") r = whatsappConfigured() ? await sendWhatsApp(out) : { ok: false, error: "WhatsApp is not configured.", permanent: true };
      else r = smsConfigured() ? await smsGateway()!.send(out) : { ok: false, error: "SMS gateway is not configured.", permanent: true };
    } catch (e) {
      r = { ok: false, error: `Network error: ${(e as Error).name}` };
    }
    if (r.ok) {
      sent++;
      await prisma.messageDelivery.update({ where: { id: m.id }, data: { status: "SENT", sentAt: new Date(), providerMessageId: r.providerId, lastError: null, nextAttemptAt: null } });
    } else {
      const attempts = m.attempts + 1;
      const giveUp = r.permanent || attempts >= MAX_ATTEMPTS;
      await prisma.messageDelivery.update({ where: { id: m.id }, data: { status: giveUp ? "FAILED" : "QUEUED", lastError: r.error, nextAttemptAt: giveUp ? null : new Date(now.getTime() + BACKOFF_MINUTES[attempts - 1]! * 60_000) } });
    }
  }
  return sent;
}

/** Starts a send right after a booking change commits, without delaying the response. */
export function kickMessages() {
  if (process.env.NODE_ENV === "test") return;
  setImmediate(async () => {
    try {
      if (!(await queueMessages())) await dispatchMessages();
    } catch (e) {
      console.error("[messages] dispatch failed", (e as Error).message);
    }
  });
}

export async function retryMessage(admin: SessionUser, id: string) {
  const m = await prisma.messageDelivery.findUnique({ where: { id } });
  if (!m) throw notFound("Message not found.");
  if (!["FAILED", "NOT_CONFIGURED"].includes(m.status)) throw conflict("Only failed or unsent messages can be retried.");
  if (!(m.channel === "WHATSAPP" ? whatsappConfigured() : smsConfigured())) throw conflict(`${m.channel === "WHATSAPP" ? "WhatsApp" : "SMS"} credentials are not set up on the server yet.`);
  await prisma.messageDelivery.update({ where: { id }, data: { status: "QUEUED", attempts: 0, nextAttemptAt: new Date(), lastError: null } });
  await audit({ actorId: admin.id, action: "MESSAGE_RETRIED", targetType: "MessageDelivery", targetId: id });
  kickMessages();
}

/** The admin sent it from their own WhatsApp. Recorded as manual, never as delivered. */
export async function markSentManually(admin: SessionUser, id: string) {
  const r = await prisma.messageDelivery.updateMany({ where: { id, channel: "WHATSAPP", status: { in: ["NOT_CONFIGURED", "FAILED"] } }, data: { status: "SENT_MANUALLY", sentAt: new Date(), nextAttemptAt: null } });
  if (!r.count) throw conflict("This message does not need to be sent manually.");
  await audit({ actorId: admin.id, action: "MESSAGE_SENT_MANUALLY", targetType: "MessageDelivery", targetId: id });
}

export const whatsappDeepLink = (phone: string, text: string) => `https://wa.me/${toMsisdn(phone)}?text=${encodeURIComponent(text)}`;

// ───────────────────────── WhatsApp webhook ─────────────────────────

export function verifyWebhookSignature(raw: Buffer, header: string | null) {
  const secret = env.whatsapp.appSecret;
  const got = /^sha256=([a-f0-9]{64})$/i.exec(header ?? "")?.[1];
  if (!secret || !got) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(raw).digest(), Buffer.from(got, "hex"));
}

const RANK: Partial<Record<MessageStatus, number>> = { SENDING: 0, SENT: 1, DELIVERED: 2, READ: 3 };

type WebhookPayload = { entry?: { changes?: { value?: { statuses?: { id?: string; status?: string; timestamp?: string; errors?: { code?: number; title?: string }[] }[] } }[] }[] };

/** Applies delivery receipts. Receipts can arrive out of order, so a status never moves backwards. */
export async function applyWhatsAppReceipts(payload: WebhookPayload) {
  for (const s of payload.entry?.flatMap((e) => e.changes ?? []).flatMap((c) => c.value?.statuses ?? []) ?? []) {
    if (!s.id) continue;
    const m = await prisma.messageDelivery.findUnique({ where: { providerMessageId: s.id } });
    if (!m) continue;
    const at = s.timestamp ? new Date(Number(s.timestamp) * 1000) : new Date();
    if (s.status === "failed") {
      if (m.status === "SENT") await prisma.messageDelivery.update({ where: { id: m.id }, data: { status: "FAILED", lastError: `WhatsApp ${s.errors?.[0]?.code ?? ""}: ${s.errors?.[0]?.title ?? "not delivered"}`.slice(0, 300) } });
      continue;
    }
    const next = ({ sent: "SENT", delivered: "DELIVERED", read: "READ" } as const)[s.status as "sent"];
    if (next && RANK[next]! > (RANK[m.status] ?? 99)) await prisma.messageDelivery.update({ where: { id: m.id }, data: { status: next, ...(next !== "SENT" && !m.deliveredAt ? { deliveredAt: at } : {}) } });
  }
}
