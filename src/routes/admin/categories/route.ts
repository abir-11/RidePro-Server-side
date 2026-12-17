import { created, handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { slugify } from "~/lib/utils";
import { categorySchema } from "~/lib/validations/misc";

export const GET = handler(async () => {
  await requireUser(["ADMIN"]);
  return ok(await prisma.courseCategory.findMany({ orderBy: { sortOrder: "asc" }, include: { _count: { select: { courses: true } } } }));
});

export const POST = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, categorySchema);
  const c = await prisma.courseCategory.create({ data: { ...input, slug: slugify(input.name) } });
  await audit({ actorId: admin.id, action: "CATEGORY_CHANGED", targetType: "CourseCategory", targetId: c.id, metadata: { created: c.name } });
  return created(c);
});
