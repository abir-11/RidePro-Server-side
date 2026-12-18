import { z } from "zod";
import { clientIp, handler, ok, parseJson, parseQuery } from "~/lib/api";
import { clientOf, setCookies, startSession } from "~/lib/auth";
import { enforceRateLimit } from "~/lib/rate-limit";
import { resetPasswordSchema } from "~/lib/validations/auth";
import { activateTrainer, checkActivationToken } from "~/services/users";

const query = z.object({ token: z.string().min(20).max(200) });

/** Tells the activation page whose link this is, before a password is chosen. */
export const GET = handler(async (req) => {
  await enforceRateLimit(`activate:${clientIp(req)}`, 30, 60 * 15);
  return ok(await checkActivationToken(parseQuery(req, query).token), undefined, 200, { "Cache-Control": "no-store" });
});

/** Sets the first password of an approved trainer and signs them in. */
export const POST = handler(async (req) => {
  await enforceRateLimit(`activate:${clientIp(req)}`, 30, 60 * 15);
  const input = await parseJson(req, resetPasswordSchema);
  const userId = await activateTrainer(input.token, input.password);
  const { cookies } = await startSession(userId, clientOf(req));
  return ok({ activated: true }, undefined, 200, setCookies(cookies));
});
