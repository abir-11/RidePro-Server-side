import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "~/config/database";
import type { SessionUser } from "~/modules/auth/auth.model";
import { kickMessages, queueBookingMessage } from "~/modules/messaging/messaging.service";
import { notify, notifyAdmins } from "~/modules/notification/notification.service";
import { getPaymentSettings, savePaymentSettings } from "~/modules/settings/settings.service";
import { bookingInclude } from "~/modules/train/train.model";
import { audit } from "~/shared/audit";
import { conflict, notFound } from "~/shared/errors";
import { deleteStoredFile, saveFile, type ValidatedFile } from "~/shared/storage";
import { toNumber } from "~/shared/utils";
import { slice } from "~/shared/validation";
import type { paymentListQuery, paymentSettingsSchema } from "./payment.validation";

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** The public part of the payment settings. The QR is served by /api/payment-assets/bkash-qr. */
export async function publicPaymentInfo() {
  const s = await getPaymentSettings();
  if (!s.isActive) return null;
  return { bkashNumber: s.bkashNumber, accountType: s.accountType, instructions: s.instructions, qrUrl: s.qrKey ? `/api/payment-assets/bkash-qr?v=${s.qrVersion}` : null };
}

/** The student's own booking, its amount and what they have sent so far. */
export async function getPaymentForStudent(user: SessionUser, bookingId: string) {
  const infoLater = publicPaymentInfo();
  infoLater.catch(() => undefined); // awaited below, after the ownership check
  const b = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, code: true, userId: true, status: true, price: true, startAt: true, sessionsTotal: true, course: { select: { title: true } }, payment: { include: { submissions: { orderBy: { createdAt: "desc" } } } } },
  });
  if (!b || b.userId !== user.id) throw notFound("Booking not found.");
  const p = b.payment;
  return {
    booking: { id: b.id, code: b.code, status: b.status, startAt: b.startAt, course: b.course.title, sessions: b.sessionsTotal, price: toNumber(b.price) },
    payment: p && {
      status: p.status,
      amount: toNumber(p.amount),
      payable: ["UNPAID", "REJECTED"].includes(p.status) ? toNumber(p.amount) : 0,
      submissions: p.submissions.map((s) => ({ id: s.id, transactionId: s.transactionId, senderNumber: s.senderNumber, reference: s.reference, status: s.status, reviewNote: s.reviewNote, createdAt: s.createdAt, reviewedAt: s.reviewedAt })),
    },
    info: await infoLater,
  };
}

/** Records the transaction ID a student sent. This never verifies anything by itself. */
export async function submitPayment(user: SessionUser, bookingId: string, input: { transactionId: string; senderNumber: string; reference?: string }) {
  if (!(await getPaymentSettings()).isActive) throw conflict("bKash payments are not open right now. Please contact support.");
  try {
    await prisma.$transaction(
      async (tx) => {
        const b = await tx.booking.findUnique({ where: { id: bookingId }, select: { userId: true, code: true, status: true, payment: true, user: { select: { name: true } } } });
        if (!b || b.userId !== user.id) throw notFound("Booking not found.");
        if (!b.payment || ["REJECTED", "CANCELLED"].includes(b.status)) throw conflict("This booking does not need a payment.");
        const p = b.payment;
        const r = await tx.payment.updateMany({ where: { id: p.id, status: { in: ["UNPAID", "REJECTED"] } }, data: { status: "PAYMENT_SUBMITTED", method: "BKASH", reference: input.transactionId } });
        if (!r.count) throw conflict(p.status === "PAYMENT_SUBMITTED" ? "We are already checking your payment." : "This booking is already paid.");
        await tx.paymentSubmission.create({ data: { paymentId: p.id, submittedById: user.id, transactionId: input.transactionId, senderNumber: input.senderNumber, reference: input.reference || null, amount: p.amount } });
        await audit({ actorId: user.id, action: "PAYMENT_SUBMITTED", targetType: "Payment", targetId: p.id, metadata: { booking: b.code, transactionId: input.transactionId } }, tx);
        await notifyAdmins({ type: "PAYMENT_SUBMITTED", title: "Payment to verify", body: `${b.user.name} sent transaction ${input.transactionId} for ${b.code}.`, link: "/dashboard/admin/payments?status=PAYMENT_SUBMITTED" }, tx);
        await notify({ userId: user.id, type: "PAYMENT_SUBMITTED", title: "Payment sent for checking", body: `We are checking transaction ${input.transactionId} for booking ${b.code}.`, link: "/dashboard/user/payments" }, tx);
      },
      { timeout: 20_000, maxWait: 15_000 },
    );
  } catch (e) {
    if (isUnique(e)) throw conflict("This transaction ID has already been used. Please check it and try again.");
    throw e;
  }
}

