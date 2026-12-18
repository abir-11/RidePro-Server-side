import { clientIp, fail, handler, ok } from "~/lib/api";
import { clearedSessionCookies, readCookie, refreshCookies, REFRESH_COOKIE, setCookies } from "~/lib/auth";
import { enforceRateLimit } from "~/lib/rate-limit";

/** Exchanges the refresh cookie for a new access cookie. Nothing about the tokens is in the response body. */
export const POST = handler(async (req) => {
  await enforceRateLimit(`refresh:${clientIp(req)}`, 120, 60);
  const cookies = await refreshCookies(readCookie(req.headers.get("cookie"), REFRESH_COOKIE));
  if (cookies) return ok({ refreshed: true }, undefined, 200, [["Cache-Control", "no-store"], ...setCookies(cookies)]);
  const r = fail("UNAUTHORIZED", "Please sign in to continue.", 401);
  clearedSessionCookies().forEach((c) => r.headers.append("Set-Cookie", c));
  return r;
});
