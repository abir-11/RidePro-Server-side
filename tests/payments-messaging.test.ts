import { createHmac } from "crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "~/config/database";
import type { SessionUser } from "~/modules/auth/auth.model";
import { paymentSubmissionSchema } from "~/modules/payment/payment.validation";
import { assignTrainer, cancelBooking, createBooking } from "~/modules/train/train.service";
import { dispatchMessages, markSentManually, retryMessage } from "~/modules/messaging/messaging.service";
import { getPaymentForStudent, reviewSubmission, submitPayment, updatePayment } from "~/modules/payment/payment.service";
import { DEFAULT_MESSAGING_SETTINGS, DEFAULT_PAYMENT_SETTINGS, savePaymentSettings, saveMessagingSettings } from "~/modules/settings/settings.service";
import { saveFile, validateUpload } from "~/shared/storage";
import { futureDate, makeTrainer, makeUser, makeWorld, resetDb } from "./helpers";
import { startServer } from "./server";

const request = fetch; // some tests replace the global one
let api: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => void (api = await startServer()));
afterAll(() => api.stop());

let world: Awaited<ReturnType<typeof makeWorld>>;
let trainer: Awaited<ReturnType<typeof makeTrainer>>;
let admin: SessionUser;
let student: SessionUser;

beforeEach(async () => {
  await resetDb();
  world = await makeWorld();
  trainer = await makeTrainer(world);
  admin = await makeUser("ADMIN");
  student = await makeUser();
  await savePaymentSettings({ ...DEFAULT_PAYMENT_SETTINGS, isActive: true, bkashNumber: "01700000001" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const book = (who = student, startMinute = 540, consent = true) => createBooking(who, { courseId: world.course.id, areaId: world.mirpur.id, date: futureDate(3), startMinute, messagingConsent: consent });
const trx = (transactionId = "9JK2ABCD3E") => ({ transactionId, senderNumber: "01711112222" });
const payment = (bookingId: string) => prisma.payment.findUniqueOrThrow({ where: { bookingId }, include: { submissions: true, transactions: true } });

describe("bKash payment", () => {
  it("a transaction ID only submits; an admin verifies", async () => {
    const b = await book();
    expect((await getPaymentForStudent(student, b.id)).payment).toMatchObject({ status: "UNPAID", payable: 4800 });
    await submitPayment(student, b.id, trx());
    let p = await payment(b.id);
    expect([p.status, p.paidAt, p.transactions.length]).toEqual(["PAYMENT_SUBMITTED", null, 0]);
    await expect(submitPayment(student, b.id, trx("OTHERTRX99"))).rejects.toThrow(/already checking/);
    // Bookkeeping cannot bypass the review.
    await expect(updatePayment(admin, p.id, { status: "VERIFIED" })).rejects.toThrow(/Approve or reject/);
    await reviewSubmission(admin, p.submissions[0]!.id, { decision: "verify" });
    p = await payment(b.id);
    expect([p.status, p.submissions[0]!.status, p.transactions.length]).toEqual(["VERIFIED", "VERIFIED", 1]);
    await expect(reviewSubmission(admin, p.submissions[0]!.id, { decision: "reject", note: "changed my mind" })).rejects.toThrow(/already reviewed/);
    await expect(submitPayment(student, b.id, trx("AFTERPAID1"))).rejects.toThrow(/already paid/);
    expect(await prisma.auditLog.count({ where: { targetId: p.id, action: { in: ["PAYMENT_SUBMITTED", "PAYMENT_VERIFIED"] } } })).toBe(2);
  });
  it("refuses a transaction ID that is already in use, and lets a rejected one be corrected", async () => {
    await makeTrainer(world);
    const other = await makeUser();
    const a = await book();
    const b = await book(other);
    await submitPayment(student, a.id, trx());
    await expect(submitPayment(other, b.id, trx())).rejects.toThrow(/already been used/);
    expect((await payment(b.id)).status).toBe("UNPAID"); // rolled back
    await reviewSubmission(admin, (await payment(a.id)).submissions[0]!.id, { decision: "reject", note: "Amount does not match" });
    expect((await payment(a.id)).status).toBe("REJECTED");
    await submitPayment(student, a.id, trx());
    expect((await payment(a.id)).submissions).toHaveLength(2);
  });
  it("belongs to the student who booked", async () => {
    const b = await book();
    const other = await makeUser();
    await expect(getPaymentForStudent(other, b.id)).rejects.toThrow(/not found/i);
    await expect(submitPayment(other, b.id, trx())).rejects.toThrow(/not found/i);
  });
  it("keeps a verified payment on record when the booking is cancelled, and asks the admin for a refund", async () => {
    const b = await book();
    await submitPayment(student, b.id, trx());
    await reviewSubmission(admin, (await payment(b.id)).submissions[0]!.id, { decision: "verify" });
    await cancelBooking(student, b.id, "Change of plan");
    const p = await payment(b.id);
    expect(p.status).toBe("VERIFIED"); // no refund is claimed until an admin makes one
    expect(await prisma.notification.count({ where: { userId: admin.id, title: "Refund needed" } })).toBe(1);
    await updatePayment(admin, p.id, { status: "REFUNDED" });
    await expect(updatePayment(admin, p.id, { status: "VERIFIED" })).rejects.toThrow(/cannot become/);
  });
  it("pays trainers only after the student's payment is verified", async () => {
    const b = await book();
    await assignTrainer(admin, b.id, { trainerId: trainer.profile.id, confirm: true });
    const p = await payment(b.id);
    await expect(updatePayment(admin, p.id, { payoutStatus: "PAID" })).rejects.toThrow(/Verify the student/);
    await updatePayment(admin, p.id, { status: "VERIFIED", method: "CASH" });
    await updatePayment(admin, p.id, { payoutStatus: "PAID" });
    expect((await payment(b.id)).payoutStatus).toBe("PAID");
  });
  it("validates transaction IDs and phone numbers", () => {
    expect(paymentSubmissionSchema.parse({ transactionId: " 9jk2 abcd3e ", senderNumber: "+8801711112222" })).toEqual({ transactionId: "9JK2ABCD3E", senderNumber: "01711112222" });
    expect(paymentSubmissionSchema.safeParse({ transactionId: "abc", senderNumber: "01711112222" }).success).toBe(false);
    expect(paymentSubmissionSchema.safeParse({ transactionId: "9JK2ABCD3E", senderNumber: "12345" }).success).toBe(false);
  });
  it("serves the QR only while payments are active", async () => {
    const GET = () => fetch(`${api.base}/api/payment-assets/bkash-qr`);
    expect((await GET()).status).toBe(404);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
    const qrKey = await saveFile("payment-assets", await validateUpload(new File([png], "qr.png", { type: "image/png" }), "image"));
    await savePaymentSettings({ ...DEFAULT_PAYMENT_SETTINGS, isActive: true, bkashNumber: "01700000001", qrKey, qrVersion: 1 });
    const r = await GET();
    expect([r.status, r.headers.get("content-type"), r.headers.get("cache-control")]).toEqual([200, "image/png", "no-store"]);
    await savePaymentSettings({ ...DEFAULT_PAYMENT_SETTINGS, isActive: false, qrKey, qrVersion: 1 });
    expect((await GET()).status).toBe(404);
  });
});

describe("WhatsApp and SMS", () => {
  const messages = () => prisma.messageDelivery.findMany({ orderBy: { createdAt: "asc" } });
  const connect = () => {
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test-token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "123");
    vi.stubEnv("WHATSAPP_APP_SECRET", "test-app-secret");
  };
  const respond = (status: number, body: object) => {
    const f = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", f);
    return f;
  };

  it("needs the student's consent", async () => {
    await book(student, 540, false);
    expect(await messages()).toHaveLength(0);
  });
  it("never claims a message was sent when WhatsApp is not connected", async () => {
    await book();
    await dispatchMessages();
    const [m] = await messages();
    expect([m!.status, m!.sentAt]).toEqual(["NOT_CONFIGURED", null]);
    await expect(retryMessage(admin, m!.id)).rejects.toThrow(/not set up/);
    await markSentManually(admin, m!.id);
    expect((await messages())[0]!.status).toBe("SENT_MANUALLY");
  });
  it("sends an approved template and records delivery only from signed receipts", async () => {
    connect();
    const f = respond(200, { messages: [{ id: "wamid.1" }] });
    await book();
    expect(await dispatchMessages()).toBe(1);
    const sent = JSON.parse(String(f.mock.calls[0]![1].body)) as { type: string; to: string; template: { name: string } };
    expect(f.mock.calls[0]![0]).toMatch(/^https:\/\/graph\.facebook\.com\/v\d+\.0\/123\/messages$/);
    expect([sent.type, sent.template.name]).toEqual(["template", "ridepro_booking_submitted"]);
    expect(sent.to).toMatch(/^8801\d{9}$/);
    expect((await messages())[0]!.status).toBe("SENT");
    await dispatchMessages();
    expect(f).toHaveBeenCalledTimes(1);

    const receipt = (status: string, secret = "test-app-secret") => {
      const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: "wamid.1", status, timestamp: "1790000000" }] } }] }] });
      return request(`${api.base}/api/webhooks/whatsapp`, { method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` } });
    };
    expect((await receipt("read", "wrong-secret")).status).toBe(401);
    expect((await messages())[0]!.status).toBe("SENT");
    expect((await receipt("read")).status).toBe(200);
    await receipt("delivered"); // late receipt must not move the status back
    expect((await messages())[0]!.status).toBe("READ");
  });
  it("retries temporary failures and stops on permanent ones", async () => {
    connect();
    respond(500, { error: { message: "Temporary", code: 2 } });
    await book();
    await dispatchMessages();
    let [m] = await messages();
    expect([m!.status, m!.attempts]).toEqual(["QUEUED", 1]);
    expect(m!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    respond(400, { error: { message: "Template does not exist", code: 132001 } });
    await dispatchMessages(25, new Date(Date.now() + 10 * 60_000));
    [m] = await messages();
    expect(m!.status).toBe("FAILED");
    expect(m!.lastError).toContain("132001");
  });
  it("checks the webhook verify token", async () => {
    const ask = (token: string) => fetch(`${api.base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.challenge=42&hub.verify_token=${token}`);
    expect((await ask("")).status).toBe(403); // not configured
    vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "letmein");
    expect((await ask("nope")).status).toBe(403);
    expect(await (await ask("letmein")).text()).toBe("42");
  });
  it("sends SMS through the chosen gateway and records its answer", async () => {
    await saveMessagingSettings({ ...DEFAULT_MESSAGING_SETTINGS, whatsappEnabled: false, smsEnabled: true });
    vi.stubEnv("SMS_PROVIDER", "sslwireless");
    vi.stubEnv("SMS_API_KEY", "k");
    vi.stubEnv("SMS_SENDER_ID", "RIDEPRO");
    const f = respond(200, { status: "SUCCESS", status_code: 200, smsinfo: [{ sms_status: "SUCCESS", reference_id: "ref1" }] });
    await book();
    await dispatchMessages();
    expect(f.mock.calls[0]![0]).toBe("https://smsplus.sslwireless.com/api/v3/send-sms");
    expect((await messages())[0]).toMatchObject({ channel: "SMS", status: "SENT", providerMessageId: "ref1" });
  });
});
