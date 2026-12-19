import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { limitByUser } from "~/middlewares/rate-limit.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./train.controller";
import { adminBookingQuery, bookingActionSchema, bookingListQuery, createBookingSchema } from "./train.validation";

/** Training requests and bookings. */
export const trainRoutes = Router();

trainRoutes.get("/bookings", requireAuth("USER", "TRAINER"), validate({ query: bookingListQuery }), c.listMine);
trainRoutes.post("/bookings", requireAuth(), limitByUser("booking", 20, 60 * 60), validate({ body: createBookingSchema }), c.create);
trainRoutes.get("/bookings/:id", requireAuth(), c.get);
trainRoutes.patch("/bookings/:id", requireAuth(), limitByUser("booking-action", 120, 60 * 60), validate({ body: bookingActionSchema }), c.act);

trainRoutes.get("/admin/bookings", requireAuth("ADMIN"), validate({ query: adminBookingQuery }), c.listAll);
