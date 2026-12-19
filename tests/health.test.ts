import { afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { errorHandler } from "~/middlewares/error.middleware";
import { controller } from "~/shared/http";
import { checkHealth } from "~/modules/system/system.service";
import { migrations } from "~/migrations.gen";

afterEach(() => vi.restoreAllMocks());

describe("a database that is behind the code", () => {
  it("is healthy when every migration is applied", async () => {
    const h = await checkHealth();
    expect(h.success).toBe(true);
    expect(h.services.database).toMatchObject({ status: "up", pendingMigrations: 0 });
  });

  it("is reported by the health check", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    migrations.push("29990101000000_not_applied");
    try {
      const h = await checkHealth();
      expect(h.success).toBe(false);
      expect(h.services.database).toMatchObject({ status: "up", pendingMigrations: 1 });
      expect(log).toHaveBeenCalled();
    } finally {
      migrations.pop();
    }
  });

  it("logs the original error with the reference the visitor gets, and shows no details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const missing = Object.assign(new Error("The table `public.Bike` does not exist in the current database."), { code: "P2021" });
    const app = express().get("/api/views/home", controller(async () => { throw missing; })).use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/views/home?email=someone`);
    server.close();
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(body.error).toEqual({ code: "INTERNAL_ERROR", message: "Something went wrong. Please try again.", details: { ref: expect.any(String) } });
    const [line, original] = log.mock.calls[0]!;
    expect(line).toContain(`ref=${body.error.details.ref}`);
    expect(line).toContain("GET /api/views/home");
    expect(line).toContain("db:deploy");
    expect(line).not.toContain("someone");
    expect(original).toBe(missing);
  });
});
