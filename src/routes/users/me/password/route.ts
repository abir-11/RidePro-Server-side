import { handler, ok, parseJson } from "~/lib/api";
import { clientOf, setCookies, startSession } from "~/lib/auth";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { changePasswordSchema } from "~/lib/validations/auth";
import { changePassword } from "~/services/users";

/** Changes the password. Every session is signed out; this browser gets a new one. */
export const POST = handler(async (req) => {
  const me = await requireUser(["TRAINER", "ADMIN"]);
  await enforceRateLimit(`change-password:${me.id}`, 5, 60 * 15);
  const { currentPassword, newPassword } = await parseJson(req, changePasswordSchema);
  await changePassword(me.id, currentPassword, newPassword);
  const { cookies } = await startSession(me.id, clientOf(req));
  return ok({ changed: true }, undefined, 200, setCookies(cookies));
});
