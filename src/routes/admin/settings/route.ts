import { handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { requireUser } from "~/lib/session";
import { platformSettingsSchema } from "~/lib/validations/misc";
import { getSettings, saveSettings } from "~/services/settings";

export const GET = handler(async () => {
  await requireUser(["ADMIN"]);
  return ok(await getSettings());
});

export const PUT = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, platformSettingsSchema);
  const before = await getSettings();
  await saveSettings(input);
  await audit({ actorId: admin.id, action: "SETTINGS_UPDATED", targetType: "PlatformSetting", targetId: "platform", metadata: { before, after: input } });
  return ok(input);
});
