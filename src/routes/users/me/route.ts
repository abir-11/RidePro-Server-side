import { handler, ok, parseJson } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { profileSchema } from "~/lib/validations/misc";
import { safeUserSelect, updateProfile } from "~/services/users";

export const GET = handler(async () => {
  const me = await requireUser();
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: me.id },
    select: { ...safeUserSelect, profile: { include: { preferredArea: { include: { district: { include: { division: true } } } } } } },
  });
  return ok(user);
});

export const PATCH = handler(async (req) => {
  const me = await requireUser();
  const input = await parseJson(req, profileSchema);
  return ok(await updateProfile(me.id, input));
});
