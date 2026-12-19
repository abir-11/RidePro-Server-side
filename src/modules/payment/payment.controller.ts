import { getPaymentSettings } from "~/modules/settings/settings.service";
import { getTrainerProfileByUser } from "~/modules/trainer/trainer.service";
import { notFound } from "~/shared/errors";
import { bodyOf, controller, created, file, fileOf, ok, page, PRIVATE, queryOf, userOf } from "~/shared/http";
import { mimeForKey, publicImage, readStoredFile, validateUpload } from "~/shared/storage";
import * as payments from "./payment.service";
import type { paymentListQuery, paymentSettingsSchema, paymentSubmissionSchema, paymentUpdateSchema, submissionReviewSchema } from "./payment.validation";

export const forBooking = controller(async (req) => ok(await payments.getPaymentForStudent(userOf(req), req.params.id!)));

/** The student sends a bKash transaction ID. It waits for an admin to verify it. */
export const submit = controller(async (req) => {
  await payments.submitPayment(userOf(req), req.params.id!, bodyOf<typeof paymentSubmissionSchema>(req));
  return created(await payments.getPaymentForStudent(userOf(req), req.params.id!));
});

/** Earnings summary and transaction history for the signed-in trainer. */
export const earnings = controller(async (req) => ok(await payments.trainerEarnings((await getTrainerProfileByUser(userOf(req).id)).id)));

/** Public: the bKash QR that is active right now. Never cached, so a replaced code shows at once. */
export const qr = controller(async () => {
  const s = await getPaymentSettings();
  return publicImage(s.isActive ? s.qrKey : null, "payment-assets", "no-store");
});

// ───────────────────────── For administrators ─────────────────────────

export const list = controller(async (req) => page(await payments.listPayments(queryOf<typeof paymentListQuery>(req))));

export const update = controller(async (req) => {
  await payments.updatePayment(userOf(req), req.params.id!, bodyOf<typeof paymentUpdateSchema>(req));
  return ok({ updated: true });
});

/** Decision on a transaction ID. The only way a student's bKash payment becomes verified. */
export const review = controller(async (req) => {
  await payments.reviewSubmission(userOf(req), req.params.id!, bodyOf<typeof submissionReviewSchema>(req));
  return ok({ updated: true });
});

export const updateSettings = controller(async (req) => {
  await payments.updatePaymentSettings(userOf(req), bodyOf<typeof paymentSettingsSchema>(req));
  return ok({ saved: true });
});

/** Preview of the stored QR, also while payments are switched off. */
export const previewQr = controller(async () => {
  const { qrKey } = await getPaymentSettings();
  if (!qrKey) throw notFound("No QR code uploaded yet.");
  return file(await readStoredFile(qrKey), mimeForKey(qrKey), PRIVATE);
});

export const replaceQr = controller(async (req) => {
  const image = await validateUpload(fileOf(req, "Choose the QR code image to upload."), "image", 2 * 1024 * 1024);
  return ok({ version: await payments.replacePaymentQr(userOf(req), image) });
});
