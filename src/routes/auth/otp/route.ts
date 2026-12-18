import { handler, ok } from "~/lib/api";
import { challengeStatus } from "~/services/otp";

/** The waiting code step of this browser: masked email and timers. */
export const GET = handler(async (req) => ok(await challengeStatus(req), undefined, 200, { "Cache-Control": "no-store" }));
