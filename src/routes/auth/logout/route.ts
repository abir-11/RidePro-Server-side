import { handler, ok } from "~/lib/api";
import { clearedSessionCookies, endSession, setCookies } from "~/lib/auth";

/** Ends this browser's session on the server, then clears its cookies. */
export const POST = handler(async (req) => {
  await endSession(req.headers.get("cookie"));
  return ok({ signedOut: true }, undefined, 200, setCookies(clearedSessionCookies()));
});
