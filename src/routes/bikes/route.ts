import { handler, ok } from "~/lib/api";
import { getPublicBikes } from "~/services/bikes";

export const GET = handler(async () => ok(await getPublicBikes()));
