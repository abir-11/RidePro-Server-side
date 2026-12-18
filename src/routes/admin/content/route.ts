import { handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { requireUser } from "~/lib/session";
import { contentSchema, getContent, saveContent } from "~/services/content";

export const GET = handler(async () => {
  await requireUser(["ADMIN"]);
  return ok(await getContent());
});

export const PUT = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, contentSchema);
  await saveContent(input);
  await audit({ actorId: admin.id, action: "CONTENT_UPDATED", targetType: "PlatformSetting", targetId: "content" });
  return ok(input);
});
