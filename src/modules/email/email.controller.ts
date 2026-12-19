import { controller, ok, userOf } from "~/shared/http";
import { retryDelivery } from "./email.service";

/** Tries a failed or unsent email again. */
export const retry = controller(async (req) => {
  await retryDelivery(userOf(req), req.params.id!);
  return ok({ queued: true });
});
