import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { applicationDecisionSchema } from "~/lib/validations/trainer";
import { adminGetApplication, decideApplication } from "~/services/applications";

export const GET = handler<{ id: string }>(async (_req, { params }) => {
  await requireUser(["ADMIN"]);
  return ok(await adminGetApplication(params.id));
});

export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const decision = await parseJson(req, applicationDecisionSchema);
  await decideApplication(admin, params.id, decision, clientIp(req));
  return ok(await adminGetApplication(params.id));
});
