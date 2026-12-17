import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { handler, ok, parseQuery } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";

const q = z.object({
  action: z.string().max(60).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
});

export const GET = handler(async (req) => {
  await requireUser(["ADMIN"]);
  const f = parseQuery(req, q);
  const where: Prisma.AuditLogWhereInput = f.action ? { action: f.action } : {};
  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({ where, include: { actor: { select: { name: true, email: true } } }, orderBy: { createdAt: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize }),
    prisma.auditLog.count({ where }),
  ]);
  return ok(items, { total, page: f.page, pageSize: f.pageSize });
});
