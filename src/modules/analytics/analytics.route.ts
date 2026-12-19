import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import * as c from "./analytics.controller";

export const analyticsRoutes = Router();

analyticsRoutes.get("/analytics", requireAuth(), c.overview);
