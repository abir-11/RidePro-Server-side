import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import * as c from "./email.controller";

export const emailRoutes = Router();

emailRoutes.post("/admin/emails/:id", requireAuth("ADMIN"), c.retry);
