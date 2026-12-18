import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { clientIp, created, handler, ok, parseJson, parseQuery } from "~/lib/api";
import { adminTrainerSchema } from "~/lib/validations/misc";
import { createTrainer } from "~/services/accounts";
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

/** Adds a trainer without an application and emails them an activation link. */
export const POST = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  return created(await createTrainer(admin, await parseJson(req, adminTrainerSchema), clientIp(req)));
});
