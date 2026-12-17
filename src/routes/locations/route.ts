import { handler, ok } from "~/lib/api";
import { getLocationTree } from "~/services/public";

export const GET = handler(async () => ok(await getLocationTree()));
