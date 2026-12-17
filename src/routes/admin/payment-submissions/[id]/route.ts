import { handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { submissionReviewSchema } from "~/lib/validations/booking";
import { reviewSubmission } from "~/services/payments";

/** Admin decision on a transaction ID. The only way a student's bKash payment becomes verified. */
export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  await reviewSubmission(admin, params.id, await parseJson(req, submissionReviewSchema));
  return ok({ updated: true });
});
