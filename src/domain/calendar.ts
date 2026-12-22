// Shift calendar: occurrences, planned windows and period resolution
// (Undrd #359 shift calendar, ADR-0035 "periods resolve in the plant's timezone").

import type { Period, Plant, ResolvedPeriod, ShiftDef } from "./types";
import {
  addDays,
  dayLocal,
  localDate,
  localMidnight,
  parseClock,
  parseDate,
  weekdayOf,
  zonedToUtc,
} from "./time";

export interface Occurrence {
  shift_key: string;
  name: string;
  date: string; // local date the shift starts on
  start: number;
  end: number; // nominal end, breaks included
}

export interface PlannedWindow {
  start: number;
  end: number;
  shift_key: string;
}

export class PeriodError extends Error {
  constructor(
    readonly code: "no_current_shift" | "empty_period" | "bad_date",
    message: string,
  ) {
    super(message);
    this.name = "PeriodError";
  }
}

export function shiftKey(name: string, date: string): string {
  return `${name}|${date}`;
}

export function splitShiftKey(key: string): { name: string; date: string } {
  const i = key.lastIndexOf("|");
  return { name: key.slice(0, i), date: key.slice(i + 1) };
}

function at(plant: Plant, date: string, hhmm: string): number {
  const { year, month, day } = parseDate(date);
  const { hour, minute } = parseClock(hhmm);
  return zonedToUtc(year, month, day, hour, minute, plant.timezone);
}

/** The wall-clock time `hhmm` that falls first at or after `after`, on `date`
 *  or the day after. */
function nextAt(
  plant: Plant,
  date: string,
  hhmm: string,
  after: number,
): number {
  const t = at(plant, date, hhmm);
  return t >= after ? t : at(plant, addDays(date, 1), hhmm);
}

function occurrenceOf(plant: Plant, shift: ShiftDef, date: string): Occurrence {
  const start = at(plant, date, shift.start);
  const end = nextAt(plant, date, shift.end, start + 1);
  return {
    shift_key: shiftKey(shift.name, date),
    name: shift.name,
    date,
    start,
    end,
  };
}

