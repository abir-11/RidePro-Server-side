import type { Request, RequestHandler, Response } from "express";
import type { z, ZodTypeAny } from "zod";
import type { SessionUser } from "~/modules/auth/auth.model";
import { trackWrites } from "./cache";
import { badRequest, unauthorized } from "./errors";

/** What a controller returns. It is sent only after the cache has been told about every write of the request. */
export type Reply = { status: number; json?: unknown; body?: Buffer | string; headers?: Record<string, string>; cookies?: string[] };
type Extra = Pick<Reply, "headers" | "cookies">;

export type ApiSuccess<T> = { success: true; data: T; meta?: Record<string, unknown> };
export type ApiFailure = { success: false; error: { code: string; message: string; details?: unknown } };

export const NO_STORE = { "Cache-Control": "no-store" };
export const PRIVATE = { "Cache-Control": "private, no-store" };

export function ok<T>(data: T, meta?: Record<string, unknown>, extra: Extra = {}): Reply {
  return { status: 200, json: { success: true, data, ...(meta ? { meta } : {}) } satisfies ApiSuccess<T>, ...extra };
}

export const created = <T>(data: T): Reply => ({ ...ok(data), status: 201 });

export function fail(code: string, message: string, status: number, details?: unknown, extra: Extra = {}): Reply {
  return { status, json: { success: false, error: { code, message, ...(details ? { details } : {}) } } satisfies ApiFailure, ...extra };
}

/** A list with its paging details. */
export const page = <T>(r: { items: T[]; total: number; page: number; pageSize: number }) => ok(r.items, { total: r.total, page: r.page, pageSize: r.pageSize });

export const empty = (status: number, headers?: Record<string, string>): Reply => ({ status, headers });
export const redirect = (url: string, extra: Extra = {}): Reply => ({ status: 302, ...extra, headers: { Location: url, "Cache-Control": "no-store", ...extra.headers } });
export const file = (body: Buffer | string, contentType: string, headers: Record<string, string>): Reply => ({ status: 200, body, headers: { "Content-Type": contentType, "X-Content-Type-Options": "nosniff", ...headers } });

export function send(res: Response, r: Reply) {
  res.status(r.status);
  for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v);
  if (r.cookies?.length) res.setHeader("Set-Cookie", r.cookies);
  if (r.json !== undefined) res.json(r.json);
  else res.end(r.body);
}

type Params = Record<string, string>;

/** Turns a controller function into an Express handler. Errors go to the error middleware. */
export function controller(fn: (req: Request<Params>) => Promise<Reply>): RequestHandler<Params> {
  return (req, res, next) => {
    trackWrites(() => fn(req)).then((r) => send(res, r)).catch(next);
  };
}

/** The signed-in user. Only use it behind requireAuth(). */
export function userOf(req: Request<Params>): SessionUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

/** The validated body. Name the schema given to validate(): `bodyOf<typeof bikeSchema>(req)`. */
export function bodyOf<S extends ZodTypeAny>(req: Request<Params>): z.output<S> {
  if (!req.valid || !("body" in req.valid)) throw new Error("validate({ body }) is missing on this route");
  return req.valid.body as z.output<S>;
}

export function queryOf<S extends ZodTypeAny>(req: Request<Params>): z.output<S> {
  if (!req.valid || !("query" in req.valid)) throw new Error("validate({ query }) is missing on this route");
  return req.valid.query as z.output<S>;
}

/** Query string as plain text values. A key that is repeated counts once, with its last value. */
export function rawQuery(req: Request<Params>): Record<string, string> {
  const i = req.originalUrl.indexOf("?");
  return i < 0 ? {} : Object.fromEntries(new URLSearchParams(req.originalUrl.slice(i + 1)));
}

/** The uploaded file of a route that uses upload(). */
export function fileOf(req: Request<Params>, missing = "Choose an image to upload."): File {
  const f = req.form?.get("file");
  if (!(f instanceof File)) throw badRequest(missing);
  return f;
}
