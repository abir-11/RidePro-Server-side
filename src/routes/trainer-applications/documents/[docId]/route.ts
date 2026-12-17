import { clientIp, handler, ok } from "~/lib/api";
import { audit } from "~/lib/audit";
import { requireUser } from "~/lib/session";
import { readStoredFile } from "~/lib/storage";
import { authorizeDocumentAccess, removeDocument } from "~/services/applications";

/** Streams a private document to its owner or an admin. Never cached, never public. */
export const GET = handler<{ docId: string }>(async (req, { params }) => {
  const me = await requireUser();
  const doc = await authorizeDocumentAccess(me, params.docId);
  const buf = await readStoredFile(doc.storageKey);
  if (me.role === "ADMIN") {
    await audit({ actorId: me.id, action: "DOCUMENT_VIEWED", targetType: "TrainerDocument", targetId: doc.id, ipAddress: clientIp(req) });
  }
  const download = new URL(req.url).searchParams.get("download") === "1";
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": doc.mimeType,
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${doc.originalName.replace(/"/g, "")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    },
  });
});

export const DELETE = handler<{ docId: string }>(async (_req, { params }) => {
  const me = await requireUser(["USER"]);
  await removeDocument(me, params.docId);
  return ok({ removed: true });
});
