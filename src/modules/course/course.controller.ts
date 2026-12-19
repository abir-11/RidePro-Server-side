import { bodyOf, controller, created, fileOf, ok, userOf } from "~/shared/http";
import { publicImage, validateUpload } from "~/shared/storage";
import * as courses from "./course.service";
import type { categorySchema, courseSchema } from "./course.validation";

export const catalog = controller(async () => ok(await courses.getCourseCatalog()));

/** Course photos are public marketing images. */
export const image = controller(async (req) => publicImage(await courses.getCourseImageKey(req.params.id!), "course-images", "public, max-age=86400"));

// ───────────────────────── For administrators ─────────────────────────

export const list = controller(async () => ok(await courses.listCourses()));

export const create = controller(async (req) => created(await courses.createCourse(userOf(req), bodyOf<typeof courseSchema>(req))));

export const update = controller(async (req) => ok(await courses.updateCourse(userOf(req), req.params.id!, bodyOf<typeof courseSchema>(req))));

export const remove = controller(async (req) => {
  await courses.deleteCourse(userOf(req), req.params.id!);
  return ok({ deleted: true });
});

export const setImage = controller(async (req) => {
  await courses.setCourseImage(userOf(req), req.params.id!, await validateUpload(fileOf(req), "image", 4 * 1024 * 1024));
  return ok({ updated: true });
});

export const removeImage = controller(async (req) => {
  await courses.setCourseImage(userOf(req), req.params.id!, null);
  return ok({ removed: true });
});

export const listCategories = controller(async () => ok(await courses.listCategories()));

export const createCategory = controller(async (req) => created(await courses.createCategory(userOf(req), bodyOf<typeof categorySchema>(req))));

export const updateCategory = controller(async (req) => ok(await courses.updateCategory(userOf(req), req.params.id!, bodyOf<typeof categorySchema>(req))));

export const removeCategory = controller(async (req) => {
  await courses.deleteCategory(userOf(req), req.params.id!);
  return ok({ deleted: true });
});
