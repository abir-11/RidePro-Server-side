import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendEmail } from "~/modules/email/email.service";
import { brandedHtml, brandedText, otpEmail, trainPassId, type MailContent } from "~/modules/email/email.templates";
import { startFakes } from "./fakes";

const mail = (to: string) => ({ to, subject: "Hi", text: "Body" });

describe("sendEmail", () => {
  let fakes: Awaited<ReturnType<typeof startFakes>>;
  let error: ReturnType<typeof vi.spyOn>;
  beforeAll(async () => void (fakes = await startFakes()));
  afterAll(() => fakes.stop());
  beforeEach(() => {
    fakes.mails.length = 0;
    error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fakes.state.mailDown = false;
  });

  it("sends from the Gmail account, under the RidePro name", async () => {
    expect((await sendEmail(mail("student@example.com"), "job-1")).status).toBe("accepted");
    expect(fakes.mails[0]).toMatchObject({ to: "student@example.com", from: '"RidePro" <ridepro@mail.test>', subject: "Hi", id: "<job-1@mail.test>" });
  });

  it("sends nothing without EMAIL_USER and EMAIL_PASS", async () => {
    vi.stubEnv("EMAIL_PASS", "");
    expect(await sendEmail(mail("student@example.com"))).toMatchObject({ status: "skipped" });
    expect(fakes.mails).toHaveLength(0);
  });

  it("does not send demo accounts' mail through Gmail, where it would bounce", async () => {
    vi.stubEnv("EMAIL_HOST", "smtp.gmail.com");
    for (const to of ["admin@ridepro.test", "a@example.com", "b@localhost"]) expect((await sendEmail(mail(to))).status).toBe("skipped");
  });

  it("tells temporary problems from final ones, and never logs the password", async () => {
    fakes.state.mailDown = true;
    expect(await sendEmail(mail("student@example.com"))).toMatchObject({ status: "failed", temporary: true });
    fakes.state.mailDown = false;
    vi.stubEnv("EMAIL_PASS", "wrong-app-password");
    expect(await sendEmail(mail("student@example.com"))).toMatchObject({ status: "failed", code: "EAUTH", temporary: false });
    expect(JSON.stringify(error.mock.calls)).not.toContain("wrong-app-password");
  });
});

describe("templates", () => {
  it("shows the code, its lifetime, and different words for signup and sign-in", () => {
    const signup = otpEmail({ name: "Rina <b>", code: "012345", minutes: 5, purpose: "SIGNUP" });
    expect(signup.subject).toBe("Your RidePro verification code");
    for (const part of [signup.html, signup.text]) expect(part).toContain("012345");
    expect(signup.html).toContain("expires in 5 minutes");
    expect(signup.html).toContain("Rina &lt;b&gt;");
    expect(signup.html).toContain("activate your account");
    expect(otpEmail({ name: "R", code: "1", minutes: 5, purpose: "GOOGLE" }).html).not.toContain("activate your account");
  });

  it("prints every detail of a Train Pass in HTML and in plain text, escaped", () => {
    const pass = { id: trainPassId("RP-7K2M9QXA"), bookingCode: "RP-7K2M9QXA", passenger: "Nadia <script>", route: "Mirpur, Dhaka", course: "Basic", date: "Sat, 20 Dec 2026", time: "10:00 AM to 11:00 AM", trainer: "Karim", trainerPhone: "01700000000", vehicle: "Yamaha FZ-S" };
    const c: MailContent = { title: "Your Train Pass is approved", lines: ["Hi"], pass };
    for (const v of ["TP-7K2M9QXA", "Mirpur, Dhaka", "Sat, 20 Dec 2026", "10:00 AM to 11:00 AM", "Approved", "Karim", "01700000000", "Yamaha FZ-S"]) {
      expect(brandedHtml(c)).toContain(v);
      expect(brandedText(c)).toContain(v);
    }
    expect(brandedHtml(c)).not.toContain("<script>");
  });
});
