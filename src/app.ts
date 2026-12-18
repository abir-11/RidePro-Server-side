import express, { type Request as ExReq, type Response as ExRes } from "express";
import { routes } from "./routes.gen";
import { fail } from "./lib/api";
import { checkHealth, VERSION } from "./lib/health";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type RouteFn = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** Converts an Express request into a standard Web Request for the route handlers. */
function toWebRequest(req: ExReq): Request {
  const host = req.get("host") ?? "localhost";
  const url = `${req.protocol}://${host}${req.originalUrl}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
    else headers.set(k, String(v));
  }
  const hasBody = !["GET", "HEAD"].includes(req.method) && Buffer.isBuffer(req.body) && req.body.length > 0;
  return new Request(url, { method: req.method, headers, body: hasBody ? new Uint8Array(req.body as Buffer) : undefined });
}

async function sendWebResponse(res: ExRes, r: Response) {
  res.status(r.status);
  r.headers.forEach((value, key) => {
    if (key.toLowerCase() !== "set-cookie") res.setHeader(key, value);
  });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  const buf = Buffer.from(await r.arrayBuffer());
  res.end(buf);
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback"); // the website proxies /api/* from the same machine
  app.use((_, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });
  // Raw body: each handler parses and validates its own JSON or multipart body.
  app.use("/api", express.raw({ type: () => true, limit: "12mb" }));

  const info = (_req: ExReq, res: ExRes) => {
    res.json({ success: true, message: "RidePro API is running", version: VERSION });
  };
  app.get("/", info);
  app.get("/api", info);

  // Liveness only: answers without touching the database.
  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // Readiness: checks PostgreSQL and Redis. 503 when the database is unreachable.
  app.get("/api/health", async (_req, res) => {
    const health = await checkHealth();
    res.setHeader("Cache-Control", "no-store");
    res.status(health.success ? 200 : 503).json(health);
  });

  for (const { path, mod } of routes) {
    for (const m of METHODS) {
      const fn = mod[m] as RouteFn | undefined;
      if (!fn) continue;
      app[m.toLowerCase() as "get"](path, async (req, res, next) => {
        try {
          const r = await fn(toWebRequest(req), { params: Promise.resolve(req.params as Record<string, string>) });
          await sendWebResponse(res, r);
        } catch (e) {
          next(e);
        }
      });
    }
  }

  app.use("/api", (_req, res) => {
    void sendWebResponse(res, fail("NOT_FOUND", "No such API endpoint.", 404));
  });
  app.use((err: unknown, _req: ExReq, res: ExRes, _next: () => void) => {
    void _next;
    const tooLarge = (err as { type?: string })?.type === "entity.too.large";
    if (!tooLarge) console.error("[api] unhandled", err);
    void sendWebResponse(res, tooLarge ? fail("PAYLOAD_TOO_LARGE", "The upload is too large.", 413) : fail("INTERNAL_ERROR", "Something went wrong. Please try again.", 500));
  });
  return app;
}
