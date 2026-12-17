import { handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { moderateReviewSchema } from "~/lib/validations/misc";
import { moderateReview } from "~/services/reviews";

export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const { status, note } = await parseJson(req, moderateReviewSchema);
  await moderateReview(admin, params.id, status, note);
  return ok({ updated: true });
});
