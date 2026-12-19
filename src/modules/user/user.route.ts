import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { limitByUser } from "~/middlewares/rate-limit.middleware";
import { upload } from "~/middlewares/upload.middleware";
import { validate } from "~/middlewares/validate.middleware";
import { adminUserSchema, userStatusSchema } from "~/modules/admin/admin.validation";
import * as c from "./user.controller";
import { profileSchema, settingsSchema, userActionSchema, userListQuery } from "./user.validation";

export const userRoutes = Router();

userRoutes.get("/users/me", requireAuth(), c.me);
userRoutes.patch("/users/me", requireAuth(), validate({ body: profileSchema }), c.updateMe);
userRoutes.patch("/users/me/settings", requireAuth(), validate({ body: settingsSchema }), c.updateSettings);
userRoutes.post("/users/me/avatar", requireAuth(), limitByUser("avatar", 10, 60 * 60), upload, c.uploadAvatar);
userRoutes.get("/users/:id/avatar", c.avatar);

userRoutes.get("/admin/users", requireAuth("ADMIN"), validate({ query: userListQuery }), c.list);
userRoutes.post("/admin/users", requireAuth("ADMIN"), validate({ body: adminUserSchema }), c.create);
userRoutes.get("/admin/users/:id", requireAuth("ADMIN"), c.get);
userRoutes.patch("/admin/users/:id", requireAuth("ADMIN"), validate({ body: userStatusSchema }), c.setStatus);
userRoutes.put("/admin/users/:id", requireAuth("ADMIN"), validate({ body: adminUserSchema }), c.update);
userRoutes.delete("/admin/users/:id", requireAuth("ADMIN"), c.close);
userRoutes.post("/admin/users/:id", requireAuth("ADMIN"), validate({ body: userActionSchema }), c.act);
