import { z } from "zod";
import { handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { bikeSchema } from "~/lib/validations/misc";
import { deleteBike, restoreBike, updateBike } from "~/services/bikes";

export const PATCH = handler<{ id: string }>(async (req, { params }) => ok(await updateBike(await requireUser(["ADMIN"]), params.id, await parseJson(req, bikeSchema))));

/** Soft delete. Refused while open bookings use the bike. */
export const DELETE = handler<{ id: string }>(async (_req, { params }) => {
  await deleteBike(await requireUser(["ADMIN"]), params.id);
  return ok({ deleted: true });
});

export const POST = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  await parseJson(req, z.object({ action: z.literal("restore") }));
  await restoreBike(admin, params.id);
  return ok({ restored: true });
});
