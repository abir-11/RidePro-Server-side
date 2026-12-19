import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./notification.controller";
import { announcementSchema, deleteNotificationsSchema, markReadSchema, notificationListQuery } from "./notification.validation";

export const notificationRoutes = Router();

notificationRoutes.get("/notifications", requireAuth(), validate({ query: notificationListQuery }), c.list);
notificationRoutes.delete("/notifications", requireAuth(), validate({ body: deleteNotificationsSchema }), c.remove);
notificationRoutes.post("/notifications/read", requireAuth(), validate({ body: markReadSchema }), c.markRead);

notificationRoutes.get("/admin/announcements", requireAuth("ADMIN"), c.listAnnouncements);
notificationRoutes.post("/admin/announcements", requireAuth("ADMIN"), validate({ body: announcementSchema }), c.announce);
notificationRoutes.delete("/admin/announcements/:id", requireAuth("ADMIN"), c.deleteAnnouncement);
