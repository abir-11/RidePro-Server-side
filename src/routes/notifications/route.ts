import { handler, ok, parseJson, parseQuery } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { z } from "zod";
import { id } from "~/lib/validations/common";
import { deleteNotifications, listNotifications } from "~/services/notifications";

const q = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  unread: z.enum(["1", "0"]).optional(),
});

export const GET = handler(async (req) => {
  const me = await requireUser();
  const { page, pageSize, unread } = parseQuery(req, q);
  const r = await listNotifications(me.id, { page, pageSize, unreadOnly: unread === "1" });
  return ok(r.items, { total: r.total, unread: r.unread, page, pageSize });
});

/** Deletes chosen notifications, or all that were read. Only ever the caller's own. */
export const DELETE = handler(async (req) => {
  const me = await requireUser();
  const b = await parseJson(req, z.union([z.object({ read: z.literal(true) }), z.object({ ids: z.array(id).min(1).max(100) })]));
  return ok({ deleted: await deleteNotifications(me.id, "read" in b ? "read" : b.ids) });
});
