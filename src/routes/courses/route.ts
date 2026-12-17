import { handler, ok } from "~/lib/api";
import { getCourseCatalog } from "~/services/public";

export const GET = handler(async () => ok(await getCourseCatalog()));
