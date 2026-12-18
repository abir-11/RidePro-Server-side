import { handler, ok } from "~/lib/api";
import { badRequest } from "~/lib/errors";
import { requireUser } from "~/lib/session";
import { validateUpload } from "~/lib/storage";
import { setBikeImage } from "~/services/bikes";

export const POST = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const file = (await req.formData()).get("file");
  if (!(file instanceof File)) throw badRequest("Choose an image to upload.");
  await setBikeImage(admin, params.id, await validateUpload(file, "image", 4 * 1024 * 1024));
  return ok({ updated: true });
});

export const DELETE = handler<{ id: string }>(async (_req, { params }) => {
  await setBikeImage(await requireUser(["ADMIN"]), params.id, null);
  return ok({ removed: true });
});
