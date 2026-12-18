import { z } from "zod";
import { created, handler, ok, parseJson, parseQuery } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { optionalId } from "~/lib/validations/common";
import { bikeSchema } from "~/lib/validations/misc";
import { adminListBikes, createBike } from "~/services/bikes";

const q = z.object({
  q: z.string().trim().max(80).optional(),
  status: z.enum(["AVAILABLE", "MAINTENANCE", "ARCHIVED"]).optional(),
  categoryId: optionalId,
  deleted: z.enum(["0", "1"]).optional().transform((v) => v === "1"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const GET = handler(async (req) => {
  await requireUser(["ADMIN"]);
  const { items, ...meta } = await adminListBikes(parseQuery(req, q));
  return ok(items, meta);
});

export const POST = handler(async (req) => created(await createBike(await requireUser(["ADMIN"]), await parseJson(req, bikeSchema))));
