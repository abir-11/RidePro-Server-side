import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { forgotPasswordSchema } from "~/lib/validations/auth";
import { requestPasswordReset } from "~/services/users";

export const POST = handler(async (req) => {
  const { email } = await parseJson(req, forgotPasswordSchema);
  await enforceRateLimit(`forgot:${clientIp(req)}`, 5, 60 * 15);
  await enforceRateLimit(`forgot:${email}`, 3, 60 * 60);
  await requestPasswordReset(email);
  return ok({ message: "If an account exists for that email, a reset link is on its way." });
});
