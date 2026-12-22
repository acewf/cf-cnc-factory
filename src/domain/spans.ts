// Interval spans: runs, stops, small stops and no-data inside planned time.
// A port of the ADR-0035 subset described in docs/DEFINITIONS.md (Undrd
// ADR-0035 OEE definitions, "Spans"), over the demo's interval shape.

import type { Interval } from "./types";
import type { PlannedWindow } from "./calendar";

export const NON_RUNNING = new Set(["stopped", "alarm", "other"]);
export const NO_DATA = new Set(["no_data", "disconnected"]);
export const UNSCHEDULED = "unscheduled";
const EPS = 1e-9;

export interface ProgramTotals {
  run_s: number;
  parts: number;
  rated_run_s: number;
  earned_s: number;
  ideal_s: number | null;
  ideal_source: string | null;
  small_stop_s: number;
  rated_small_stop_s: number;
}

export interface Totals {
  planned_s: number;
  unscheduled_run_s: number;
  run_s: number;
  stop_s: number;
  small_stop_s: number;
  no_data_s: number;
  excluded_s: number;
  parts: number;
  no_data_spans: number;
  starts_at: number | null;
  /** keyed by NC program number, "null" for time no program owns */
  programs: Record<string, ProgramTotals>;
}

export interface SpanStop {
  start_event_id: number;
  started_at: number;
  ended_at: number | null;
  planned_from: number;
  planned_s: number;
  states: Record<string, number>;
}

export interface NoDataSpan {
  start_event_id: number;
  start: number;
  end: number;
  planned_s: number;
}

export interface Spans {
  byShift: Record<string, Totals>;
  stops: SpanStop[];
  noDataSpans: NoDataSpan[];
  openRun: boolean;
}

export interface OccurrenceBounds {
  shift_key: string;
  start: number;
  end: number;
}

export function emptyProgram(): ProgramTotals {
  return {
    run_s: 0,
    parts: 0,
    rated_run_s: 0,
    earned_s: 0,
    ideal_s: null,
    ideal_source: null,
    small_stop_s: 0,
    rated_small_stop_s: 0,
  };
}

export function emptyTotals(): Totals {
  return {
    planned_s: 0,
    unscheduled_run_s: 0,
    run_s: 0,
    stop_s: 0,
    small_stop_s: 0,
    no_data_s: 0,
    excluded_s: 0,
    parts: 0,
    no_data_spans: 0,
    starts_at: null,
    programs: {},
  };
}

export function programKey(n: number | null): string {
  return n === null ? "null" : String(n);
}

export function programOf(t: Totals, n: number | null): ProgramTotals {
  const key = programKey(n);
  return (t.programs[key] ??= emptyProgram());
}

export function addTotals(into: Totals, other: Totals): void {
  into.planned_s += other.planned_s;
  into.unscheduled_run_s += other.unscheduled_run_s;
  into.run_s += other.run_s;
  into.stop_s += other.stop_s;
  into.small_stop_s += other.small_stop_s;
  into.no_data_s += other.no_data_s;
  into.excluded_s += other.excluded_s;
  into.parts += other.parts;
  into.no_data_spans += other.no_data_spans;
  if (other.starts_at !== null) {
    into.starts_at =
      into.starts_at === null
        ? other.starts_at
        : Math.min(into.starts_at, other.starts_at);
  }
  for (const [key, theirs] of Object.entries(other.programs)) {
    const mine = (into.programs[key] ??= emptyProgram());
    mine.run_s += theirs.run_s;
    mine.parts += theirs.parts;
    mine.rated_run_s += theirs.rated_run_s;
    mine.earned_s += theirs.earned_s;
    mine.small_stop_s += theirs.small_stop_s;
    mine.rated_small_stop_s += theirs.rated_small_stop_s;
    if (theirs.ideal_s !== null) {
      mine.ideal_s = theirs.ideal_s;
      mine.ideal_source = theirs.ideal_source;
    }
  }
}

/** Which shift occurrence an instant belongs to: the planned window that
 *  contains it, else the latest-starting occurrence whose nominal bounds do,
 *  else UNSCHEDULED. */
