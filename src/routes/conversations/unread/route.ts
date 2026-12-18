import { handler, ok } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { unreadMessages } from "~/services/chat";

export const GET = handler(async () => ok({ unread: await unreadMessages(await requireUser()) }));
