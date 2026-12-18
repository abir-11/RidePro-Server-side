import { handler, ok } from "~/lib/api";
import { audit } from "~/lib/audit";
import { requireUser } from "~/lib/session";
import { kickEmails, retryEmail } from "~/services/mailer";

/** Tries a failed or unsent email again. */
export const POST = handler<{ id: string }>(async (_req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  await retryEmail(params.id);
  await audit({ actorId: admin.id, action: "EMAIL_RETRIED", targetType: "EmailDelivery", targetId: params.id });
  await kickEmails();
  return ok({ queued: true });
});
