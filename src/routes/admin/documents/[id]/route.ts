import { handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { documentReviewSchema } from "~/lib/validations/trainer";
import { reviewDocument } from "~/services/applications";

export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const { status, note } = await parseJson(req, documentReviewSchema);
  await reviewDocument(admin, params.id, status, note);
  return ok({ updated: true });
});
