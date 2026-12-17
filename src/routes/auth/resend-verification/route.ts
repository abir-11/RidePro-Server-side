import { handler, ok } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { sendVerificationEmail } from "~/services/users";

export const POST = handler(async () => {
  const user = await requireUser();
  await enforceRateLimit(`resend-verify:${user.id}`, 3, 60 * 60);
  await sendVerificationEmail(user.id);
  return ok({ sent: true });
});