/** Only an admin decision turns a submission into a verified payment. */
export async function reviewSubmission(admin: SessionUser, id: string, input: { decision: "verify" | "reject"; note?: string }) {
  await prisma.$transaction(
    async (tx) => {
      const s = await tx.paymentSubmission.findUnique({ where: { id }, include: { payment: { include: { booking: { include: bookingInclude } } } } });
      if (!s) throw notFound("Payment submission not found.");
      const verified = input.decision === "verify";
      const now = new Date();
      const r = await tx.paymentSubmission.updateMany({ where: { id, status: "SUBMITTED" }, data: { status: verified ? "VERIFIED" : "REJECTED", reviewedById: admin.id, reviewedAt: now, reviewNote: input.note || null } });
      if (!r.count) throw conflict("This payment was already reviewed.");
      await tx.payment.update({ where: { id: s.paymentId }, data: { status: verified ? "VERIFIED" : "REJECTED", paidAt: verified ? now : null, recordedById: admin.id } });
      const b = s.payment.booking;
      if (verified) await tx.transaction.create({ data: { paymentId: s.paymentId, type: "CHARGE", amount: s.amount, note: `bKash ${s.transactionId}`, actorId: admin.id } });
      await audit({ actorId: admin.id, action: verified ? "PAYMENT_VERIFIED" : "PAYMENT_REJECTED", targetType: "Payment", targetId: s.paymentId, metadata: { booking: b.code, transactionId: s.transactionId, note: input.note ?? null } }, tx);
      await notify(
        verified
          ? { userId: b.userId, type: "PAYMENT_UPDATE", title: "Payment verified", body: `Your payment for booking ${b.code} is verified. Thank you.`, link: "/dashboard/user/payments" }
          : { userId: b.userId, type: "PAYMENT_UPDATE", title: "Payment not verified", body: `We could not verify ${s.transactionId} for booking ${b.code}. ${input.note ?? ""}`.trim(), link: `/dashboard/user/payments/${b.id}` },
        tx,
      );
      await queueBookingMessage(verified ? "payment_verified" : "payment_rejected", b, tx, verified ? toNumber(s.amount).toLocaleString("en-US") : (input.note ?? ""));
    },
    { timeout: 20_000, maxWait: 15_000 },
  );
  kickMessages();
}

const ALLOWED = { UNPAID: ["VERIFIED"], REJECTED: ["VERIFIED", "UNPAID"], VERIFIED: ["REFUNDED"], PAYMENT_SUBMITTED: [], REFUNDED: [] } as const;

/** Admin bookkeeping: cash or bank payments, refunds and trainer payouts. */
export async function updatePayment(
  admin: SessionUser,
  paymentId: string,
  input: { status?: "UNPAID" | "VERIFIED" | "REFUNDED"; payoutStatus?: "PENDING" | "PAID"; method?: "CASH" | "BKASH" | "NAGAD" | "BANK_TRANSFER" | "CARD"; reference?: string },
) {
  await prisma.$transaction(
    async (tx) => {
      const p = await tx.payment.findUnique({ where: { id: paymentId }, include: { booking: { select: { id: true, code: true, userId: true, trainer: { select: { userId: true } } } } } });
      if (!p) throw notFound("Payment not found.");
      const data: Prisma.PaymentUncheckedUpdateManyInput = { recordedById: admin.id };
      if (input.method) data.method = input.method;
      if (input.reference !== undefined) data.reference = input.reference || null;
      const status = input.status && input.status !== p.status ? input.status : undefined;
      if (status) {
        if (p.status === "PAYMENT_SUBMITTED") throw conflict("Approve or reject the transaction the student sent first.");
        if (!(ALLOWED[p.status] as readonly string[]).includes(status)) throw conflict(`A ${p.status.toLowerCase()} payment cannot become ${status.toLowerCase()}.`);
        data.status = status;
        if (status === "VERIFIED") data.paidAt = new Date();
        if (status !== "UNPAID") await tx.transaction.create({ data: { paymentId: p.id, type: status === "VERIFIED" ? "CHARGE" : "REFUND", amount: p.amount, note: `Status ${p.status} → ${status}`, actorId: admin.id } });
        await audit({ actorId: admin.id, action: "PAYMENT_STATUS_CHANGED", targetType: "Payment", targetId: p.id, metadata: { from: p.status, to: status, booking: p.booking.code } }, tx);
        await notify({ userId: p.booking.userId, type: "PAYMENT_UPDATE", title: "Payment updated", body: `Payment for booking ${p.booking.code} is now ${status.toLowerCase()}.`, link: "/dashboard/user/payments" }, tx);
      }
      if (input.payoutStatus && input.payoutStatus !== p.payoutStatus) {
        if (input.payoutStatus === "PAID") {
          if ((status ?? p.status) !== "VERIFIED") throw conflict("Verify the student's payment before paying the trainer.");
          if (!p.booking.trainer) throw conflict("This booking has no trainer yet.");
          data.payoutAt = new Date();
          await tx.transaction.create({ data: { paymentId: p.id, type: "PAYOUT", amount: p.trainerAmount, note: "Trainer payout", actorId: admin.id } });
        }
        data.payoutStatus = input.payoutStatus;
        await audit({ actorId: admin.id, action: "PAYOUT_STATUS_CHANGED", targetType: "Payment", targetId: p.id, metadata: { from: p.payoutStatus, to: input.payoutStatus } }, tx);
        if (p.booking.trainer) await notify({ userId: p.booking.trainer.userId, type: "PAYMENT_UPDATE", title: "Payout updated", body: `Payout for booking ${p.booking.code} is now ${input.payoutStatus.toLowerCase()}.`, link: "/dashboard/trainer/earnings" }, tx);
      }
      const r = await tx.payment.updateMany({ where: { id: p.id, status: p.status, payoutStatus: p.payoutStatus }, data });
      if (!r.count) throw conflict("This payment was changed by someone else. Please refresh.");
    },
    { timeout: 20_000, maxWait: 15_000 },
  );
}

