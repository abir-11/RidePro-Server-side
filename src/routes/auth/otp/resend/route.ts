import { clientIp, handler, ok } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { resendCode } from "~/services/otp";

export const POST = handler(async (req) => {
  await enforceRateLimit(`otp-resend:${clientIp(req)}`, 20, 60 * 60);
  return ok(await resendCode(req));
});
