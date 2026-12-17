import { ZodError, type ZodTypeAny, type z } from "zod";
import { Prisma } from "@prisma/client";
import { AppError, badRequest } from "./errors";
import { trackWrites } from "./cache";
import { env } from "./env";
import { withRequest } from "./session";

export type ApiSuccess<T> = { success: true; data: T; meta?: Record<string, unknown> };
export type ApiFailure = { success: false; error: { code: string; message: string; details?: unknown } };

export function ok<T>(data: T, meta?: Record<string, unknown>, status = 200, headers?: HeadersInit) {
  return Response.json({ success: true, data, ...(meta ? { meta } : {}) } satisfies ApiSuccess<T>, { status, headers });
}

export function created<T>(data: T) {
  return ok(data, undefined, 201);
}

export function fail(code: string, message: string, status: number, details?: unknown) {
  return Response.json({ success: false, error: { code, message, ...(details ? { details } : {}) } } satisfies ApiFailure, { status });
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence for cookie-authenticated, state-changing requests: the browser must send an
 * Origin (or Referer) that is the frontend's origin (FRONTEND_ORIGIN) or this API's own host.
 * Session cookies are also SameSite=Lax and HTTP-only.
 */
export function assertSameOrigin(req: Request) {
  if (SAFE_METHODS.has(req.method)) return;
  const origin = req.headers.get("origin") ?? req.headers.get("referer");
  if (!origin) throw new AppError("FORBIDDEN", "Cross-site request blocked.");
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    throw new AppError("FORBIDDEN", "Cross-site request blocked.");
  }
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (o.host === host || env.allowedOrigins.includes(o.origin)) return;
  throw new AppError("FORBIDDEN", "Cross-site request blocked.");
}

export function toErrorResponse(err: unknown) {
  if (err instanceof AppError) return fail(err.code, err.message, err.status, err.details);
  if (err instanceof ZodError) {
    return fail("VALIDATION_ERROR", "Please check the highlighted fields.", 422, err.flatten());
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") return fail("CONFLICT", "That record already exists.", 409);
    if (err.code === "P2025") return fail("NOT_FOUND", "Not found.", 404);
  }
  console.error("[api] unhandled error", err);
  return fail("INTERNAL_ERROR", "Something went wrong. Please try again.", 500);
}

type Ctx<P> = { params: Promise<P> | P };

/** Wraps a route handler with the request session, CSRF checks and centralized error handling. */
export function handler<P = Record<string, string>>(fn: (req: Request, ctx: { params: P }) => Promise<Response>) {
  return async (req: Request, ctx?: Ctx<P>) =>
    withRequest(req, () =>
      trackWrites(async () => {
        try {
          assertSameOrigin(req);
          const params = ctx?.params ? await ctx.params : ({} as P);
          return await fn(req, { params });
        } catch (err) {
          return toErrorResponse(err);
        }
      }),
    );
}

export async function parseJson<S extends ZodTypeAny>(req: Request, schema: S): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
  return schema.parse(body);
}

export function parseQuery<S extends ZodTypeAny>(req: Request, schema: S): z.output<S> {
  const obj: Record<string, string> = {};
  new URL(req.url).searchParams.forEach((v, k) => {
    obj[k] = v;
  });
  return schema.parse(obj);
}

export function clientIp(req: Request) {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
}
