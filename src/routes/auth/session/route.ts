import { handler, ok } from "~/lib/api";
import { getSessionDetails } from "~/lib/session";
import { env } from "~/lib/env";

/** The signed-in user (or null). Used by the website to render navigation and protect pages. */
export const GET = handler(async () => {
  const user = await getSessionDetails();
  if (!user) return ok({ user: null });
  return ok({ user: { ...user, needsVerify: env.requireEmailVerification && !user.emailVerified } });
});
