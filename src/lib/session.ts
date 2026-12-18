import { AsyncLocalStorage } from "node:async_hooks";
import type { Role } from "@prisma/client";
import { prisma } from "./prisma";
import { cached } from "./cache";
import { ACCESS_COOKIE, readAccessToken, readCookie } from "./auth";
import { forbidden, unauthorized } from "./errors";

export type SessionUser = { id: string; name: string; email: string; role: Role };
type SessionExtra = { hasAvatar: boolean; emailVerified: boolean };

type Ctx = { req: Request; user?: SessionUser | null; extra?: SessionExtra };
const store = new AsyncLocalStorage<Ctx>();

/** Runs a request handler with the request available to getSessionUser(). */
export function withRequest<T>(req: Request, fn: () => Promise<T>) {
  return store.run({ req }, fn);
}

/**
 * The session and the account behind it. Cached for a few seconds at most: any change to a user or a
 * session drops it, so sign-outs, suspensions and trainer approvals apply to the very next request.
 */
const loadSession = (id: string) =>
  cached(`session:${id}`, 30, ["User", "RefreshSession"], () =>
    prisma.refreshSession.findUnique({
      where: { id },
      select: { userId: true, revokedAt: true, user: { select: { id: true, name: true, email: true, role: true, status: true, deletedAt: true, passwordChangedAt: true, avatarKey: true, emailVerified: true } } },
    }),
  );

/**
 * The signed-in user, from the HTTP-only session cookie. Role and account status are
 * checked on every request. Identity never comes from the request body or query.
 */
export async function getSessionUser(): Promise<SessionUser | null> {
  const ctx = store.getStore();
  if (!ctx) return null;
  if (ctx.user !== undefined) return ctx.user;
  const session = await readAccessToken(readCookie(ctx.req.headers.get("cookie"), ACCESS_COOKIE));
  let user: SessionUser | null = null;
  if (session) {
    const row = await loadSession(session.sessionId);
    const u = row && !row.revokedAt && row.userId === session.userId ? row.user : null;
    // Dates are ISO strings when the account comes from the cache.
    const revoked = !!u?.passwordChangedAt && session.issuedAtMs < new Date(u.passwordChangedAt).getTime();
    if (u && u.status === "ACTIVE" && !u.deletedAt && !revoked) {
      user = { id: u.id, name: u.name, email: u.email, role: u.role };
      ctx.extra = { hasAvatar: !!u.avatarKey, emailVerified: !!u.emailVerified };
    }
  }
  ctx.user = user;
  return user;
}

/** The signed-in user with the details the website's navigation shows. */
export async function getSessionDetails(): Promise<(SessionUser & SessionExtra) | null> {
  const user = await getSessionUser();
  const extra = store.getStore()?.extra;
  return user && extra ? { ...user, ...extra } : null;
}

/** Throws 401 without a session and 403 for the wrong role. */
export async function requireUser(roles?: Role[]): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw unauthorized();
  if (roles && !roles.includes(user.role)) throw forbidden();
  return user;
}
