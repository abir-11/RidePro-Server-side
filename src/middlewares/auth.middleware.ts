import type { Role } from "@prisma/client";
import type { RequestHandler } from "express";
import { getSessionUser } from "~/modules/auth/session.service";
import { forbidden, unauthorized } from "~/shared/errors";

/**
 * Signed-in people only: 401 without a session, 403 for another role. With no roles, any role may pass.
 * Role and account status are read from the server on every request, never from the client.
 */
export const requireAuth =
  (...roles: Role[]): RequestHandler<Record<string, string>> =>
  async (req, _res, next) => {
    const user = await getSessionUser(req);
    if (!user) throw unauthorized();
    if (roles.length && !roles.includes(user.role)) throw forbidden();
    next();
  };

/** Fills req.user when somebody is signed in, and lets everybody through. */
export const optionalAuth: RequestHandler<Record<string, string>> = async (req, _res, next) => {
  await getSessionUser(req);
  next();
};
