import { handler, ok, parseJson } from "~/lib/api";
import { createSessionToken, sessionCookie } from "~/lib/auth";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { changePasswordSchema } from "~/lib/validations/auth";
import { changePassword } from "~/services/users";

/** Changes the password. Other sessions are signed out; this one gets a fresh cookie. */
export const POST = handler(async (req) => {
  const me = await requireUser();
  await enforceRateLimit(`change-password:${me.id}`, 5, 60 * 15);
  const { currentPassword, newPassword } = await parseJson(req, changePasswordSchema);
  await changePassword(me.id, currentPassword, newPassword);
  const { token, maxAge } = await createSessionToken(me.id, false);
  return ok({ changed: true }, undefined, 200, { "Set-Cookie": sessionCookie(token, maxAge) });
});
