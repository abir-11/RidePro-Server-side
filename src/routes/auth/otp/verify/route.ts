import { z } from "zod";
import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { clientOf, setCookies, startSession } from "~/lib/auth";
import { clearedOtpCookie, verifyCode } from "~/services/otp";

const body = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") });

/** The only place a Google sign-in gets its session cookies: after the emailed code is correct. */
export const POST = handler(async (req) => {
  const { code } = await parseJson(req, body);
  const { user, next } = await verifyCode(req, code, clientIp(req));
  const { cookies } = await startSession(user.id, clientOf(req));
  return ok({ user, next }, undefined, 200, setCookies([...cookies, clearedOtpCookie()]));
});
