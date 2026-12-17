import { created, handler, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { reviewSchema } from "~/lib/validations/misc";
import { createReview } from "~/services/reviews";

export const POST = handler(async (req) => {
  const me = await requireUser(["USER"]);
  const input = await parseJson(req, reviewSchema);
  return created(await createReview(me, input));
});
