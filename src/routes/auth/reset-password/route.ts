import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { resetPasswordSchema } from "~/lib/validations/auth";
import { resetPassword } from "~/services/users";

export const POST = handler(async (req) => {
  await enforceRateLimit(`reset:${clientIp(req)}`, 10, 60 * 15);
  const { token, password } = await parseJson(req, resetPasswordSchema);
  await resetPassword(token, password);
  return ok({ reset: true });
});
