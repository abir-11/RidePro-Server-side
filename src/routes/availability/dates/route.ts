import { handler, ok, parseQuery } from "~/lib/api";
import { slotDatesQuerySchema } from "~/lib/validations/booking";
import { getCourseDates } from "~/services/availability";

/** Public: dates with at least one free time for a course in an area. */
export const GET = handler(async (req) => {
  const { courseId, areaId, trainerId, bikeId } = parseQuery(req, slotDatesQuerySchema);
  return ok(await getCourseDates(courseId, areaId, { trainerId, bikeId }));
});
