import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { validate } from "~/middlewares/validate.middleware";
import { applicationSettingsSchema } from "~/modules/application/application.validation";
import * as c from "./settings.controller";
import { messagingSettingsSchema, platformSettingsSchema } from "./settings.validation";

export const settingsRoutes = Router();

settingsRoutes.get("/admin/settings", requireAuth("ADMIN"), c.getPlatform);
settingsRoutes.put("/admin/settings", requireAuth("ADMIN"), validate({ body: platformSettingsSchema }), c.updatePlatform);
settingsRoutes.put("/admin/messaging-settings", requireAuth("ADMIN"), validate({ body: messagingSettingsSchema }), c.updateMessaging);
settingsRoutes.get("/admin/application-settings", requireAuth("ADMIN"), c.getApplication);
settingsRoutes.put("/admin/application-settings", requireAuth("ADMIN"), validate({ body: applicationSettingsSchema }), c.updateApplication);
