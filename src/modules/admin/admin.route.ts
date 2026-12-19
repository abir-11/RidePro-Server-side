import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./admin.controller";
import { auditLogQuery } from "./admin.validation";

/** Tools that belong to no single module. Each module has its own /admin routes next to its public ones. */
export const adminRoutes = Router();

adminRoutes.get("/admin/audit-logs", requireAuth("ADMIN"), validate({ query: auditLogQuery }), c.auditLogs);
adminRoutes.get("/admin/exports/:name", requireAuth("ADMIN"), c.exportList);
