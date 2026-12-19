import { clientIp } from "~/shared/client-ip";
import { bodyOf, controller, created, ok, queryOf, userOf } from "~/shared/http";
import * as notifications from "./notification.service";
import type { announcementSchema, deleteNotificationsSchema, markReadSchema, notificationListQuery } from "./notification.validation";

export const list = controller(async (req) => {
  const { page, pageSize, unread } = queryOf<typeof notificationListQuery>(req);
  const r = await notifications.listNotifications(userOf(req).id, { page, pageSize, unreadOnly: unread === "1" });
  return ok(r.items, { total: r.total, unread: r.unread, page, pageSize });
});

export const markRead = controller(async (req) => {
  const b = bodyOf<typeof markReadSchema>(req);
  return ok({ updated: await notifications.markRead(userOf(req).id, "all" in b ? "all" : b.ids) });
});

/** Deletes chosen notifications, or all that were read. Only ever the caller's own. */
export const remove = controller(async (req) => {
  const b = bodyOf<typeof deleteNotificationsSchema>(req);
  return ok({ deleted: await notifications.deleteNotifications(userOf(req).id, "read" in b ? "read" : b.ids) });
});

export const listAnnouncements = controller(async () => ok(await notifications.listAnnouncements()));

export const announce = controller(async (req) => created(await notifications.sendAnnouncement(userOf(req), bodyOf<typeof announcementSchema>(req))));

export const deleteAnnouncement = controller(async (req) => {
  await notifications.deleteAnnouncement(userOf(req), req.params.id!, clientIp(req));
  return ok({ deleted: true });
});
