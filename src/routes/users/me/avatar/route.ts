import { handler, ok } from "~/lib/api";
import { badRequest } from "~/lib/errors";
import { prisma } from "~/lib/prisma";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { deleteStoredFile, saveFile, validateUpload } from "~/lib/storage";

export const POST = handler(async (req) => {
  const me = await requireUser();
  await enforceRateLimit(`avatar:${me.id}`, 10, 60 * 60);
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("Choose an image to upload.");
  const valid = await validateUpload(file, "image", 2 * 1024 * 1024);
  const key = await saveFile("avatars", valid);
  const old = await prisma.user.findUniqueOrThrow({ where: { id: me.id }, select: { avatarKey: true } });
  await prisma.user.update({ where: { id: me.id }, data: { avatarKey: key } });
  if (old.avatarKey) await deleteStoredFile(old.avatarKey);
  return ok({ updated: true, version: Date.now() });
});
