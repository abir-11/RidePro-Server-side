import { handler, ok, parseQuery } from "~/lib/api";
import { slotsQuerySchema } from "~/lib/validations/booking";
import { getCourseSlots } from "~/services/availability";

/** Public: times a course can be requested in an area on a date. For a chosen trainer and bike if given. */
export const GET = handler(async (req) => {
  const { courseId, areaId, date, trainerId, bikeId } = parseQuery(req, slotsQuerySchema);
  const slots = await getCourseSlots(courseId, areaId, date, undefined, undefined, { trainerId, bikeId });
  return ok(slots.map(({ startMinute, endMinute, startAt, endAt, available }) => ({ startMinute, endMinute, startAt, endAt, available })));
});
