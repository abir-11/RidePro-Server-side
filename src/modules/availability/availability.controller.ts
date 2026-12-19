import { getTrainerProfileByUser } from "~/modules/trainer/trainer.service";
import { clientIp } from "~/shared/client-ip";
import { bodyOf, controller, created, ok, queryOf, userOf } from "~/shared/http";
import * as availability from "./availability.service";
import type { availabilityReplaceSchema, courseAreasQuerySchema, courseTrainersQuerySchema, slotDatesQuerySchema, slotOverrideSchema, slotsQuerySchema } from "./availability.validation";

/** Times a course can be requested in an area on a date. For a chosen trainer and bike if given. */
export const slots = controller(async (req) => {
  const { courseId, areaId, date, trainerId, bikeId } = queryOf<typeof slotsQuerySchema>(req);
  const all = await availability.getCourseSlots(courseId, areaId, date, undefined, undefined, { trainerId, bikeId });
  return ok(all.map(({ startMinute, endMinute, startAt, endAt, available }) => ({ startMinute, endMinute, startAt, endAt, available })));
});

/** Dates with at least one free time for a course in an area. */
export const dates = controller(async (req) => {
  const { courseId, areaId, trainerId, bikeId } = queryOf<typeof slotDatesQuerySchema>(req);
  return ok(await availability.getCourseDates(courseId, areaId, { trainerId, bikeId }));
});

/** Areas where a course is currently taught. */
export const areas = controller(async (req) => ok(await availability.getCourseAreas(queryOf<typeof courseAreasQuerySchema>(req).courseId)));

/** Trainers a student can ask for when booking a course in an area. */
export const trainers = controller(async (req) => {
  const { courseId, areaId } = queryOf<typeof courseTrainersQuerySchema>(req);
  return ok(await availability.getCourseTrainers(courseId, areaId));
});

// ───────────────────────── The signed-in trainer ─────────────────────────

const myTrainerId = async (req: Parameters<typeof userOf>[0]) => (await getTrainerProfileByUser(userOf(req).id)).id;

export const mine = controller(async (req) => ok(await availability.getMySchedule(await myTrainerId(req))));

export const replaceMine = controller(async (req) => {
  const { rules } = bodyOf<typeof availabilityReplaceSchema>(req);
  await availability.replaceSchedule(await myTrainerId(req), rules);
  return ok({ saved: rules.length });
});

export const addOverride = controller(async (req) => created(await availability.addOverride(await myTrainerId(req), bodyOf<typeof slotOverrideSchema>(req))));

export const removeOverride = controller(async (req) => {
  await availability.removeOverride(await myTrainerId(req), req.params.id!);
  return ok({ removed: true });
});

export const adminReplace = controller(async (req) => {
  const { rules } = bodyOf<typeof availabilityReplaceSchema>(req);
  await availability.adminReplaceSchedule(userOf(req), req.params.id!, rules, clientIp(req));
  return ok({ saved: rules.length });
});
