import { bodyOf, controller, created, ok, page, queryOf, userOf } from "~/shared/http";
import * as train from "./train.service";
import type { adminBookingQuery, bookingActionSchema, bookingListQuery, createBookingSchema } from "./train.validation";

export const listMine = controller(async (req) => page(await train.listMyBookings(userOf(req), queryOf<typeof bookingListQuery>(req))));

export const create = controller(async (req) => created(await train.createBooking(userOf(req), bodyOf<typeof createBookingSchema>(req))));

export const get = controller(async (req) => ok(await train.getBookingForActor(userOf(req), req.params.id!)));

export const act = controller(async (req) => {
  await train.runBookingAction(userOf(req), req.params.id!, bodyOf<typeof bookingActionSchema>(req));
  return ok(await train.getBookingForActor(userOf(req), req.params.id!));
});

export const listAll = controller(async (req) => {
  const f = queryOf<typeof adminBookingQuery>(req);
  return page(await train.listBookings(train.adminBookingWhere(f), "ADMIN", f.page, f.pageSize));
});