export class ShiftIndex {
  private readonly wins: PlannedWindow[];
  private readonly occs: OccurrenceBounds[];

  constructor(
    windows: Iterable<PlannedWindow>,
    occurrences: Iterable<OccurrenceBounds> = [],
  ) {
    this.wins = [...windows].sort((a, b) => a.start - b.start || a.end - b.end);
    this.occs = [...occurrences].sort(
      (a, b) => a.start - b.start || a.end - b.end,
    );
  }

  key(ts: number): string {
    for (let i = this.wins.length - 1; i >= 0; i--) {
      const w = this.wins[i];
      if (w.start <= ts) {
        if (ts < w.end) return w.shift_key;
        break;
      }
    }
    for (let i = this.occs.length - 1; i >= 0; i--) {
      const o = this.occs[i];
      if (o.start <= ts && ts < o.end) return o.shift_key;
    }
    return UNSCHEDULED;
  }

  /** [a, b) cut at the bounds of the occurrences reaching into it. */
  pieces(a: number, b: number): { key: string; s: number; e: number }[] {
    const cuts = new Set<number>([a, b]);
    for (const o of this.occs) {
      for (const t of [o.start, o.end]) if (t > a && t < b) cuts.add(t);
    }
    const ordered = [...cuts].sort((x, y) => x - y);
    const out: { key: string; s: number; e: number }[] = [];
    for (let i = 0; i + 1 < ordered.length; i++) {
      const s = ordered[i];
      const e = ordered[i + 1];
      out.push({ key: this.keyOutside((s + e) / 2), s, e });
    }
    return out;
  }

  private keyOutside(ts: number): string {
    for (let i = this.occs.length - 1; i >= 0; i--) {
      const o = this.occs[i];
      if (o.start <= ts && ts < o.end) return o.shift_key;
    }
    return UNSCHEDULED;
  }
}

export interface SpanOptions {
  /** where knowledge ends (the clock): a run reaching it is open */
  observedUntil?: number;
  /** start_event_ids of stops classified as not scheduled */
  excluded?: ReadonlySet<number>;
  /** the shifts' nominal bounds, for running time outside the windows */
  occurrences?: Iterable<OccurrenceBounds>;
}

/** Split [from, to) into running, stops, small stops, no-data and unscheduled
 *  run, inside planned time. `intervals` are the timeline's, in order, and
 *  `windows` must cover every run that may reach past the slice: a run of
 *  non-running intervals is judged whole against `minStopS`, wherever the slice
 *  cuts it, and only the part inside the slice is counted. */
