import type { applicationSettingsSchema } from "~/modules/application/application.validation";
import { bodyOf, controller, ok, userOf } from "~/shared/http";
import * as settings from "./settings.service";
import type { messagingSettingsSchema, platformSettingsSchema } from "./settings.validation";

export const getPlatform = controller(async () => ok(await settings.getSettings()));

export const updatePlatform = controller(async (req) => {
  const input = bodyOf<typeof platformSettingsSchema>(req);
  await settings.updateSettings(userOf(req), input);
  return ok(input);
});

export const updateMessaging = controller(async (req) => {
  const input = bodyOf<typeof messagingSettingsSchema>(req);
  await settings.updateMessagingSettings(userOf(req), input);
  return ok(input);
});

export const getApplication = controller(async () => ok(await settings.getApplicationSettings()));

export const updateApplication = controller(async (req) => {
  const input = bodyOf<typeof applicationSettingsSchema>(req);
  await settings.updateApplicationSettings(userOf(req), input);
  return ok(input);
});
