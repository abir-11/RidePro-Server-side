import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { handler, ok, parseQuery } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";

const q = z.object({
  status: z.enum(["UNPAID", "PAYMENT_SUBMITTED", "VERIFIED", "REJECTED", "REFUNDED"]).optional(),
  payoutStatus: z.enum(["PENDING", "PAID"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const GET = handler(async (req) => {
  await requireUser(["ADMIN"]);
  const f = parseQuery(req, q);
  const where: Prisma.PaymentWhereInput = {};
  if (f.status) where.status = f.status;
  if (f.payoutStatus) where.payoutStatus = f.payoutStatus;
  const [items, total] = await Promise.all([
    prisma.payment.findMany({ where, include: { booking: { select: { code: true, status: true, startAt: true, user: { select: { name: true } }, trainer: { select: { user: { select: { name: true } } } } } } }, orderBy: { createdAt: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize }),
    prisma.payment.count({ where }),
  ]);
  return ok(items, { total, page: f.page, pageSize: f.pageSize });
});
