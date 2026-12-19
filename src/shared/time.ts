/**
 * All schedules are in Bangladesh time (Asia/Dhaka, UTC+6, no daylight saving).
 * Dates are handled as "YYYY-MM-DD" strings and times as minutes from midnight.
 */
export const TZ = "Asia/Dhaka";

export const TZ_OFFSET_MINUTES = 6 * 60;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDateString(s: string) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** UTC instant for a Dhaka-local date + minutes from midnight. */
export function dhakaToUtc(date: string, minutes: number) {
  const base = Date.parse(`${date}T00:00:00Z`);
  return new Date(base + (minutes - TZ_OFFSET_MINUTES) * 60_000);
}

/** Dhaka-local date string for a UTC instant. */
export function utcToDhakaDate(d: Date) {
  return new Date(d.getTime() + TZ_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

export function utcToDhakaMinutes(d: Date) {
  const local = new Date(d.getTime() + TZ_OFFSET_MINUTES * 60_000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

/** 0 = Sunday … 6 = Saturday for a "YYYY-MM-DD" string. */
export function dayOfWeek(date: string) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function todayInDhaka() {
  return utcToDhakaDate(new Date());
}

export function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** A Date suitable for a Prisma @db.Date column. */
export function dateOnly(date: string) {
  return new Date(`${date}T00:00:00Z`);
}

export function minutesToLabel(m: number) {
  const h24 = Math.floor(m / 60);
  const mm = m % 60;
  const suffix = h24 >= 12 && h24 < 24 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mm.toString().padStart(2, "0")} ${suffix}`;
}

export function hhmmToMinutes(s: string) {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function minutesToHHMM(m: number) {
  return `${Math.floor(m / 60).toString().padStart(2, "0")}:${(m % 60).toString().padStart(2, "0")}`;
}

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function formatDhaka(d: Date, opts: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" }) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hourCycle: "h12", ...opts }).format(d).replace(/\b(am|pm)\b/, (m) => m.toUpperCase());
}

/** "Sat, 20 Dec 2026" in Bangladesh time. */
export const formatDhakaDate = (d: Date) => formatDhaka(d, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

/** "10:00 AM" in Bangladesh time. */
export const formatDhakaTime = (d: Date) => formatDhaka(d, { hour: "numeric", minute: "2-digit" });
