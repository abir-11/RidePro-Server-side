import { handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { notFound } from "~/lib/errors";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { courseSchema } from "~/lib/validations/misc";

export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, courseSchema);
  const c = await prisma.course.findFirst({ where: { id: params.id, deletedAt: null } });
  if (!c) throw notFound("Course not found.");
  const perSession = Math.round(input.price / input.totalSessions);
  const updated = await prisma.course.update({ where: { id: c.id }, data: { ...input, minPricePerSession: perSession, maxPricePerSession: perSession } });
  await audit({ actorId: admin.id, action: input.status === "ARCHIVED" && c.status !== "ARCHIVED" ? "COURSE_ARCHIVED" : "COURSE_UPDATED", targetType: "Course", targetId: c.id, metadata: { title: input.title, priceFrom: Number(c.price), priceTo: input.price } });
  return ok(updated);
});

/** Soft delete: archives the course and hides it everywhere. Booking history is kept. */
export const DELETE = handler<{ id: string }>(async (_req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const c = await prisma.course.findFirst({ where: { id: params.id, deletedAt: null } });
  if (!c) throw notFound("Course not found.");
  await prisma.course.update({ where: { id: c.id }, data: { deletedAt: new Date(), status: "ARCHIVED" } });
  await audit({ actorId: admin.id, action: "COURSE_ARCHIVED", targetType: "Course", targetId: c.id, metadata: { deleted: true } });
  return ok({ deleted: true });
});
