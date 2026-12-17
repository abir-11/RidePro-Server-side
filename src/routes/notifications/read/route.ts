import { z } from "zod";
import { handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { id } from "~/lib/validations/common";
import { markRead } from "~/services/notifications";

const body = z.union([z.object({ all: z.literal(true) }), z.object({ ids: z.array(id).min(1).max(100) })]);

export const POST = handler(async (req) => {
  const me = await requireUser();
  const b = await parseJson(req, body);
  const count = await markRead(me.id, "all" in b ? "all" : b.ids);
  return ok({ updated: count });
});
