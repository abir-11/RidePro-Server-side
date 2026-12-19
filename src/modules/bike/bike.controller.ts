import { bodyOf, controller, created, fileOf, ok, queryOf, userOf } from "~/shared/http";
import { publicImage, validateUpload } from "~/shared/storage";
import * as bikes from "./bike.service";
import type { bikeListQuery, bikeSchema } from "./bike.validation";

export const listPublic = controller(async () => ok(await bikes.getPublicBikes()));

/** One bike by its slug, with its courses and trainers. */
export const getPublic = controller(async (req) => ok(await bikes.getPublicBike(req.params.id!)));

/** Bike photos are public marketing images. */
export const image = controller(async (req) => publicImage(await bikes.getBikeImageKey(req.params.id!), "bike-images", "public, max-age=86400"));

// ───────────────────────── For administrators ─────────────────────────

export const list = controller(async (req) => {
  const { items, ...meta } = await bikes.adminListBikes(queryOf<typeof bikeListQuery>(req));
  return ok(items, meta);
});

export const create = controller(async (req) => created(await bikes.createBike(userOf(req), bodyOf<typeof bikeSchema>(req))));

export const update = controller(async (req) => ok(await bikes.updateBike(userOf(req), req.params.id!, bodyOf<typeof bikeSchema>(req))));

/** Soft delete. Refused while open bookings use the bike. */
export const remove = controller(async (req) => {
  await bikes.deleteBike(userOf(req), req.params.id!);
  return ok({ deleted: true });
});

export const restore = controller(async (req) => {
  await bikes.restoreBike(userOf(req), req.params.id!);
  return ok({ restored: true });
});

export const setImage = controller(async (req) => {
  await bikes.setBikeImage(userOf(req), req.params.id!, await validateUpload(fileOf(req), "image", 4 * 1024 * 1024));
  return ok({ updated: true });
});

export const removeImage = controller(async (req) => {
  await bikes.setBikeImage(userOf(req), req.params.id!, null);
  return ok({ removed: true });
});
