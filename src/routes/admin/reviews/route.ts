import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { handler, ok, parseQuery } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";

const q = z.object({
  status: z.enum(["VISIBLE", "HIDDEN", "REMOVED"]).optional(),
  reported: z.enum(["1"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const GET = handler(async (req) => {
  await requireUser(["ADMIN"]);
  const f = parseQuery(req, q);
  const where: Prisma.ReviewWhereInput = {};
  if (f.status) where.status = f.status;
  if (f.reported) where.isReported = true;
  const [items, total] = await Promise.all([
    prisma.review.findMany({ where, include: { user: { select: { name: true } }, trainer: { select: { user: { select: { name: true } } } } }, orderBy: { createdAt: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize }),
    prisma.review.count({ where }),
  ]);
  return ok(items, { total, page: f.page, pageSize: f.pageSize });
});
