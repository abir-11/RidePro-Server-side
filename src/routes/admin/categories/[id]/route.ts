import { handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { prisma } from "~/lib/prisma";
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
