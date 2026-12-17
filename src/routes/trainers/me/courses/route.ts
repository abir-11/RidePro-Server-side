import { handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { trainerCourseSchema } from "~/lib/validations/trainer";
import { getTrainerProfileByUser, upsertTrainerCourse } from "~/services/trainers";

export const POST = handler(async (req) => {
  const me = await requireUser(["TRAINER"]);
  const t = await getTrainerProfileByUser(me.id);
  const { courseId, isActive } = await parseJson(req, trainerCourseSchema);
  return ok(await upsertTrainerCourse(t.id, courseId, isActive));
});
