import { handler, ok } from "~/lib/api";
import { getPublicTrainer } from "~/services/trainers";

export const GET = handler<{ slug: string }>(async (_req, { params }) => ok(await getPublicTrainer(params.slug)));
