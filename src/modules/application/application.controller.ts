import { clientIp } from "~/shared/client-ip";
import { badRequest } from "~/shared/errors";
import { bodyOf, controller, created, file, fileOf, ok, page, queryOf, rawQuery, userOf } from "~/shared/http";
import { validateUpload } from "~/shared/storage";
import * as applications from "./application.service";
import { type adminNoteSchema, type applicationDecisionSchema, type applicationListQuery, type applicationSchema, type documentReviewSchema, documentTypeSchema } from "./application.validation";

export const listMine = controller(async (req) => ok(await applications.listMyApplications(userOf(req).id)));

/** Creates or updates the caller's editable (draft / resubmission) application. */
export const save = controller(async (req) => ok(await applications.saveApplication(userOf(req), bodyOf<typeof applicationSchema>(req))));

export const submit = controller(async (req) => ok(await applications.submitApplication(userOf(req), req.params.id!)));

export const uploadDocument = controller(async (req) => {
  const type = documentTypeSchema.safeParse(req.form?.get("type"));
  if (!type.success) throw badRequest("Choose a document type.");
  const valid = await validateUpload(fileOf(req, "Choose a file to upload."), type.data === "PROFILE_PHOTO" ? "image" : "document");
  return created(await applications.addDocument(userOf(req), req.params.id!, type.data, valid));
});

/** Streams a private document to its owner or an admin. Never cached, never public. */
export const viewDocument = controller(async (req) => {
  const doc = await applications.openDocument(userOf(req), req.params.docId!, clientIp(req));
  return file(doc.content, doc.mimeType, {
    "Content-Disposition": `${rawQuery(req).download === "1" ? "attachment" : "inline"}; filename="${doc.name.replace(/"/g, "")}"`,
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  });
});

export const deleteDocument = controller(async (req) => {
  await applications.removeDocument(userOf(req), req.params.docId!);
  return ok({ removed: true });
});

// ───────────────────────── For administrators ─────────────────────────

export const list = controller(async (req) => page(await applications.listApplications(queryOf<typeof applicationListQuery>(req))));

export const get = controller(async (req) => ok(await applications.adminGetApplication(req.params.id!)));

export const decide = controller(async (req) => {
  await applications.decideApplication(userOf(req), req.params.id!, bodyOf<typeof applicationDecisionSchema>(req), clientIp(req));
  return ok(await applications.adminGetApplication(req.params.id!));
});

export const addNote = controller(async (req) => {
  await applications.adminAddNote(userOf(req), req.params.id!, bodyOf<typeof adminNoteSchema>(req).note);
  return ok({ added: true });
});

export const reviewDocument = controller(async (req) => {
  const { status, note } = bodyOf<typeof documentReviewSchema>(req);
  await applications.reviewDocument(userOf(req), req.params.id!, status, note);
  return ok({ updated: true });
});
