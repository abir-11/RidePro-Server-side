import { handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { requireUser } from "~/lib/session";
import { messagingSettingsSchema } from "~/lib/validations/misc";
import { getMessagingSettings, saveMessagingSettings } from "~/services/settings";

export const PUT = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, messagingSettingsSchema);
  const before = await getMessagingSettings();
  await saveMessagingSettings(input);
  await audit({ actorId: admin.id, action: "MESSAGING_SETTINGS_UPDATED", targetType: "PlatformSetting", targetId: "messaging", metadata: { before, after: input } });
  return ok(input);
});
