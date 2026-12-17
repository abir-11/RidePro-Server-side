import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { handler, ok, parseQuery } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";

const q = z.object({
  status: z.enum(["DRAFT", "SUBMITTED", "UNDER_REVIEW", "APPROVED", "REJECTED", "RESUBMISSION_REQUIRED"]).optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const GET = handler(async (req) => {
  await requireUser(["ADMIN"]);
  const f = parseQuery(req, q);
  const where: Prisma.TrainerApplicationWhereInput = f.status ? { status: f.status } : { status: { not: "DRAFT" } };
  if (f.q) where.OR = [{ fullName: { contains: f.q, mode: "insensitive" } }, { email: { contains: f.q, mode: "insensitive" } }, { licenseNumber: { contains: f.q, mode: "insensitive" } }];
  const [items, total] = await Promise.all([
    prisma.trainerApplication.findMany({
      where,
      select: { id: true, fullName: true, email: true, phone: true, status: true, submittedAt: true, drivingYears: true, licenseCategory: true, _count: { select: { documents: { where: { deletedAt: null } } } } },
      orderBy: [{ submittedAt: "desc" }, { createdAt: "desc" }],
      skip: (f.page - 1) * f.pageSize,
      take: f.pageSize,
    }),
    prisma.trainerApplication.count({ where }),
  ]);
  return ok(items, { total, page: f.page, pageSize: f.pageSize });
});
