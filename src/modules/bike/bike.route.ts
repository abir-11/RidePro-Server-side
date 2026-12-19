import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { upload } from "~/middlewares/upload.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./bike.controller";
import { bikeActionSchema, bikeListQuery, bikeSchema } from "./bike.validation";

export const bikeRoutes = Router();

bikeRoutes.get("/bikes", c.listPublic);
bikeRoutes.get("/bikes/:id", c.getPublic);
bikeRoutes.get("/bikes/:id/image", c.image);

bikeRoutes.get("/admin/bikes", requireAuth("ADMIN"), validate({ query: bikeListQuery }), c.list);
bikeRoutes.post("/admin/bikes", requireAuth("ADMIN"), validate({ body: bikeSchema }), c.create);
bikeRoutes.patch("/admin/bikes/:id", requireAuth("ADMIN"), validate({ body: bikeSchema }), c.update);
bikeRoutes.delete("/admin/bikes/:id", requireAuth("ADMIN"), c.remove);
bikeRoutes.post("/admin/bikes/:id", requireAuth("ADMIN"), validate({ body: bikeActionSchema }), c.restore);
bikeRoutes.post("/admin/bikes/:id/image", requireAuth("ADMIN"), upload, c.setImage);
bikeRoutes.delete("/admin/bikes/:id/image", requireAuth("ADMIN"), c.removeImage);
