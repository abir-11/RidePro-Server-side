import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import * as c from "./system.controller";

export const systemRoutes = Router();

systemRoutes.get("/admin/system", requireAuth("ADMIN"), c.status);
systemRoutes.post("/admin/system", requireAuth("ADMIN"), c.retryJobs);

/** Called by monitors and schedulers, not by a browser. */
export const publicSystemRoutes = Router();

publicSystemRoutes.get("/", c.info);
publicSystemRoutes.get("/api", c.info);
publicSystemRoutes.get("/health", c.live);
publicSystemRoutes.get("/api/health", c.health);
publicSystemRoutes.get("/api/cron/reminders", c.cron);
publicSystemRoutes.post("/api/cron/reminders", c.cron);
