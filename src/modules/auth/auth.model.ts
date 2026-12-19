import type { Role } from "@prisma/client";
import { prisma, type Tx } from "~/config/database";
import { cached } from "~/shared/cache";

/** The account tables themselves are in prisma/schema.prisma: User, RefreshSession, OtpChallenge, PasswordResetToken. */

export type SessionUser = { id: string; name: string; email: string; role: Role };

export type SessionExtra = { hasAvatar: boolean; emailVerified: boolean };

/**
 * The session and the account behind it. Cached for a few seconds at most: any change to a user or a
 * session drops it, so sign-outs, suspensions and trainer approvals apply to the very next request.
 */
export const loadSession = (id: string) =>
  cached(`session:${id}`, 30, ["User", "RefreshSession"], () =>
    prisma.refreshSession.findUnique({
      where: { id },
      select: { userId: true, revokedAt: true, user: { select: { id: true, name: true, email: true, role: true, status: true, deletedAt: true, passwordChangedAt: true, avatarKey: true, emailVerified: true } } },
    }),
  );

/** One account per email address, whatever its capital letters. Includes closed accounts. */
export const findUserByEmail = (email: string, db: Tx = prisma) => db.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } });

/** Sign-ins and sign-ups of one address happen one at a time, so two of them cannot create two accounts. */
export const lockEmail = (email: string, tx: Tx) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`account:${email.toLowerCase()}`}))`;
