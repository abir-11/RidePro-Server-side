import type { z } from "zod";
import { prisma } from "~/config/database";
import { env } from "~/config/env";
import type { SessionUser } from "~/modules/auth/auth.model";
import { audit } from "~/shared/audit";
import { cached } from "~/shared/cache";
import { conflict, notFound } from "~/shared/errors";
import { deleteStoredFile, saveFile, type ValidatedFile } from "~/shared/storage";
import { slugify, toNumber } from "~/shared/utils";
import type { categorySchema, courseSchema } from "./course.validation";

/** Course images are served by a public endpoint; the storage key itself never leaves the server. */
export const courseImageUrl = (c: { id: string; imageKey: string | null; updatedAt: Date }) => (c.imageKey ? `/api/courses/${c.id}/image?v=${c.updatedAt.getTime()}` : null);

export const getCourseCatalog = () => cached("catalog", env.cacheTtl, ["CourseCategory", "Course"], loadCourseCatalog);

async function loadCourseCatalog() {
  const categories = await prisma.courseCategory.findMany({
    where: { status: "ACTIVE" },
    orderBy: { sortOrder: "asc" },
    select: {
      id: true,
      name: true,
      slug: true,
      vehicleType: true,
      description: true,
      courses: {
        where: { status: "ACTIVE", deletedAt: null },
        orderBy: [{ isFeatured: "desc" }, { sortOrder: "asc" }, { price: "asc" }, { title: "asc" }],
        select: { id: true, title: true, slug: true, summary: true, description: true, level: true, totalSessions: true, sessionMinutes: true, price: true, isFeatured: true, sortOrder: true, imageKey: true, updatedAt: true, highlights: true },
      },
    },
  });
  return categories.map((c) => ({ ...c, courses: c.courses.map(({ imageKey, updatedAt, ...co }) => ({ ...co, price: toNumber(co.price), imageUrl: courseImageUrl({ id: co.id, imageKey, updatedAt }) })) }));
}

export type CourseCatalog = Awaited<ReturnType<typeof getCourseCatalog>>;

export async function getCourseImageKey(id: string) {
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return null;
  return (await cached(`course-image:${id}`, 120, ["Course"], () => prisma.course.findFirst({ where: { id, deletedAt: null }, select: { imageKey: true } })))?.imageKey;
}

// ───────────────────────── For administrators ─────────────────────────

type CourseInput = z.output<typeof courseSchema>;

async function findCourse(id: string) {
  const c = await prisma.course.findFirst({ where: { id, deletedAt: null } });
  if (!c) throw notFound("Course not found.");
  return c;
}

const perSession = (input: CourseInput) => {
  const price = Math.round(input.price / input.totalSessions);
  return { minPricePerSession: price, maxPricePerSession: price };
};

export const listCourses = () => prisma.course.findMany({ where: { deletedAt: null }, include: { category: true, _count: { select: { trainerCourses: true, bookings: true } } }, orderBy: { createdAt: "desc" } });

export async function createCourse(admin: SessionUser, input: CourseInput) {
  let slug = slugify(input.title);
  if (await prisma.course.findUnique({ where: { slug } })) slug = `${slug}-${Date.now().toString(36)}`;
  const c = await prisma.course.create({ data: { ...input, slug, ...perSession(input) } });
  await audit({ actorId: admin.id, action: "COURSE_CREATED", targetType: "Course", targetId: c.id, metadata: { title: c.title, price: input.price } });
  return c;
}

export async function updateCourse(admin: SessionUser, id: string, input: CourseInput) {
  const c = await findCourse(id);
  const updated = await prisma.course.update({ where: { id }, data: { ...input, ...perSession(input) } });
  await audit({ actorId: admin.id, action: input.status === "ARCHIVED" && c.status !== "ARCHIVED" ? "COURSE_ARCHIVED" : "COURSE_UPDATED", targetType: "Course", targetId: id, metadata: { title: input.title, priceFrom: Number(c.price), priceTo: input.price } });
  return updated;
}

/** Soft delete: archives the course and hides it everywhere. Booking history is kept. */
export async function deleteCourse(admin: SessionUser, id: string) {
  await findCourse(id);
  await prisma.course.update({ where: { id }, data: { deletedAt: new Date(), status: "ARCHIVED" } });
  await audit({ actorId: admin.id, action: "COURSE_ARCHIVED", targetType: "Course", targetId: id, metadata: { deleted: true } });
}

export async function setCourseImage(admin: SessionUser, id: string, image: ValidatedFile | null) {
  const c = await findCourse(id);
  if (!image && !c.imageKey) throw notFound("This course has no image.");
  await prisma.course.update({ where: { id }, data: { imageKey: image ? await saveFile("course-images", image) : null } });
  if (c.imageKey) await deleteStoredFile(c.imageKey);
  await audit({ actorId: admin.id, action: "COURSE_UPDATED", targetType: "Course", targetId: id, metadata: { image: image ? "replaced" : "removed" } });
}

export const listCategories = () => prisma.courseCategory.findMany({ orderBy: { sortOrder: "asc" }, include: { _count: { select: { courses: true } } } });

export async function createCategory(admin: SessionUser, input: z.output<typeof categorySchema>) {
  const c = await prisma.courseCategory.create({ data: { ...input, slug: slugify(input.name) } });
  await audit({ actorId: admin.id, action: "CATEGORY_CHANGED", targetType: "CourseCategory", targetId: c.id, metadata: { created: c.name } });
  return c;
}

export async function updateCategory(admin: SessionUser, id: string, input: z.output<typeof categorySchema>) {
  const c = await prisma.courseCategory.update({ where: { id }, data: { ...input, slug: slugify(input.name) } });
  await audit({ actorId: admin.id, action: "CATEGORY_CHANGED", targetType: "CourseCategory", targetId: c.id, metadata: { updated: c.name, status: c.status } });
  return c;
}

/** Only empty categories can be deleted. Archive the others instead. */
export async function deleteCategory(admin: SessionUser, id: string) {
  const c = await prisma.courseCategory.findUnique({ where: { id }, include: { _count: { select: { courses: true, bikes: true } } } });
  if (!c) throw notFound("Category not found.");
  if (c._count.courses || c._count.bikes) throw conflict("This category still has courses or bikes, including deleted ones. Archive it instead.");
  await prisma.courseCategory.delete({ where: { id } });
  await audit({ actorId: admin.id, action: "CATEGORY_DELETED", targetType: "CourseCategory", targetId: id, metadata: { name: c.name } });
}
