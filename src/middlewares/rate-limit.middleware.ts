import type { RequestHandler } from "express";
import { clientIp } from "~/shared/client-ip";
import { userOf } from "~/shared/http";
import { enforceRateLimit } from "~/shared/rate-limit";

type Handler = RequestHandler<Record<string, string>>;

/** At most `limit` requests per visitor address in the window. */
export const limitByIp = (name: string, limit: number, seconds: number): Handler => async (req, _res, next) => {
  await enforceRateLimit(`${name}:${clientIp(req)}`, limit, seconds);
  next();
};

/** At most `limit` requests per signed-in user in the window. Use it behind requireAuth(). */
export const limitByUser = (name: string, limit: number, seconds: number): Handler => async (req, _res, next) => {
  await enforceRateLimit(`${name}:${userOf(req).id}`, limit, seconds);
  next();
};
