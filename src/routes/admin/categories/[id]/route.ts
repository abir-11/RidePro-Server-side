import { handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { prisma } from "~/lib/prisma";
import { conflict, notFound } from "~/lib/errors";
import { requireUser } from "~/lib/session";
import { slugify } from "~/lib/utils";
import { categorySchema } from "~/lib/validations/misc";

export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, categorySchema);
  const c = await prisma.courseCategory.update({ where: { id: params.id }, data: { ...input, slug: slugify(input.name) } });
  await audit({ actorId: admin.id, action: "CATEGORY_CHANGED", targetType: "CourseCategory", targetId: c.id, metadata: { updated: c.name, status: c.status } });
  return ok(c);
});

/** Only empty categories can be deleted. Archive the others instead. */
export const DELETE = handler<{ id: string }>(async (_req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const c = await prisma.courseCategory.findUnique({ where: { id: params.id }, include: { _count: { select: { courses: true, bikes: true } } } });
  if (!c) throw notFound("Category not found.");
  if (c._count.courses || c._count.bikes) throw conflict("This category still has courses or bikes, including deleted ones. Archive it instead.");
  await prisma.courseCategory.delete({ where: { id: c.id } });
  await audit({ actorId: admin.id, action: "CATEGORY_DELETED", targetType: "CourseCategory", targetId: c.id, metadata: { name: c.name } });
  return ok({ deleted: true });
});
