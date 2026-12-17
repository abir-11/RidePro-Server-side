import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { created, handler, ok, parseJson, parseQuery } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { createBookingSchema } from "~/lib/validations/booking";
import { ACTIVE_STATUSES, createBooking, listBookings } from "~/services/bookings";
import { getTrainerProfileByUser } from "~/services/trainers";

const listQuery = z.object({
  scope: z.enum(["upcoming", "history", "all"]).default("all"),
  status: z.enum(["PENDING", "TRAINER_ASSIGNED", "CONFIRMED", "REJECTED", "CANCELLED", "COMPLETED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

/** Lists the caller's own bookings (as student or trainer). Admins use /api/admin/bookings. */
export const GET = handler(async (req) => {
  const me = await requireUser(["USER", "TRAINER"]);
  const q = parseQuery(req, listQuery);
  const now = new Date();
  const where: Prisma.BookingWhereInput = me.role === "TRAINER" ? { trainerId: (await getTrainerProfileByUser(me.id)).id } : { userId: me.id };
  if (q.scope === "upcoming") Object.assign(where, { status: { in: ACTIVE_STATUSES }, startAt: { gte: now } });
  if (q.scope === "history") Object.assign(where, { OR: [{ status: { in: ["COMPLETED", "CANCELLED", "REJECTED"] } }, { startAt: { lt: now } }] });
  if (q.status) where.status = q.status;
  const r = await listBookings(where, me.role, q.page, q.pageSize, q.scope === "upcoming" ? { startAt: "asc" } : { startAt: "desc" });
  return ok(r.items, { total: r.total, page: r.page, pageSize: r.pageSize });
});

export const POST = handler(async (req) => {
  const me = await requireUser();
  await enforceRateLimit(`booking:${me.id}`, 20, 60 * 60);
  const input = await parseJson(req, createBookingSchema);
  const booking = await createBooking(me, input);
  return created(booking);
});
