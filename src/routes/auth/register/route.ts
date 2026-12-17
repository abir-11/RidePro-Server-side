import { clientIp, created, handler, parseJson } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { registerSchema } from "~/lib/validations/auth";
import { registerUser } from "~/services/users";

export const POST = handler(async (req) => {
  await enforceRateLimit(`register:${clientIp(req)}`, 5, 60 * 60);
  const input = await parseJson(req, registerSchema);
  const user = await registerUser(input);
  return created({ id: user.id, email: user.email });
});
