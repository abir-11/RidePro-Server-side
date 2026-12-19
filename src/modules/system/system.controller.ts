import { timingSafeEqual } from "node:crypto";
import { env } from "~/config/env";
import { controller, fail, NO_STORE, ok, PRIVATE } from "~/shared/http";
import * as system from "./system.service";

export const info = controller(async () => ({ status: 200, json: { success: true, message: "RidePro API is running", version: system.VERSION } }));

/** Liveness only: answers without touching the database. */
export const live = controller(async () => ({ status: 200, json: { ok: true } }));

/** Readiness: checks PostgreSQL and Redis. 503 when the database is unreachable. */
export const health = controller(async () => {
  const h = await system.checkHealth();
  return { status: h.success ? 200 : 503, json: h, headers: NO_STORE };
});

/**
 * Call it from a scheduler, for example every 15 minutes, with the header
 * Authorization: Bearer <CRON_SECRET>. Vercel Cron sends a GET request.
 */
export const cron = controller(async (req) => {
  const secret = Buffer.from(env.cronSecret);
  const got = Buffer.from(req.get("authorization")?.replace(/^Bearer /, "") ?? "");
  if (!secret.length || got.length !== secret.length || !timingSafeEqual(got, secret)) return fail("UNAUTHORIZED", "Unauthorized", 401);
  return ok(await system.runScheduledWork());
});

export const status = controller(async () => ok(await system.systemStatus(), undefined, { headers: PRIVATE }));

export const retryJobs = controller(async () => {
  await system.retryJobs();
  return ok({ retried: true });
});
