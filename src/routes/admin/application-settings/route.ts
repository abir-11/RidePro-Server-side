import { handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { requireUser } from "~/lib/session";
import { applicationSettingsSchema } from "~/lib/validations/trainer";
import { getApplicationSettings, saveApplicationSettings } from "~/services/settings";

export const GET = handler(async () => {
  await requireUser(["ADMIN"]);
  return ok(await getApplicationSettings());
});

/** The checklist of documents a trainer application asks for. */
export const PUT = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, applicationSettingsSchema);
  const before = await getApplicationSettings();
  await saveApplicationSettings(input);
  await audit({ actorId: admin.id, action: "APPLICATION_CHECKLIST_UPDATED", targetType: "PlatformSetting", targetId: "application", metadata: { before, after: input } });
  return ok(input);
});
