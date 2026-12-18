import { handler, ok } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { resendActivation } from "~/services/applications";

/** Emails the trainer a new one-time activation link. The link is never shown to the admin. */
export const POST = handler<{ id: string }>(async (_req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  await enforceRateLimit(`activation:${params.id}`, 5, 60 * 60);
  await resendActivation(admin, params.id);
  return ok({ sent: true });
});
