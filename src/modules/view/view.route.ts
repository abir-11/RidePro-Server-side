import { Router } from "express";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./view.controller";
import { viewQuerySchema } from "./view.validation";

/** GET /api/views/:name, one endpoint for each website screen. */
export const viewRoutes = Router();

viewRoutes.get("/views/:name", c.checkAccess, validate({ query: viewQuerySchema }), c.load);
