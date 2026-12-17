import { created, handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { slugify } from "~/lib/utils";
import { courseSchema } from "~/lib/validations/misc";

export const GET = handler(async () => {
  await requireUser(["ADMIN"]);
  return ok(await prisma.course.findMany({ where: { deletedAt: null }, include: { category: true, _count: { select: { trainerCourses: true, bookings: true } } }, orderBy: { createdAt: "desc" } }));
});

export const POST = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, courseSchema);
  let slug = slugify(input.title);
  if (await prisma.course.findUnique({ where: { slug } })) slug = `${slug}-${Date.now().toString(36)}`;
  const perSession = Math.round(input.price / input.totalSessions);
  const c = await prisma.course.create({ data: { ...input, slug, minPricePerSession: perSession, maxPricePerSession: perSession } });
  await audit({ actorId: admin.id, action: "COURSE_CREATED", targetType: "Course", targetId: c.id, metadata: { title: c.title, price: input.price } });
  return created(c);
});
