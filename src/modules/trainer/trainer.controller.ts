import { createTrainer, editTrainer } from "~/modules/admin/admin.service";
import type { adminTrainerSchema, trainerAdminSchema } from "~/modules/admin/admin.validation";
import { resendActivation } from "~/modules/application/application.service";
import { clientIp } from "~/shared/client-ip";
import { bodyOf, controller, created, ok, page, queryOf, userOf } from "~/shared/http";
import { enforceRateLimit } from "~/shared/rate-limit";
import * as trainers from "./trainer.service";
import type { adminTrainerListQuery, trainerCourseSchema, trainerLocationSchema, trainerProfileSchema, trainerSearchSchema } from "./trainer.validation";

export const search = controller(async (req) => page(await trainers.searchTrainers(queryOf<typeof trainerSearchSchema>(req))));

export const getPublic = controller(async (req) => ok(await trainers.getPublicTrainer(req.params.slug!)));

// ───────────────────────── The signed-in trainer ─────────────────────────

const myProfile = (req: Parameters<typeof userOf>[0]) => trainers.getTrainerProfileByUser(userOf(req).id);

export const me = controller(async (req) => ok(await trainers.getMyTrainerProfile(userOf(req).id)));

export const updateMe = controller(async (req) => ok(await trainers.updateTrainerProfile((await myProfile(req)).id, bodyOf<typeof trainerProfileSchema>(req))));

export const setCourse = controller(async (req) => {
  const { courseId, isActive } = bodyOf<typeof trainerCourseSchema>(req);
  return ok(await trainers.upsertTrainerCourse((await myProfile(req)).id, courseId, isActive));
});

export const addLocation = controller(async (req) => {
  const { areaId, meetingPoint } = bodyOf<typeof trainerLocationSchema>(req);
  return created(await trainers.addTrainerLocation((await myProfile(req)).id, areaId, meetingPoint));
});

export const removeLocation = controller(async (req) => {
  await trainers.removeTrainerLocation((await myProfile(req)).id, req.params.id!);
  return ok({ removed: true });
});

// ───────────────────────── For administrators ─────────────────────────

export const list = controller(async (req) => page(await trainers.listTrainers(queryOf<typeof adminTrainerListQuery>(req))));

/** Adds a trainer without an application and emails them an activation link. */
export const create = controller(async (req) => created(await createTrainer(userOf(req), bodyOf<typeof adminTrainerSchema>(req), clientIp(req))));

export const setStatus = controller(async (req) => {
  await trainers.setTrainerStatus(userOf(req), req.params.id!, bodyOf<typeof trainerAdminSchema>(req), clientIp(req));
  return ok({ updated: true });
});

export const update = controller(async (req) => {
  await editTrainer(userOf(req), req.params.id!, bodyOf<typeof adminTrainerSchema>(req), clientIp(req));
  return ok({ updated: true });
});

/** Emails the trainer a new one-time activation link. The link is never shown to the admin. */
export const sendActivation = controller(async (req) => {
  await enforceRateLimit(`activation:${req.params.id}`, 5, 60 * 60);
  await resendActivation(userOf(req), req.params.id!);
  return ok({ sent: true });
});
