import { dayOfWeek } from "~/shared/time";

/** Shapes of the Availability / AvailabilitySlot rows the generator needs (kept Prisma-free so the browser can preview slots). */
type Rule = { dayOfWeek: number; startMinute: number; endMinute: number; slotMinutes: number; bufferMinutes: number; breakStartMinute: number | null; breakEndMinute: number | null; isActive: boolean };

type Override = { startMinute: number; endMinute: number; type: "EXTRA" | "BLOCKED" };

type Window = { start: number; end: number };

function subtract(windows: Window[], cut: Window): Window[] {
  const out: Window[] = [];
  for (const w of windows) {
    if (cut.end <= w.start || cut.start >= w.end) {
      out.push(w);
      continue;
    }
    if (cut.start > w.start) out.push({ start: w.start, end: cut.start });
    if (cut.end < w.end) out.push({ start: cut.end, end: w.end });
  }
  return out;
}

/** The trainer's open time on a date (weekly rules + extras − breaks − blocked), merged into continuous windows. */
export function openWindows(params: { date: string; rules: Rule[]; overrides: Override[] }): Window[] {
  const dow = dayOfWeek(params.date);
  let windows: Window[] = [];
  for (const r of params.rules) {
    if (!r.isActive || r.dayOfWeek !== dow) continue;
    const w = [{ start: r.startMinute, end: r.endMinute }];
    windows.push(...(r.breakStartMinute != null && r.breakEndMinute != null ? subtract(w, { start: r.breakStartMinute, end: r.breakEndMinute }) : w));
  }
  for (const o of params.overrides) if (o.type === "EXTRA") windows.push({ start: o.startMinute, end: o.endMinute });
  for (const o of params.overrides) if (o.type === "BLOCKED") windows = subtract(windows, { start: o.startMinute, end: o.endMinute });
  const merged: Window[] = [];
  for (const w of windows.sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else merged.push({ ...w });
  }
  return merged;
}

/**
 * Pure slot generator: expands weekly rules + date overrides into session
 * slots for one date. Breaks and blocked ranges remove time; sessions never
 * straddle a break. Extra windows use the trainer's default session length.
 */
export function generateSlots(params: {
  date: string;
  rules: Rule[];
  overrides: Override[];
  defaultSlotMinutes: number;
}): { startMinute: number; endMinute: number }[] {
  const dow = dayOfWeek(params.date);
  const blocked = params.overrides.filter((o) => o.type === "BLOCKED");
  const segments: { windows: Window[]; slot: number; buffer: number }[] = [];

  for (const r of params.rules.filter((r) => r.isActive && r.dayOfWeek === dow)) {
    let windows: Window[] = [{ start: r.startMinute, end: r.endMinute }];
    if (r.breakStartMinute != null && r.breakEndMinute != null) windows = subtract(windows, { start: r.breakStartMinute, end: r.breakEndMinute });
    segments.push({ windows, slot: r.slotMinutes, buffer: r.bufferMinutes });
  }
  for (const o of params.overrides.filter((o) => o.type === "EXTRA")) {
    segments.push({ windows: [{ start: o.startMinute, end: o.endMinute }], slot: params.defaultSlotMinutes, buffer: 0 });
  }

  const slots = new Map<number, { startMinute: number; endMinute: number }>();
  for (const seg of segments) {
    let windows = seg.windows;
    for (const b of blocked) windows = subtract(windows, { start: b.startMinute, end: b.endMinute });
    for (const w of windows) {
      for (let t = w.start; t + seg.slot <= w.end; t += seg.slot + seg.buffer) {
        if (!slots.has(t)) slots.set(t, { startMinute: t, endMinute: t + seg.slot });
      }
    }
  }
  // Drop slots that overlap an earlier kept slot (from overlapping rules).
  const sorted = [...slots.values()].sort((a, b) => a.startMinute - b.startMinute);
  const result: typeof sorted = [];
  for (const s of sorted) {
    const last = result[result.length - 1];
    if (!last || s.startMinute >= last.endMinute) result.push(s);
  }
  return result;
}
