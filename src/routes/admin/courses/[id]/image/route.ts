import { handler, ok } from "~/lib/api";
import { audit } from "~/lib/audit";
import { badRequest, notFound } from "~/lib/errors";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { deleteStoredFile, saveFile, validateUpload } from "~/lib/storage";

export const POST = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const c = await prisma.course.findFirst({ where: { id: params.id, deletedAt: null }, select: { id: true, imageKey: true } });
  if (!c) throw notFound("Course not found.");
  const file = (await req.formData()).get("file");
  if (!(file instanceof File)) throw badRequest("Choose an image to upload.");
  const key = await saveFile("course-images", await validateUpload(file, "image", 4 * 1024 * 1024));
  await prisma.course.update({ where: { id: c.id }, data: { imageKey: key } });
  if (c.imageKey) await deleteStoredFile(c.imageKey);
  await audit({ actorId: admin.id, action: "COURSE_UPDATED", targetType: "Course", targetId: c.id, metadata: { image: "replaced" } });
  return ok({ updated: true });
});

export const DELETE = handler<{ id: string }>(async (_req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const c = await prisma.course.findFirst({ where: { id: params.id, deletedAt: null }, select: { id: true, imageKey: true } });
  if (!c?.imageKey) throw notFound("This course has no image.");
  await prisma.course.update({ where: { id: c.id }, data: { imageKey: null } });
  await deleteStoredFile(c.imageKey);
  await audit({ actorId: admin.id, action: "COURSE_UPDATED", targetType: "Course", targetId: c.id, metadata: { image: "removed" } });
  return ok({ removed: true });
});
