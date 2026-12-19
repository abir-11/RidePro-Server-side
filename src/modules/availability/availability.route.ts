import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./availability.controller";
import { availabilityReplaceSchema, courseAreasQuerySchema, courseTrainersQuerySchema, slotDatesQuerySchema, slotOverrideSchema, slotsQuerySchema } from "./availability.validation";

export const availabilityRoutes = Router();

availabilityRoutes.get("/availability", validate({ query: slotsQuerySchema }), c.slots);
availabilityRoutes.get("/availability/dates", validate({ query: slotDatesQuerySchema }), c.dates);
availabilityRoutes.get("/availability/areas", validate({ query: courseAreasQuerySchema }), c.areas);
availabilityRoutes.get("/availability/trainers", validate({ query: courseTrainersQuerySchema }), c.trainers);

availabilityRoutes.get("/availability/me", requireAuth("TRAINER"), c.mine);
availabilityRoutes.put("/availability/me", requireAuth("TRAINER"), validate({ body: availabilityReplaceSchema }), c.replaceMine);
availabilityRoutes.post("/availability/me/overrides", requireAuth("TRAINER"), validate({ body: slotOverrideSchema }), c.addOverride);
availabilityRoutes.delete("/availability/me/overrides/:id", requireAuth("TRAINER"), c.removeOverride);

availabilityRoutes.put("/admin/trainers/:id/availability", requireAuth("ADMIN"), validate({ body: availabilityReplaceSchema }), c.adminReplace);
