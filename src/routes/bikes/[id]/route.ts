import { handler, ok } from "~/lib/api";
import { getPublicBike } from "~/services/bikes";

/** One bike by its slug, with its courses and trainers. */
export const GET = handler<{ id: string }>(async (_req, { params }) => ok(await getPublicBike(params.id)));
