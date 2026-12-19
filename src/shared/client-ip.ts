import type { Request } from "express";
import { timingSafeEqual } from "node:crypto";
import { env } from "~/config/env";

/**
 * The visitor's address, for rate limits. When the website runs on another host, proxies in between
 * replace X-Forwarded-For, so the website sends the address itself, proven by PROXY_SECRET.
 */
export function clientIp(req: Pick<Request, "get">) {
  const given = req.get("x-ridepro-proxy") ?? "", secret = env.proxySecret;
  if (secret && given.length === secret.length && timingSafeEqual(Buffer.from(given), Buffer.from(secret))) {
    const ip = req.get("x-ridepro-client-ip")?.trim();
    if (ip) return ip.slice(0, 64);
  }
  return req.get("x-forwarded-for")?.split(",")[0]?.trim() || req.get("x-real-ip") || "unknown";
}
