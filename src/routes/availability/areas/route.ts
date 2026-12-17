import { z } from "zod";
import { handler, ok, parseQuery } from "~/lib/api";
import { id } from "~/lib/validations/common";
import { getCourseAreas } from "~/services/availability";

/** Public: areas where a course is currently taught. */
export const GET = handler(async (req) => ok(await getCourseAreas(parseQuery(req, z.object({ courseId: id })).courseId)));
