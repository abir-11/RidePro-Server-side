import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));

import { sendEmail } from "~/lib/email";

const mail = (to: string) => ({ to, subject: "Hi", text: "Body" });

describe("sendEmail", () => {
  beforeEach(() => {
    send.mockReset().mockResolvedValue({ data: { id: "e1" }, error: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("RESEND_API_KEY", "re_secret");
    vi.stubEnv("EMAIL_FROM", "RidePro <onboarding@resend.dev>");
    vi.stubEnv("EMAIL_TEST_RECIPIENT", "owner@example.com");
    vi.stubEnv("EMAIL_DOMAIN_VERIFIED", "false");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("sends only to the test recipient while no domain is verified", async () => {
    expect(await sendEmail(mail("Owner@example.com"))).toEqual({ status: "accepted", id: "e1" });
    expect((await sendEmail(mail("student@example.com"))).status).toBe("skipped");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends nothing in production until a custom domain is verified", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect((await sendEmail(mail("owner@example.com"))).status).toBe("skipped");
    // The flag alone is not enough while the sender is Resend's shared testing domain.
    vi.stubEnv("EMAIL_DOMAIN_VERIFIED", "true");
    expect((await sendEmail(mail("owner@example.com"))).status).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
    vi.stubEnv("EMAIL_FROM", "RidePro <no-reply@ridepro.example>");
    expect((await sendEmail(mail("student@example.com"))).status).toBe("accepted");
  });

  it("returns provider and network errors without throwing or leaking the key", async () => {
    send.mockResolvedValueOnce({ data: null, error: { name: "validation_error", message: "bad key re_secret" } });
    expect(await sendEmail(mail("owner@example.com"))).toEqual({ status: "failed", code: "validation_error", error: "bad key [redacted]" });
    send.mockRejectedValueOnce(new Error("offline"));
    expect(await sendEmail(mail("owner@example.com"))).toMatchObject({ status: "failed", error: "offline" });
  });
});
