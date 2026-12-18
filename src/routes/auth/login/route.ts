import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { authenticate, clientOf, loginSchema, setCookies, startSession } from "~/lib/auth";

/** Email and password sign-in for trainers and administrators. Students use /api/auth/google. */
export const POST = handler(async (req) => {
  const input = await parseJson(req, loginSchema);
  const user = await authenticate(input, clientIp(req));
  const { cookies } = await startSession(user.id, clientOf(req));
  return ok({ user }, undefined, 200, setCookies(cookies));
});
