import { handler, ok, parseQuery } from "~/lib/api";
import { courseTrainersQuerySchema } from "~/lib/validations/booking";
import { getCourseTrainers } from "~/services/availability";

/** Public: trainers a student can ask for when booking a course in an area. */
export const GET = handler(async (req) => {
  const { courseId, areaId } = parseQuery(req, courseTrainersQuerySchema);
  return ok(await getCourseTrainers(courseId, areaId));
});
