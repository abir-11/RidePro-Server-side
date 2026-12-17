import { handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { adminNoteSchema } from "~/lib/validations/trainer";
import { adminAddNote } from "~/services/applications";

export const POST = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const { note } = await parseJson(req, adminNoteSchema);
  await adminAddNote(admin, params.id, note);
  return ok({ added: true });
});
