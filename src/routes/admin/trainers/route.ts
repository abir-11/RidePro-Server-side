import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { handler, ok, parseQuery } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";

const q = z.object({
  q: z.string().trim().max(80).optional(),
  status: z.enum(["active", "suspended", "unverified"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const GET = handler(async (req) => {
  await requireUser(["ADMIN"]);
  const f = parseQuery(req, q);
  const where: Prisma.TrainerProfileWhereInput = {};
  if (f.q) where.OR = [{ user: { name: { contains: f.q, mode: "insensitive" } } }, { user: { email: { contains: f.q, mode: "insensitive" } } }, { licenseNumber: { contains: f.q, mode: "insensitive" } }];
  if (f.status === "active") where.isSuspended = false;
  if (f.status === "suspended") where.isSuspended = true;
  if (f.status === "unverified") where.licenseVerified = false;
  const [items, total] = await Promise.all([
    prisma.trainerProfile.findMany({
      where,
      include: { user: { select: { id: true, name: true, email: true, phone: true, status: true } }, _count: { select: { bookings: true, reviews: true, locations: true } } },
      orderBy: { createdAt: "desc" },
      skip: (f.page - 1) * f.pageSize,
      take: f.pageSize,
    }),
    prisma.trainerProfile.count({ where }),
  ]);
  return ok(items, { total, page: f.page, pageSize: f.pageSize });
});