export async function trainerEarnings(trainerId: string) {
  const sessionsLater = prisma.booking.aggregate({ where: { trainerId }, _sum: { sessionsDone: true } });
  const loadPayments = prisma.payment.findMany({
    where: { booking: { trainerId } },
    select: {
      id: true, status: true, payoutStatus: true, amount: true, platformFee: true, trainerAmount: true, paidAt: true, payoutAt: true, createdAt: true,
      booking: { select: { code: true, startAt: true, status: true, user: { select: { name: true } }, course: { select: { title: true } } } },
    },
    orderBy: { createdAt: "desc" },
  });
  const [payments, sessions] = await Promise.all([loadPayments, sessionsLater]);
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  let total = 0, month = 0, pendingPayout = 0, awaitingPayment = 0;
  const byMonth = new Map<string, number>();
  for (const p of payments) {
    const amt = toNumber(p.trainerAmount);
    if (p.status === "VERIFIED") {
      total += amt;
      if (p.paidAt && p.paidAt >= monthStart) month += amt;
      if (p.payoutStatus === "PENDING") pendingPayout += amt;
      const key = (p.paidAt ?? p.createdAt).toISOString().slice(0, 7);
      byMonth.set(key, (byMonth.get(key) ?? 0) + amt);
    } else if (p.status !== "REFUNDED" && !["CANCELLED", "REJECTED"].includes(p.booking.status)) awaitingPayment += amt;
  }
  const months: { month: string; amount: number }[] = [];
  for (let i = 5; i >= 0; i--) {
    const key = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7);
    months.push({ month: key, amount: byMonth.get(key) ?? 0 });
  }
  return {
    total, month, pendingPayout, awaitingPayment, completedSessions: sessions._sum.sessionsDone ?? 0, months,
    payments: payments.map((p) => ({ ...p, amount: toNumber(p.amount), platformFee: toNumber(p.platformFee), trainerAmount: toNumber(p.trainerAmount) })),
  };
}

export async function listPayments(f: z.output<typeof paymentListQuery>) {
  const where: Prisma.PaymentWhereInput = {};
  if (f.status) where.status = f.status;
  if (f.payoutStatus) where.payoutStatus = f.payoutStatus;
  const include = { booking: { select: { code: true, status: true, startAt: true, user: { select: { name: true } }, trainer: { select: { user: { select: { name: true } } } } } } } satisfies Prisma.PaymentInclude;
  const [items, total] = await Promise.all([prisma.payment.findMany({ where, include, orderBy: { createdAt: "desc" }, ...slice(f) }), prisma.payment.count({ where })]);
  return { items, total, page: f.page, pageSize: f.pageSize };
}

export async function updatePaymentSettings(admin: SessionUser, input: z.output<typeof paymentSettingsSchema>) {
  const before = await getPaymentSettings();
  await savePaymentSettings({ ...before, ...input });
  await audit({ actorId: admin.id, action: "PAYMENT_SETTINGS_UPDATED", targetType: "PlatformSetting", targetId: "payment", metadata: { before: { isActive: before.isActive, bkashNumber: before.bkashNumber }, after: { isActive: input.isActive, bkashNumber: input.bkashNumber } } });
}

/** Stores a new bKash QR code and removes the old file. Returns its version. */
export async function replacePaymentQr(admin: SessionUser, image: ValidatedFile) {
  const qrKey = await saveFile("payment-assets", image);
  const before = await getPaymentSettings();
  const qrVersion = before.qrVersion + 1;
  await savePaymentSettings({ ...before, qrKey, qrVersion });
  if (before.qrKey) await deleteStoredFile(before.qrKey);
  await audit({ actorId: admin.id, action: "PAYMENT_QR_REPLACED", targetType: "PlatformSetting", targetId: "payment", metadata: { version: qrVersion } });
  return qrVersion;
}
