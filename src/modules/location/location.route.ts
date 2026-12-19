import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./location.controller";
import { locationSchema, locationUpdateSchema } from "./location.validation";

export const locationRoutes = Router();

locationRoutes.get("/locations", c.tree);

locationRoutes.post("/admin/locations", requireAuth("ADMIN"), validate({ body: locationSchema }), c.create);
locationRoutes.patch("/admin/locations/:level/:id", requireAuth("ADMIN"), validate({ body: locationUpdateSchema }), c.update);
