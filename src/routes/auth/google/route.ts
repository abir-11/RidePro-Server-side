import { clientIp, handler } from "~/lib/api";
import { rateLimit } from "~/lib/rate-limit";
import { beginGoogleSignIn, safeNextPath, SignInFailure, websiteOrigin } from "~/services/google";

/** Starts "Continue with Google": sends the browser to Google's account chooser. */
export const GET = handler(async (req) => {
  const back = (reason: string) => new Response(null, { status: 302, headers: { Location: `${websiteOrigin(req)}/login?error=${reason}` } });
  if (!(await rateLimit(`google-start:${clientIp(req)}`, 30, 15 * 60)).allowed) return back("rate");
  try {
    const { url, cookie } = await beginGoogleSignIn(req, safeNextPath(new URL(req.url).searchParams.get("next")));
    return new Response(null, { status: 302, headers: { Location: url, "Set-Cookie": cookie, "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof SignInFailure) return back(e.reason);
    throw e;
  }
});
