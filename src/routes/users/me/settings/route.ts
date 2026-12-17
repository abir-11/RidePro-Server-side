import { handler, ok, parseJson } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { settingsSchema } from "~/lib/validations/misc";

export const PATCH = handler(async (req) => {
  const me = await requireUser();
  const { emailNotifications } = await parseJson(req, settingsSchema);
  await prisma.userProfile.upsert({ where: { userId: me.id }, create: { userId: me.id, emailNotifications }, update: { emailNotifications } });
  return ok({ emailNotifications });
});
