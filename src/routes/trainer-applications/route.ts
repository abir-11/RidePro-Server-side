import { handler, ok, parseJson } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { applicationSchema } from "~/lib/validations/trainer";
import { listMyApplications, saveApplication } from "~/services/applications";

export const GET = handler(async () => {
  const me = await requireUser();
  return ok(await listMyApplications(me.id));
});

/** Creates or updates the caller's editable (draft / resubmission) application. */
export const POST = handler(async (req) => {
  const me = await requireUser(["USER"]);
  await enforceRateLimit(`application-save:${me.id}`, 30, 60 * 60);
  const input = await parseJson(req, applicationSchema);
  return ok(await saveApplication(me, input));
});
