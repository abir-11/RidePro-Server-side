import { handler, ok } from "~/lib/api";
import { readCookie, REFRESH_COOKIE } from "~/lib/auth";
import { getSessionDetails } from "~/lib/session";
import { env } from "~/lib/env";

/**
 * The signed-in user (or null). Used by the website to render navigation and protect pages.
 * `canRefresh` tells the website to try POST /api/auth/refresh before treating the visitor as signed out.
 */
export const GET = handler(async (req) => {
  const user = await getSessionDetails();
  if (!user) return ok({ user: null, canRefresh: !!readCookie(req.headers.get("cookie"), REFRESH_COOKIE) });
  return ok({ user: { ...user, needsVerify: env.requireEmailVerification && !user.emailVerified }, canRefresh: false });
});
