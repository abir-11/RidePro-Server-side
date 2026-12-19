import { Prisma } from "@prisma/client";
import type { ErrorRequestHandler, RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import { AppError } from "~/shared/errors";
import { fail, type Reply, send } from "~/shared/http";

/**
 * The one answer for unexpected errors. The log line carries the request, the original error and a reference;
 * the visitor gets only the reference. Query strings, cookies and bodies are never logged.
 */
function unexpected(err: unknown, req: { method: string; path: string }) {
  const ref = randomUUID().slice(0, 8);
  const code = (err as { code?: unknown } | null)?.code;
  const hint = code === "P2021" || code === "P2022" ? " The database is missing a table or column: run `npm run db:deploy`." : "";
  console.error(`[api] unexpected error ref=${ref} ${req.method} ${req.path}${hint}`, err);
  return fail("INTERNAL_ERROR", "Something went wrong. Please try again.", 500, { ref });
}

function toReply(err: unknown, req: { method: string; path: string }): Reply {
  if (err instanceof AppError) return fail(err.code, err.message, err.status, err.details);
  if (err instanceof ZodError) return fail("VALIDATION_ERROR", "Please check the highlighted fields.", 422, err.flatten());
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === "P2002") return fail("CONFLICT", "That record already exists.", 409);
    if (err.code === "P2025") return fail("NOT_FOUND", "Not found.", 404);
  }
  // Errors of Express and its body parser.
  const { type, status } = (err ?? {}) as { type?: string; status?: number };
  if (type === "entity.too.large") return fail("PAYLOAD_TOO_LARGE", "The upload is too large.", 413);
  if (type === "entity.parse.failed") return fail("BAD_REQUEST", "Request body must be valid JSON.", 400);
  if (typeof status === "number" && status >= 400 && status < 500) return fail("BAD_REQUEST", "The request could not be read.", status);
  return unexpected(err, req);
}

export const notFoundHandler: RequestHandler = (_req, res) => send(res, fail("NOT_FOUND", "No such API endpoint.", 404));

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  send(res, toReply(err, { method: req.method, path: req.originalUrl.split("?")[0]! }));
};
