import { clientIp, handler } from "~/lib/api";
import { setCookies } from "~/lib/auth";
import { clearedOauthCookie, finishGoogleSignIn, SignInFailure, websiteOrigin } from "~/services/google";
import { otpCookie, startChallenge } from "~/services/otp";

/** Google sends people back here. Register this address as an authorized redirect URI. */
export const GET = handler(async (req) => {
  const go = (path: string, cookies: string[] = []) =>
    new Response(null, { status: 302, headers: [["Location", websiteOrigin(req) + path], ["Cache-Control", "no-store"], ["Referrer-Policy", "no-referrer"], ...setCookies([clearedOauthCookie(), ...cookies])] });
  try {
    const { identity, next } = await finishGoogleSignIn(req);
    const token = await startChallenge(identity, next, clientIp(req));
    return go("/verify-code", [otpCookie(token)]);
  } catch (e) {
    if (!(e instanceof SignInFailure)) console.error("[google] sign-in failed:", (e as Error).name, (e as Error).message);
    return go(`/login?error=${e instanceof SignInFailure ? e.reason : "google"}`);
  }
});
