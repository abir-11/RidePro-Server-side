import { closeAccount, createStudent, editUser, restoreAccount, setModerator } from "~/modules/admin/admin.service";
import type { adminUserSchema, userStatusSchema } from "~/modules/admin/admin.validation";
import { clientIp } from "~/shared/client-ip";
import { bodyOf, controller, created, fileOf, ok, page, queryOf, userOf } from "~/shared/http";
import { publicImage, validateUpload } from "~/shared/storage";
import * as users from "./user.service";
import type { profileSchema, settingsSchema, userActionSchema, userListQuery } from "./user.validation";

export const me = controller(async (req) => ok(await users.getMyAccount(userOf(req).id)));

export const updateMe = controller(async (req) => ok(await users.updateProfile(userOf(req).id, bodyOf<typeof profileSchema>(req))));

export const updateSettings = controller(async (req) => {
  const { emailNotifications } = bodyOf<typeof settingsSchema>(req);
  await users.setEmailNotifications(userOf(req).id, emailNotifications);
  return ok({ emailNotifications });
});

export const uploadAvatar = controller(async (req) => {
  await users.setAvatar(userOf(req).id, await validateUpload(fileOf(req), "image", 2 * 1024 * 1024));
  return ok({ updated: true, version: Date.now() });
});

/** Avatars are public profile images, not private documents. */
export const avatar = controller(async (req) => publicImage(await users.getAvatarKey(req.params.id!), "avatars", "public, max-age=300"));

// ───────────────────────── For administrators ─────────────────────────

export const list = controller(async (req) => page(await users.listUsers(queryOf<typeof userListQuery>(req))));

/** Adds a student account. The person opens it by signing up, or with Google, using the same email address. */
export const create = controller(async (req) => created(await createStudent(userOf(req), bodyOf<typeof adminUserSchema>(req), clientIp(req))));

export const get = controller(async (req) => ok(await users.getUserWithBookings(req.params.id!)));

export const setStatus = controller(async (req) => {
  const input = bodyOf<typeof userStatusSchema>(req);
  await users.setUserStatus(userOf(req), req.params.id!, input, clientIp(req));
  return ok({ id: req.params.id, status: input.status });
});

export const update = controller(async (req) => {
  await editUser(userOf(req), req.params.id!, bodyOf<typeof adminUserSchema>(req), clientIp(req));
  return ok({ updated: true });
});

/** Closes the account (soft delete) and ends its sessions. */
export const close = controller(async (req) => {
  await closeAccount(userOf(req), req.params.id!, clientIp(req));
  return ok({ deleted: true });
});

export const act = controller(async (req) => {
  const a = bodyOf<typeof userActionSchema>(req);
  if (a.action === "restore") await restoreAccount(userOf(req), req.params.id!, clientIp(req));
  else await setModerator(userOf(req), req.params.id!, a.allowed, clientIp(req));
  return ok({ updated: true });
});
