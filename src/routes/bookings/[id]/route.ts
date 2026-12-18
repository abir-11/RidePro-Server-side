import { handler, ok, parseJson } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { bookingActionSchema } from "~/lib/validations/booking";
import { changeBike, assignTrainer, cancelBooking, completeSession, confirmBooking, getBookingForActor, rejectBooking, scheduleSession, unassignTrainer } from "~/services/bookings";

export const GET = handler<{ id: string }>(async (_req, { params }) => {
  const me = await requireUser();
  return ok(await getBookingForActor(me, params.id));
});

/** Every action re-checks role, ownership and status in the service. Assigning and confirming are admin-only. */
export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const me = await requireUser();
  await enforceRateLimit(`booking-action:${me.id}`, 120, 60 * 60);
  const body = await parseJson(req, bookingActionSchema);
  switch (body.action) {
    case "assign":
      await assignTrainer(me, params.id, body);
      break;
    case "unassign":
      await unassignTrainer(me, params.id, body.note);
      break;
    case "confirm":
      await confirmBooking(me, params.id);
      break;
    case "change-bike":
      await changeBike(me, params.id, body.bikeId);
      break;
    case "reject":
      await rejectBooking(me, params.id, body.reason);
      break;
    case "cancel":
      await cancelBooking(me, params.id, body.reason);
      break;
    case "complete":
      await completeSession(me, params.id, { feedback: body.feedback, progressScore: body.progressScore });
      break;
    case "schedule":
      await scheduleSession(me, params.id, { date: body.date, startMinute: body.startMinute });
      break;
  }
  return ok(await getBookingForActor(me, params.id));
});
