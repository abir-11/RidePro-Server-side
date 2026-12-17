import { handler, ok } from "~/lib/api";
import { audit } from "~/lib/audit";
import { badRequest, notFound } from "~/lib/errors";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { deleteStoredFile, mimeForKey, readStoredFile, saveFile, validateUpload } from "~/lib/storage";
import { getPaymentSettings, savePaymentSettings } from "~/services/settings";

/** Admin preview of the stored QR, also while payments are switched off. */
export const GET = handler(async () => {
  await requireUser(["ADMIN"]);
  const { qrKey } = await getPaymentSettings();
  if (!qrKey) throw notFound("No QR code uploaded yet.");
  return new Response(new Uint8Array(await readStoredFile(qrKey)), { headers: { "Content-Type": mimeForKey(qrKey), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
});

export const POST = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  await enforceRateLimit(`payment-qr:${admin.id}`, 20, 60 * 60);
  const file = (await req.formData()).get("file");
  if (!(file instanceof File)) throw badRequest("Choose the QR code image to upload.");
  const qrKey = await saveFile("payment-assets", await validateUpload(file, "image", 2 * 1024 * 1024));
  const before = await getPaymentSettings();
  const qrVersion = before.qrVersion + 1;
  await savePaymentSettings({ ...before, qrKey, qrVersion });
  if (before.qrKey) await deleteStoredFile(before.qrKey);
  await audit({ actorId: admin.id, action: "PAYMENT_QR_REPLACED", targetType: "PlatformSetting", targetId: "payment", metadata: { version: qrVersion } });
  return ok({ version: qrVersion });
});
