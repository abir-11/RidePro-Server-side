import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { clientIp, created, handler, ok, parseJson, parseQuery } from "~/lib/api";
import { adminUserSchema } from "~/lib/validations/misc";
import { createStudent } from "~/services/accounts";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { safeUserSelect } from "~/services/users";

const q = z.object({
  q: z.string().trim().max(80).optional(),
  role: z.enum(["USER", "TRAINER", "ADMIN"]).optional(),
  status: z.enum(["ACTIVE", "SUSPENDED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const GET = handler(async (req) => {
  await requireUser(["ADMIN"]);
  const f = parseQuery(req, q);
  const where: Prisma.UserWhereInput = { deletedAt: null };
  if (f.q) where.OR = [{ name: { contains: f.q, mode: "insensitive" } }, { email: { contains: f.q, mode: "insensitive" } }, { phone: { contains: f.q } }];
  if (f.role) where.role = f.role;
  if (f.status) where.status = f.status;
  const [items, total] = await Promise.all([
    prisma.user.findMany({ where, select: { ...safeUserSelect, _count: { select: { bookings: true } } }, orderBy: { createdAt: "desc" }, skip: (f.page - 1) * f.pageSize, take: f.pageSize }),
    prisma.user.count({ where }),
  ]);
  return ok(items, { total, page: f.page, pageSize: f.pageSize });
});

/** Adds a student account. The person signs in with Google using the same email address. */
export const POST = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  return created(await createStudent(admin, await parseJson(req, adminUserSchema), clientIp(req)));
});
