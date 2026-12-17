import { handler, ok, parseQuery } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { adminBookingQuery } from "~/lib/validations/misc";
import { adminBookingWhere, listBookings } from "~/services/bookings";


export const GET = handler(async (req) => {
  await requireUser(["ADMIN"]);
  const f = parseQuery(req, adminBookingQuery);
  const r = await listBookings(adminBookingWhere(f), "ADMIN", f.page, f.pageSize);
  return ok(r.items, { total: r.total, page: r.page, pageSize: r.pageSize });
});
