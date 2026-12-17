import { created, handler, parseJson } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { badRequest } from "~/lib/errors";
import { dateOnly, dhakaToUtc, todayInDhaka } from "~/lib/time";
import { slotOverrideSchema } from "~/lib/validations/trainer";
import { ACTIVE_STATUSES } from "~/services/availability";
import { getTrainerProfileByUser } from "~/services/trainers";

export const POST = handler(async (req) => {
  const me = await requireUser(["TRAINER"]);
  const t = await getTrainerProfileByUser(me.id);
  const input = await parseJson(req, slotOverrideSchema);
  if (input.date < todayInDhaka()) throw badRequest("Choose today or a future date.");
  let warning: string | undefined;
  if (input.type === "BLOCKED") {
    const clashes = await prisma.booking.count({
      where: { trainerId: t.id, status: { in: ACTIVE_STATUSES }, startAt: { lt: dhakaToUtc(input.date, input.endMinute) }, endAt: { gt: dhakaToUtc(input.date, input.startMinute) } },
    });
    if (clashes) warning = `${clashes} existing booking(s) fall in this blocked time. They are not cancelled automatically.`;
  }
  const row = await prisma.availabilitySlot.create({ data: { trainerId: t.id, date: dateOnly(input.date), startMinute: input.startMinute, endMinute: input.endMinute, type: input.type, reason: input.reason } });
  return created({ ...row, warning });
});