export function deriveSpans(
  intervals: readonly Interval[],
  windows: readonly PlannedWindow[],
  from: number,
  to: number,
  minStopS: number,
  opts: SpanOptions = {},
): Spans {
  const wins = [...windows].sort((a, b) => a.start - b.start);
  const excluded = opts.excluded ?? new Set<number>();
  const shifts = new ShiftIndex([], opts.occurrences ?? []);
  const byShift: Record<string, Totals> = {};
  const stops: SpanStop[] = [];
  const noDataSpans: NoDataSpan[] = [];

  const totals = (key: string, at: number): Totals => {
    const t = (byShift[key] ??= emptyTotals());
    t.starts_at = t.starts_at === null ? at : Math.min(t.starts_at, at);
    return t;
  };
  const slices = (a: number, b: number) => {
    const out: { key: string; s: number; e: number }[] = [];
    for (const w of wins) {
      if (w.start >= b) break;
      const s = Math.max(w.start, a);
      const e = Math.min(w.end, b);
      if (e > s) out.push({ key: w.shift_key, s, e });
    }
    return out;
  };
  const outside = (a: number, b: number) => {
    const out: { key: string; s: number; e: number }[] = [];
    let cursor = a;
    for (const sl of slices(a, b)) {
      if (sl.s > cursor) out.push(...shifts.pieces(cursor, sl.s));
      cursor = sl.e;
    }
    if (cursor < b) out.push(...shifts.pieces(cursor, b));
    return out;
  };
  const plannedIn = (a: number, b: number) =>
    slices(a, b).reduce((n, x) => n + (x.e - x.s), 0);

  const n = intervals.length;
  let lo = intervals.findIndex((iv) => iv.end > from);
  if (lo < 0) lo = n;
  let hi = intervals.findIndex((iv) => iv.start >= to);
  if (hi < 0) hi = n;
  // follow a non-running run out of the slice on both sides
  if (lo < hi && NON_RUNNING.has(intervals[lo].state)) {
    while (lo > 0 && NON_RUNNING.has(intervals[lo - 1].state)) lo--;
  }
  if (lo < hi && NON_RUNNING.has(intervals[hi - 1].state)) {
    while (hi < n && NON_RUNNING.has(intervals[hi].state)) hi++;
  }

  let openRun = false;
  let i = lo;
  while (i < hi) {
    const iv = intervals[i];
    const a = Math.max(iv.start, from);
    const b = Math.min(iv.end, to);
    if (iv.state === "running") {
      if (b > a) {
        for (const { key, s, e } of slices(a, b)) {
          const t = totals(key, s);
          t.planned_s += e - s;
          t.run_s += e - s;
          programOf(t, iv.program_number).run_s += e - s;
        }
        for (const { key, s, e } of outside(a, b)) {
          if (e - s > EPS) {
            const t = totals(key, s);
            t.planned_s += e - s;
            t.unscheduled_run_s += e - s;
            t.run_s += e - s;
            programOf(t, iv.program_number).run_s += e - s;
          }
        }
      }
      i++;
    } else if (NO_DATA.has(iv.state)) {
      if (b > a) {
        for (const { key, s, e } of slices(a, b)) {
          const t = totals(key, s);
          t.planned_s += e - s;
          t.no_data_s += e - s;
        }
        // a span is counted once, in the slice where its planned time first begins
        const first = slices(iv.start, iv.end)[0];
        if (first && first.e > from && first.s < to && first.s >= from) {
          totals(first.key, first.s).no_data_spans += 1;
          noDataSpans.push({
            start_event_id: iv.id,
            start: iv.start,
            end: iv.end,
            planned_s: plannedIn(iv.start, iv.end),
          });
        }
      }
      i++;
    } else {
      let j = i;
      while (j < n && NON_RUNNING.has(intervals[j].state)) j++;
      const run = intervals.slice(i, j);
      if (
        j >= n &&
        opts.observedUntil !== undefined &&
        run[run.length - 1].end >= opts.observedUntil - 1e-6
      ) {
        openRun = true;
      }
      const isStop =
        run.reduce((sum, r) => sum + plannedIn(r.start, r.end), 0) >= minStopS;
      const notScheduled = isStop && excluded.has(run[0].id);
      let plannedS = 0;
      const plannedFrom = run
        .flatMap((r) => slices(r.start, r.end).map((x) => x.s))
        .sort((x, y) => x - y)[0];
      const states: Record<string, number> = {};
      for (const r of run) {
        const ra = Math.max(r.start, from);
        const rb = Math.min(r.end, to);
        if (rb <= ra) continue;
        states[r.state] = (states[r.state] ?? 0) + (rb - ra);
        for (const { key, s, e } of slices(ra, rb)) {
          const t = totals(key, s);
          if (notScheduled) t.excluded_s += e - s;
          else t.planned_s += e - s;
          if (isStop) {
            if (!notScheduled) t.stop_s += e - s;
          } else {
            t.small_stop_s += e - s;
            t.run_s += e - s;
            const p = programOf(t, r.program_number);
            p.run_s += e - s;
            p.small_stop_s += e - s;
          }
          plannedS += e - s;
        }
      }
      if (isStop && plannedS > 0) {
        const last = run[run.length - 1];
        stops.push({
          start_event_id: run[0].id,
          started_at: run[0].start,
          ended_at: openRun && j >= n ? null : last.end,
          planned_from: plannedFrom,
          planned_s: plannedS,
          states,
        });
      }
      i = j;
    }
  }
  return { byShift, stops, noDataSpans, openRun };
}
