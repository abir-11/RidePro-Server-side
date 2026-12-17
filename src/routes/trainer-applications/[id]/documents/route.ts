import { z } from "zod";
import { created, handler } from "~/lib/api";
import { badRequest } from "~/lib/errors";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { validateUpload } from "~/lib/storage";
import { addDocument } from "~/services/applications";

const typeSchema = z.enum(["NID", "DRIVING_LICENSE", "PROFILE_PHOTO", "EXPERIENCE_CERTIFICATE", "OTHER"]);

export const POST = handler<{ id: string }>(async (req, { params }) => {
  const me = await requireUser(["USER"]);
  await enforceRateLimit(`doc-upload:${me.id}`, 30, 60 * 60);
  const form = await req.formData();
  const type = typeSchema.safeParse(form.get("type"));
  if (!type.success) throw badRequest("Choose a document type.");
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("Choose a file to upload.");
  const valid = await validateUpload(file, type.data === "PROFILE_PHOTO" ? "image" : "document");
  return created(await addDocument(me, params.id, type.data, valid));
});