/** Every shift occurrence that overlaps [from, to), by start time. */
export function occurrences(
  plant: Plant,
  from: number,
  to: number,
): Occurrence[] {
  const out: Occurrence[] = [];
  const first = addDays(localDate(from, plant.timezone), -1);
  const last = localDate(to, plant.timezone);
  for (let date = first; date <= last; date = addDays(date, 1)) {
    const { year, month, day } = parseDate(date);
    const weekday = weekdayOf(year, month, day);
    for (const shift of plant.shifts) {
      if (!shift.days.includes(weekday)) continue;
      const occ = occurrenceOf(plant, shift, date);
      if (occ.end > from && occ.start < to) out.push(occ);
    }
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

function shiftDef(plant: Plant, occ: Occurrence): ShiftDef {
  const def = plant.shifts.find((s) => s.name === occ.name);
  if (!def) throw new Error(`unknown shift ${occ.name}`);
  return def;
}

/** The occurrence's nominal span minus its breaks. */
function windowsOf(plant: Plant, occ: Occurrence): PlannedWindow[] {
  const def = shiftDef(plant, occ);
  const breaks = def.breaks
    .map((b) => {
      const start = nextAt(plant, occ.date, b.start, occ.start);
      const end = nextAt(plant, occ.date, b.end, start + 1);
      return { start, end };
    })
    .sort((a, b) => a.start - b.start);
  const out: PlannedWindow[] = [];
  let cursor = occ.start;
  for (const b of breaks) {
    if (b.start > cursor) {
      out.push({ start: cursor, end: b.start, shift_key: occ.shift_key });
    }
    cursor = Math.max(cursor, b.end);
  }
  if (occ.end > cursor) {
    out.push({ start: cursor, end: occ.end, shift_key: occ.shift_key });
  }
  return out;
}

/** Planned windows in [from, to), breaks removed, NOT cut at the plant clock. */
export function windowsBetween(
  plant: Plant,
  from: number,
  to: number,
): PlannedWindow[] {
  const out: PlannedWindow[] = [];
  for (const occ of occurrences(plant, from, to)) {
    for (const w of windowsOf(plant, occ)) {
      const start = Math.max(w.start, from);
      const end = Math.min(w.end, to);
      if (end > start) out.push({ start, end, shift_key: w.shift_key });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Planned windows in [from, to), breaks removed, cut at the plant clock. */
export function plannedWindows(
  plant: Plant,
  from: number,
  to: number,
): PlannedWindow[] {
  return windowsBetween(plant, from, Math.min(to, plant.now));
}

/** The occurrence containing `now` (breaks included), the latest-starting one. */
export function currentShift(plant: Plant, now: number): Occurrence | null {
  const found = occurrences(plant, now - 2 * 86400, now + 1).filter(
    (o) => o.start <= now && now < o.end,
  );
  return found.length ? found[found.length - 1] : null;
}

/** The latest occurrence that ended at or before `now`. */
export function previousShift(plant: Plant, now: number): Occurrence | null {
  const found = occurrences(plant, now - 3 * 86400, now).filter(
    (o) => o.end <= now,
  );
  if (!found.length) return null;
  return found.reduce((a, b) => (b.end > a.end ? b : a));
}

function shiftPeriod(
  plant: Plant,
  occ: Occurrence,
  now: number,
): ResolvedPeriod {
  return {
    from: occ.start,
    to: Math.min(occ.end, now),
    label: `${occ.name} shift, ${dayLocal(occ.start, plant.timezone)}`,
    shift_key: occ.shift_key,
  };
}

/** Resolve a period name (or a local date) to [from, to) in the plant's zone,
 *  clipped to the start of the data and to the clock. */
export function resolvePeriod(
  plant: Plant,
  period: Period,
  now: number,
): ResolvedPeriod {
  const tz = plant.timezone;
  let r: ResolvedPeriod;
  if (typeof period === "object") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(period.date)) {
      throw new PeriodError("bad_date", `Not a date: ${period.date}`);
    }
    const { year, month, day } = parseDate(period.date);
    const from = zonedToUtc(year, month, day, 0, 0, tz);
    const to = zonedToUtc(year, month, day + 1, 0, 0, tz);
    r = { from, to, label: dayLocal(from, tz) };
  } else if (period === "previous_shift") {
    const occ = previousShift(plant, now);
    if (!occ) throw new PeriodError("empty_period", "No shift has ended yet.");
    r = shiftPeriod(plant, occ, now);
  } else if (period === "current_shift") {
    const occ = currentShift(plant, now);
    if (!occ) {
      throw new PeriodError("no_current_shift", "No shift is running now.");
    }
    r = shiftPeriod(plant, occ, now);
  } else if (period === "today") {
    r = {
      from: localMidnight(now, tz),
      to: now,
      label: `Today, ${dayLocal(now, tz)}`,
    };
  } else {
    const first = addDays(localDate(now, tz), -6);
    const { year, month, day } = parseDate(first);
    r = {
      from: zonedToUtc(year, month, day, 0, 0, tz),
      to: now,
      label: `Last 7 days, ${dayLocal(zonedToUtc(year, month, day, 12, 0, tz), tz)} to ${dayLocal(now, tz)}`,
    };
  }
  if (r.to > now) r.to = now;
  if (r.from < plant.data_start) {
    r.from = plant.data_start;
    r.pre_event_stream = true;
  }
  if (r.to <= r.from) {
    throw new PeriodError("empty_period", "That period holds no data.");
  }
  return r;
}

/** The instant at which `seconds` of planned time have passed after `now`,
 *  walking forward through the planned windows. */
export function addPlannedTime(
  plant: Plant,
  now: number,
  seconds: number,
): number {
  let remaining = seconds;
  let cursor = now;
  const horizon = now + 120 * 86400;
  while (cursor < horizon) {
    const chunk = Math.min(cursor + 3 * 86400, horizon);
    for (const w of windowsBetween(plant, cursor, chunk)) {
      const len = w.end - w.start;
      if (remaining <= len) return w.start + remaining;
      remaining -= len;
    }
    cursor = chunk;
  }
  return horizon;
}
