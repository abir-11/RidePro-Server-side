import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { validate } from "~/middlewares/validate.middleware";
import { adminTrainerSchema, trainerAdminSchema } from "~/modules/admin/admin.validation";
import * as c from "./trainer.controller";
import { adminTrainerListQuery, trainerCourseSchema, trainerLocationSchema, trainerProfileSchema, trainerSearchSchema } from "./trainer.validation";

export const trainerRoutes = Router();

// "me" comes before ":slug", which would match it too.
trainerRoutes.get("/trainers/me", requireAuth("TRAINER"), c.me);
trainerRoutes.patch("/trainers/me", requireAuth("TRAINER"), validate({ body: trainerProfileSchema }), c.updateMe);
trainerRoutes.post("/trainers/me/courses", requireAuth("TRAINER"), validate({ body: trainerCourseSchema }), c.setCourse);
trainerRoutes.post("/trainers/me/locations", requireAuth("TRAINER"), validate({ body: trainerLocationSchema }), c.addLocation);
trainerRoutes.delete("/trainers/me/locations/:id", requireAuth("TRAINER"), c.removeLocation);

trainerRoutes.get("/trainers", validate({ query: trainerSearchSchema }), c.search);
trainerRoutes.get("/trainers/:slug", c.getPublic);

trainerRoutes.get("/admin/trainers", requireAuth("ADMIN"), validate({ query: adminTrainerListQuery }), c.list);
trainerRoutes.post("/admin/trainers", requireAuth("ADMIN"), validate({ body: adminTrainerSchema }), c.create);
trainerRoutes.patch("/admin/trainers/:id", requireAuth("ADMIN"), validate({ body: trainerAdminSchema }), c.setStatus);
trainerRoutes.put("/admin/trainers/:id", requireAuth("ADMIN"), validate({ body: adminTrainerSchema }), c.update);
trainerRoutes.post("/admin/trainers/:id/activation", requireAuth("ADMIN"), c.sendActivation);
