import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./review.controller";
import { moderateReviewSchema, reportReviewSchema, reviewListQuery, reviewSchema } from "./review.validation";

export const reviewRoutes = Router();

reviewRoutes.post("/reviews", requireAuth("USER"), validate({ body: reviewSchema }), c.create);
reviewRoutes.post("/reviews/:id/report", requireAuth("TRAINER"), validate({ body: reportReviewSchema }), c.report);

reviewRoutes.get("/admin/reviews", requireAuth("ADMIN"), validate({ query: reviewListQuery }), c.list);
reviewRoutes.patch("/admin/reviews/:id", requireAuth("ADMIN"), validate({ body: moderateReviewSchema }), c.moderate);
