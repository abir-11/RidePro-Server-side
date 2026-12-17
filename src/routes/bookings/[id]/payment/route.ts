import { created, handler, ok, parseJson } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { paymentSubmissionSchema } from "~/lib/validations/booking";
import { getPaymentForStudent, submitPayment } from "~/services/payments";

export const GET = handler<{ id: string }>(async (_req, { params }) => ok(await getPaymentForStudent(await requireUser(["USER"]), params.id)));

/** The student sends a bKash transaction ID. It waits for an admin to verify it. */
export const POST = handler<{ id: string }>(async (req, { params }) => {
  const me = await requireUser(["USER"]);
  await enforceRateLimit(`payment:${me.id}`, 10, 60 * 60);
  await submitPayment(me, params.id, await parseJson(req, paymentSubmissionSchema));
  return created(await getPaymentForStudent(me, params.id));
});
