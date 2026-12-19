import { bodyOf, controller, created, ok, page, queryOf, userOf } from "~/shared/http";
import * as reviews from "./review.service";
import type { moderateReviewSchema, reportReviewSchema, reviewListQuery, reviewSchema } from "./review.validation";

export const create = controller(async (req) => created(await reviews.createReview(userOf(req), bodyOf<typeof reviewSchema>(req))));

export const report = controller(async (req) => {
  await reviews.reportReview(userOf(req), req.params.id!, bodyOf<typeof reportReviewSchema>(req).reason);
  return ok({ reported: true });
});

export const list = controller(async (req) => page(await reviews.listReviews(queryOf<typeof reviewListQuery>(req))));

export const moderate = controller(async (req) => {
  const { status, note } = bodyOf<typeof moderateReviewSchema>(req);
  await reviews.moderateReview(userOf(req), req.params.id!, status, note);
  return ok({ updated: true });
});
