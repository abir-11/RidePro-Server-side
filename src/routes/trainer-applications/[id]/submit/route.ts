import { handler, ok } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { submitApplication } from "~/services/applications";

export const POST = handler<{ id: string }>(async (_req, { params }) => {
  const me = await requireUser(["USER"]);
  return ok(await submitApplication(me, params.id));
});
