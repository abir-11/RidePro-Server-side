import { env } from "~/config/env";
import { clientIp } from "~/shared/client-ip";
import { bodyOf, controller, created, fail, NO_STORE, ok, queryOf, rawQuery, redirect, userOf } from "~/shared/http";
import { enforceRateLimit, rateLimit } from "~/shared/rate-limit";
import { safeNextPath } from "~/shared/safe-path";
import * as auth from "./auth.service";
import type { changePasswordSchema, codeSchema, forgotPasswordSchema, loginSchema, registerSchema, resetPasswordSchema, tokenSchema } from "./auth.validation";
import { beginGoogleSignIn, clearedOauthCookie, finishGoogleSignIn, SignInFailure, websiteOrigin } from "./google.service";
import { challengeStatus, clearedOtpCookie, otpCookie, resendCode, startGoogleChallenge, verifyCode } from "./otp.service";
import { clearedSessionCookies, clientOf, endSession, getSessionDetails, readCookie, REFRESH_COOKIE, refreshCookies, startSession } from "./session.service";

/** Step one of an email and password signup. The account exists only after the emailed code is correct. */
export const register = controller(async (req) => {
  const token = await auth.startSignup(bodyOf<typeof registerSchema>(req), clientIp(req));
  return { ...created({ verify: true }), cookies: [otpCookie(token)] };
});

/** Email and password sign-in. `verify` means a code was emailed and has to be entered first. */
export const login = controller(async (req) => {
  const { user, otpToken } = await auth.loginWithPassword(bodyOf<typeof loginSchema>(req), clientIp(req));
  if (!user) return ok({ user: null, verify: true }, undefined, { cookies: [otpCookie(otpToken)] });
  const { cookies } = await startSession(user.id, clientOf(req));
  return ok({ user, verify: false }, undefined, { cookies });
});

/** Ends this browser's session on the server, then clears its cookies. */
export const logout = controller(async (req) => {
  await endSession(req.headers.cookie);
  return ok({ signedOut: true }, undefined, { cookies: clearedSessionCookies() });
});

/** Exchanges the refresh cookie for a new access cookie. Nothing about the tokens is in the response body. */
export const refresh = controller(async (req) => {
  const cookies = await refreshCookies(readCookie(req.headers.cookie, REFRESH_COOKIE));
  if (cookies) return ok({ refreshed: true }, undefined, { headers: NO_STORE, cookies });
  return fail("UNAUTHORIZED", "Please sign in to continue.", 401, undefined, { cookies: clearedSessionCookies() });
});

/**
 * The signed-in user (or null). Used by the website to render navigation and protect pages.
 * `canRefresh` tells the website to try POST /api/auth/refresh before treating the visitor as signed out.
 */
export const session = controller(async (req) => {
  const user = await getSessionDetails(req);
  if (!user) return ok({ user: null, canRefresh: !!readCookie(req.headers.cookie, REFRESH_COOKIE) });
  return ok({ user: { ...user, needsVerify: env.requireEmailVerification && !user.emailVerified }, canRefresh: false });
});

/** The waiting code step of this browser: masked email and timers. */
export const otpStatus = controller(async (req) => ok(await challengeStatus(req), undefined, { headers: NO_STORE }));

export const otpResend = controller(async (req) => ok(await resendCode(req)));

/** The only place a signup or a Google sign-in gets its session cookies: after the emailed code is correct. */
export const otpVerify = controller(async (req) => {
  const { user, next } = await verifyCode(req, bodyOf<typeof codeSchema>(req).code, clientIp(req));
  const { cookies } = await startSession(user.id, clientOf(req));
  return ok({ user, next }, undefined, { cookies: [...cookies, clearedOtpCookie()] });
});

/** Starts "Continue with Google": sends the browser to Google's account chooser. */
export const googleStart = controller(async (req) => {
  const back = (reason: string) => redirect(`${websiteOrigin(req)}/login?error=${reason}`);
  if (!(await rateLimit(`google-start:${clientIp(req)}`, 30, 15 * 60)).allowed) return back("rate");
  try {
    const { url, cookie } = await beginGoogleSignIn(req, safeNextPath(rawQuery(req).next));
    return redirect(url, { cookies: [cookie] });
  } catch (e) {
    if (e instanceof SignInFailure) return back(e.reason);
    throw e;
  }
});

/** Google sends people back here. Register this address as an authorized redirect URI. */
export const googleCallback = controller(async (req) => {
  const go = (path: string, cookies: string[] = []) => redirect(websiteOrigin(req) + path, { headers: { "Referrer-Policy": "no-referrer" }, cookies: [clearedOauthCookie(), ...cookies] });
  try {
    const { identity, next } = await finishGoogleSignIn(req);
    return go("/verify-code", [otpCookie(await startGoogleChallenge(identity, next, clientIp(req)))]);
  } catch (e) {
    if (!(e instanceof SignInFailure)) console.error("[google] sign-in failed:", (e as Error).name, (e as Error).message);
    return go(`/login?error=${e instanceof SignInFailure ? e.reason : "google"}`);
  }
});

export const forgotPassword = controller(async (req) => {
  const { email } = bodyOf<typeof forgotPasswordSchema>(req);
  await enforceRateLimit(`forgot:${clientIp(req)}`, 5, 60 * 15);
  await enforceRateLimit(`forgot:${email}`, 3, 60 * 60);
  await auth.requestPasswordReset(email);
  return ok({ message: "If an account exists for that email, a reset link is on its way." });
});

export const resetPassword = controller(async (req) => {
  const { token, password } = bodyOf<typeof resetPasswordSchema>(req);
  await auth.resetPassword(token, password);
  return ok({ reset: true });
});

/** Changes the password. Every session is signed out; this browser gets a new one. */
export const changePassword = controller(async (req) => {
  const me = userOf(req);
  const { currentPassword, newPassword } = bodyOf<typeof changePasswordSchema>(req);
  await auth.changePassword(me.id, currentPassword, newPassword);
  const { cookies } = await startSession(me.id, clientOf(req));
  return ok({ changed: true }, undefined, { cookies });
});

export const resendVerification = controller(async (req) => {
  await auth.sendVerificationEmail(userOf(req).id);
  return ok({ sent: true });
});

export const verifyEmail = controller(async (req) => {
  await auth.verifyEmail(bodyOf<typeof tokenSchema>(req).token);
  return ok({ verified: true });
});

/** Tells the activation page whose link this is, before a password is chosen. */
export const activationInfo = controller(async (req) => ok(await auth.checkActivationToken(queryOf<typeof tokenSchema>(req).token), undefined, { headers: NO_STORE }));

/** Sets the first password of an approved trainer and signs them in. */
export const activate = controller(async (req) => {
  const { token, password } = bodyOf<typeof resetPasswordSchema>(req);
  const { cookies } = await startSession(await auth.activateTrainer(token, password), clientOf(req));
  return ok({ activated: true }, undefined, { cookies });
});
