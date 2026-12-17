import { handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { paymentUpdateSchema } from "~/lib/validations/misc";
import { updatePayment } from "~/services/payments";

export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, paymentUpdateSchema);
  await updatePayment(admin, params.id, input);
  return ok({ updated: true });
});
