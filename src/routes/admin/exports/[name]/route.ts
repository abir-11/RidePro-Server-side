import { clientIp, handler } from "~/lib/api";
import { notFound } from "~/lib/errors";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { exportCsv, EXPORTS } from "~/services/exports";

/** Downloads a list as a CSV file. Every download is written to the audit log. */
export const GET = handler<{ name: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const name = EXPORTS.find((e) => e === params.name);
  if (!name) throw notFound("Unknown export.");
  await enforceRateLimit(`export:${admin.id}`, 30, 60 * 60);
  const csv = await exportCsv(admin, name, clientIp(req));
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="ridepro-${name}-${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
});
