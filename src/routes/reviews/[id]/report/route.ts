import { handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { reportReviewSchema } from "~/lib/validations/misc";
import { reportReview } from "~/services/reviews";

export const POST = handler<{ id: string }>(async (req, { params }) => {
  const me = await requireUser(["TRAINER"]);
  const { reason } = await parseJson(req, reportReviewSchema);
  await reportReview(me, params.id, reason);
  return ok({ reported: true });
});
