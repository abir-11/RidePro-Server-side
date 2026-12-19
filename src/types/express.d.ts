import type { SessionUser } from "~/modules/auth/auth.model";

declare global {
  namespace Express {
    interface Request {
      /** Set by requireAuth() and optionalAuth(). Never taken from the request body or query. */
      user?: SessionUser | null;
      /** Body, query and params after validate(). Read them with bodyOf(), queryOf() and paramsOf(). */
      valid?: { body?: unknown; query?: unknown };
      /** The parsed form of a file upload, set by upload(). */
      form?: FormData;
    }
  }
}
