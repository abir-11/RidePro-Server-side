import express from "express";
import { corsPolicy } from "~/config/cors";
import { csrf } from "~/middlewares/csrf.middleware";
import { errorHandler, notFoundHandler } from "~/middlewares/error.middleware";
import { webhookRoutes } from "~/modules/messaging/messaging.route";
import { publicSystemRoutes } from "~/modules/system/system.route";
import { apiRoutes } from "./routes";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");
  app.set("trust proxy", "loopback"); // the website proxies /api/* from the same machine
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  // For monitors, schedulers and providers: no browser, so no CORS, cookies or CSRF check.
  app.use(publicSystemRoutes);
  app.use("/api", webhookRoutes);

  app.use("/api", corsPolicy, csrf, express.json({ limit: "1mb" }), apiRoutes, notFoundHandler);
  app.use(errorHandler);
  return app;
}
