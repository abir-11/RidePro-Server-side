import express, { type RequestHandler } from "express";
import { badRequest } from "~/shared/errors";

const raw = express.raw({ type: "multipart/form-data", limit: "12mb" });

/** Reads a file upload into req.form. Put it after requireAuth(), so strangers cannot send large files. */
export const upload: RequestHandler<Record<string, string>>[] = [
  raw as RequestHandler<Record<string, string>>,
  async (req, _res, next) => {
    if (!Buffer.isBuffer(req.body)) throw badRequest("Choose a file to upload.");
    try {
      req.form = await new Response(new Uint8Array(req.body), { headers: { "Content-Type": req.get("content-type") ?? "" } }).formData();
    } catch {
      throw badRequest("The upload could not be read. Please try again.");
    }
    next();
  },
];
