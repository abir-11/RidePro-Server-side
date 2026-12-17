import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { verifyEmailSchema } from "~/lib/validations/auth";
import { verifyEmail } from "~/services/users";

export const POST = handler(async (req) => {
  await enforceRateLimit(`verify:${clientIp(req)}`, 20, 60 * 15);
  const { token } = await parseJson(req, verifyEmailSchema);
  await verifyEmail(token);
  return ok({ verified: true });
});
