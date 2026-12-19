import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "~/app";

export const ORIGIN = "https://rideprod-client-side.vercel.app";

/** The whole API on a free local port, with every middleware. */
export async function startServer() {
  const server: Server = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, stop: () => new Promise<void>((r) => server.close(() => r())) };
}
