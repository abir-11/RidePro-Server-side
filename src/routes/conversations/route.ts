import { z } from "zod";
import { created, handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { id } from "~/lib/validations/common";
import { listConversations, openConversation } from "~/services/chat";

const PEOPLE = ["USER", "TRAINER"] as const;

export const GET = handler(async () => ok(await listConversations(await requireUser([...PEOPLE]))));

/** Opens the conversation of one of the caller's bookings. */
export const POST = handler(async (req) => {
  const me = await requireUser([...PEOPLE]);
  const { bookingId } = await parseJson(req, z.object({ bookingId: id }));
  return created(await openConversation(me, bookingId));
});
