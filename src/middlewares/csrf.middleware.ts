import type { RequestHandler } from "express";
import { env } from "~/config/env";
import { forbidden } from "~/shared/errors";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence for cookie-authenticated, state-changing requests: the browser must send an
 * Origin (or Referer) that is the frontend's origin (FRONTEND_ORIGIN) or this API's own host.
 * Session cookies are also SameSite=Lax and HTTP-only.
 */
export const csrf: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();
  const blocked = () => forbidden("Cross-site request blocked.");
  const origin = req.get("origin") ?? req.get("referer");
  if (!origin || !URL.canParse(origin)) throw blocked();
  const o = new URL(origin);
  const host = req.get("x-forwarded-host") ?? req.get("host");
  if (o.host !== host && !env.allowedOrigins.includes(o.origin)) throw blocked();
  next();
};
