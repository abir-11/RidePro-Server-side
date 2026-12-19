import type { RequestHandler } from "express";
import type { ZodTypeAny } from "zod";
import { badRequest } from "~/shared/errors";
import { rawQuery } from "~/shared/http";

/**
 * Checks the body and query against zod schemas before the controller runs. Controllers only see the
 * result, so unknown fields never get through. Problems answer 422 with a message for each field.
 */
export const validate =
  (schemas: { body?: ZodTypeAny; query?: ZodTypeAny }): RequestHandler<Record<string, string>> =>
  (req, _res, next) => {
    const valid: NonNullable<typeof req.valid> = {};
    if (schemas.query) valid.query = schemas.query.parse(rawQuery(req));
    if (schemas.body) {
      if (req.body === undefined) throw badRequest("Request body must be valid JSON.");
      valid.body = schemas.body.parse(req.body);
    }
    req.valid = valid;
    next();
  };
