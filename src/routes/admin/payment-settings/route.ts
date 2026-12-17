import { handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { requireUser } from "~/lib/session";
import { paymentSettingsSchema } from "~/lib/validations/misc";
import { getPaymentSettings, savePaymentSettings } from "~/services/settings";

export const PUT = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, paymentSettingsSchema);
  const before = await getPaymentSettings();
  await savePaymentSettings({ ...before, ...input });
  await audit({ actorId: admin.id, action: "PAYMENT_SETTINGS_UPDATED", targetType: "PlatformSetting", targetId: "payment", metadata: { before: { isActive: before.isActive, bkashNumber: before.bkashNumber }, after: { isActive: input.isActive, bkashNumber: input.bkashNumber } } });
  return ok({ saved: true });
});
