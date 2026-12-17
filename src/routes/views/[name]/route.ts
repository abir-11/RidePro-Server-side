import { z } from "zod";
import { handler, ok } from "~/lib/api";
import { notFound } from "~/lib/errors";
import { getSessionUser, requireUser } from "~/lib/session";
import { views } from "~/views";

const query = z.record(z.string().max(200));

/** GET /api/views/:name?…: the data one website screen needs, after a server-side role check. */
export const GET = handler<{ name: string }>(async (req, { params }) => {
  const view = (views as Record<string, { access: unknown; load: (me: unknown, q: Record<string, string>) => Promise<unknown> }>)[params.name];
  if (!view || !Object.hasOwn(views, params.name)) throw notFound("Unknown view.");
  const q = query.parse(Object.fromEntries(new URL(req.url).searchParams));
  const me = view.access === "public" ? null : view.access === "optional" ? await getSessionUser() : await requireUser(view.access as never);
  return ok(await view.load(me, q), undefined, 200, { "Cache-Control": "private, no-store" });
});
