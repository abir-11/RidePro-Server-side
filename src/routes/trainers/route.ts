import { handler, ok, parseQuery } from "~/lib/api";
import { trainerSearchSchema } from "~/lib/validations/trainer";
import { searchTrainers } from "~/services/trainers";

export const GET = handler(async (req) => {
  const filters = parseQuery(req, trainerSearchSchema);
  const r = await searchTrainers(filters);
  return ok(r.items, { total: r.total, page: r.page, pageSize: r.pageSize });
});
