import { describe, expect, it } from "vitest";
import { generateSlots } from "~/modules/availability/availability.slots";
import { dhakaToUtc, utcToDhakaDate, utcToDhakaMinutes, isDateString, minutesToLabel } from "~/shared/time";
import { hashPassword, verifyPassword, BCRYPT_COST } from "~/shared/password";
import { sniffMime, validateUpload } from "~/shared/storage";
import { canAccessPath } from "~/shared/permissions";
import { registerSchema } from "~/modules/auth/auth.validation";
import { bdPhone } from "~/shared/validation";

describe("time helpers (Asia/Dhaka)", () => {
  it("converts local Dhaka time to UTC and back", () => {
    const d = dhakaToUtc("2026-05-10", 9 * 60);
    expect(d.toISOString()).toBe("2026-05-10T03:00:00.000Z");
    expect(utcToDhakaDate(d)).toBe("2026-05-10");
    expect(utcToDhakaMinutes(d)).toBe(540);
    expect(dhakaToUtc("2026-05-10", 2 * 60).toISOString()).toBe("2026-05-09T20:00:00.000Z");
  });
  it("validates dates and formats labels", () => {
    expect(isDateString("2026-02-30")).toBe(false);
    expect(isDateString("2026-02-28")).toBe(true);
    expect(minutesToLabel(14 * 60 + 30)).toBe("2:30 PM");
    expect(minutesToLabel(0)).toBe("12:00 AM");
  });
});

describe("slot generation", () => {
  const rule = { dayOfWeek: 0, startMinute: 540, endMinute: 720, slotMinutes: 60, bufferMinutes: 0, breakStartMinute: null, breakEndMinute: null, isActive: true };
  // 2026-05-10 is a Sunday
  it("splits a window into sessions", () => {
    const s = generateSlots({ date: "2026-05-10", rules: [rule], overrides: [], defaultSlotMinutes: 60 });
    expect(s.map((x) => x.startMinute)).toEqual([540, 600, 660]);
  });
  it("respects breaks, buffers and other days", () => {
    const s = generateSlots({ date: "2026-05-10", rules: [{ ...rule, endMinute: 1020, bufferMinutes: 15, breakStartMinute: 780, breakEndMinute: 840 }], overrides: [], defaultSlotMinutes: 60 });
    expect(s.map((x) => x.startMinute)).toEqual([540, 615, 690, 840, 915]);
    expect(generateSlots({ date: "2026-05-11", rules: [rule], overrides: [], defaultSlotMinutes: 60 })).toEqual([]);
  });
  it("applies blocked ranges, whole-day blocks and extra windows", () => {
    const blocked = generateSlots({ date: "2026-05-10", rules: [rule], overrides: [{ type: "BLOCKED", startMinute: 600, endMinute: 660 }], defaultSlotMinutes: 60 });
    expect(blocked.map((x) => x.startMinute)).toEqual([540, 660]);
    expect(generateSlots({ date: "2026-05-10", rules: [rule], overrides: [{ type: "BLOCKED", startMinute: 0, endMinute: 1440 }], defaultSlotMinutes: 60 })).toEqual([]);
    const extra = generateSlots({ date: "2026-05-11", rules: [rule], overrides: [{ type: "EXTRA", startMinute: 900, endMinute: 1020 }], defaultSlotMinutes: 60 });
    expect(extra.map((x) => x.startMinute)).toEqual([900, 960]);
  });
});

describe("password hashing", () => {
  it("hashes with bcrypt and never stores plain text", async () => {
    const hash = await hashPassword("S3cret!pass");
    expect(hash).not.toContain("S3cret");
    expect(hash.startsWith(`$2b$${BCRYPT_COST}$`) || hash.startsWith(`$2a$${BCRYPT_COST}$`)).toBe(true);
    expect(await verifyPassword("S3cret!pass", hash)).toBe(true);
    expect(await verifyPassword("wrong", hash)).toBe(false);
  });
});

describe("upload validation", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  it("sniffs real content type", () => {
    expect(sniffMime(png)).toBe("image/png");
    expect(sniffMime(Buffer.from("%PDF-1.4"))).toBe("application/pdf");
    expect(sniffMime(Buffer.from("<script>"))).toBeNull();
  });
  it("accepts a valid file", async () => {
    const f = new File([png], "nid.png", { type: "image/png" });
    const v = await validateUpload(f, "document");
    expect(v.mime).toBe("image/png");
  });
  it("rejects wrong extension, spoofed MIME, disallowed type and oversized files", async () => {
    await expect(validateUpload(new File([png], "nid.pdf", { type: "image/png" }), "document")).rejects.toThrow(/extension/);
    await expect(validateUpload(new File([Buffer.from("<html>")], "x.png", { type: "image/png" }), "document")).rejects.toThrow(/content/);
    await expect(validateUpload(new File([png], "x.exe", { type: "application/x-msdownload" }), "document")).rejects.toThrow(/not allowed/);
    await expect(validateUpload(new File([Buffer.from("%PDF-1.4")], "x.pdf", { type: "application/pdf" }), "image")).rejects.toThrow(/not allowed/);
    await expect(validateUpload(new File([Buffer.alloc(2048, 1)], "x.png", { type: "image/png" }), "document", 1024)).rejects.toThrow(/MB or smaller/);
  });
});

describe("role permissions", () => {
  it("keeps each dashboard to its own role", () => {
    expect(canAccessPath("USER", "/dashboard/user/bookings")).toBe(true);
    expect(canAccessPath("USER", "/dashboard/trainer")).toBe(false);
    expect(canAccessPath("TRAINER", "/dashboard/admin/users")).toBe(false);
    expect(canAccessPath("TRAINER", "/dashboard/trainer/availability")).toBe(true);
    expect(canAccessPath("ADMIN", "/dashboard/admin")).toBe(true);
    expect(canAccessPath(undefined, "/dashboard/user")).toBe(false);
    expect(canAccessPath(undefined, "/trainers")).toBe(true);
  });
});

describe("validation", () => {
  it("normalises Bangladesh phone numbers", () => {
    expect(bdPhone.parse("+8801712345678")).toBe("01712345678");
    expect(bdPhone.parse("01712-345678")).toBe("01712345678");
    expect(bdPhone.safeParse("12345").success).toBe(false);
  });
  it("requires matching strong passwords on registration", () => {
    const base = { name: "Test", email: "a@b.co", };
    expect(registerSchema.safeParse({ ...base, password: "weak", confirmPassword: "weak" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...base, password: "Strong123!", confirmPassword: "Strong124!" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...base, password: "Strong123!", confirmPassword: "Strong123!" }).success).toBe(true);
  });
});
