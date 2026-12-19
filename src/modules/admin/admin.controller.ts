import { clientIp } from "~/shared/client-ip";
import { notFound } from "~/shared/errors";
import { controller, file, page, queryOf, userOf } from "~/shared/http";
import { enforceRateLimit } from "~/shared/rate-limit";
import { listAuditLogs } from "./admin.service";
import type { auditLogQuery } from "./admin.validation";
import { exportCsv, EXPORTS } from "./export.service";

export const auditLogs = controller(async (req) => page(await listAuditLogs(queryOf<typeof auditLogQuery>(req))));

/** Downloads a list as a CSV file. Every download is written to the audit log. */
export const exportList = controller(async (req) => {
  const admin = userOf(req);
  const name = EXPORTS.find((e) => e === req.params.name);
  if (!name) throw notFound("Unknown export.");
  await enforceRateLimit(`export:${admin.id}`, 30, 60 * 60);
  const csv = await exportCsv(admin, name, clientIp(req));
  return file(csv, "text/csv; charset=utf-8", { "Content-Disposition": `attachment; filename="ridepro-${name}-${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "private, no-store" });
});
