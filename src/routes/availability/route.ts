import { handler, ok, parseQuery } from "~/lib/api";
import { slotsQuerySchema } from "~/lib/validations/booking";
import { getCourseSlots } from "~/services/availability";

/** Public: times a course can be requested in an area on a date. Never says which trainers are free. */
export const GET = handler(async (req) => {
  const { courseId, areaId, date } = parseQuery(req, slotsQuerySchema);
  const slots = await getCourseSlots(courseId, areaId, date);
  return ok(slots.map(({ startMinute, endMinute, startAt, endAt, available }) => ({ startMinute, endMinute, startAt, endAt, available })));
});
