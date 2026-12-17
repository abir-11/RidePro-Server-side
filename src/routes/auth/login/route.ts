import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { authenticate, createSessionToken, loginSchema, sessionCookie } from "~/lib/auth";

/** Signs in with email and password. Sets the HTTP-only session cookie. */
export const POST = handler(async (req) => {
  const input = await parseJson(req, loginSchema);
  const user = await authenticate(input, clientIp(req));
  const { token, maxAge } = await createSessionToken(user.id, input.remember ?? false);
  return ok({ user }, undefined, 200, { "Set-Cookie": sessionCookie(token, maxAge) });
});
