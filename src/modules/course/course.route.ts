import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { upload } from "~/middlewares/upload.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./course.controller";
import { categorySchema, courseSchema } from "./course.validation";

export const courseRoutes = Router();

courseRoutes.get("/courses", c.catalog);
courseRoutes.get("/courses/:id/image", c.image);

courseRoutes.get("/admin/courses", requireAuth("ADMIN"), c.list);
courseRoutes.post("/admin/courses", requireAuth("ADMIN"), validate({ body: courseSchema }), c.create);
courseRoutes.patch("/admin/courses/:id", requireAuth("ADMIN"), validate({ body: courseSchema }), c.update);
courseRoutes.delete("/admin/courses/:id", requireAuth("ADMIN"), c.remove);
courseRoutes.post("/admin/courses/:id/image", requireAuth("ADMIN"), upload, c.setImage);
courseRoutes.delete("/admin/courses/:id/image", requireAuth("ADMIN"), c.removeImage);

courseRoutes.get("/admin/categories", requireAuth("ADMIN"), c.listCategories);
courseRoutes.post("/admin/categories", requireAuth("ADMIN"), validate({ body: categorySchema }), c.createCategory);
courseRoutes.patch("/admin/categories/:id", requireAuth("ADMIN"), validate({ body: categorySchema }), c.updateCategory);
courseRoutes.delete("/admin/categories/:id", requireAuth("ADMIN"), c.removeCategory);
