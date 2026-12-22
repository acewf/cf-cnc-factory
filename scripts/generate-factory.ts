// Seeded, deterministic generator of the synthetic factory (docs/DEFINITIONS.md
// and the spec's Appendix A rules). No Math.random, no Date.now: the same seed
// always writes the same bytes. `npm run gen` rewrites src/data/factory.json.

import { writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ACTUAL_CYCLE_S,
  BACKGROUND_ALARMS,
  CYCLE_STANDARDS,
  DEVICES,
  OOT,
  PLANT,
  PROGRAM_CHANGES,
  REASON_WEIGHTS,
  SCRIPTED_SHIFT_DATE,
  SCRIPTED_SHIFT_NAME,
  SCRIPTED_SMALL_STOPS,
  SCRIPTED_STOPS,
  SEED,
  TOOLS,
  WEAR_NOISE_SD,
  type ToolSpec,
  type WearProfile,
} from "../src/data/scenario";
import {
  occurrences,
  windowsBetween,
  type Occurrence,
  type PlannedWindow,
} from "../src/domain/calendar";
import { addDays, localDate, parseDate, zonedToUtc } from "../src/domain/time";
import type {
  Band,
  Classification,
  DeviceId,
  Factory,
  Interval,
  IntervalState,
  Tool,
  WearRow,
} from "../src/domain/types";

const SMALL_STOP_S = 180;
const GUARD_S = 600; // distance a small or background stop keeps from anything else

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r5 = (x: number) => Math.round(x * 1e5) / 1e5 + 0;
const r3 = (x: number) => Math.round(x * 1e3) / 1e3 + 0;

interface Seg {
  start: number;
  end: number;
  state: IntervalState;
  alarm_codes: number[];
  alarm_messages: string[];
}

type Props = Omit<Seg, "start" | "end">;
const RUN: Props = { state: "running", alarm_codes: [], alarm_messages: [] };

function carve(segs: Seg[], a: number, b: number, mid: Props): Seg[] {
  const out: Seg[] = [];
  for (const s of segs) {
    if (s.end <= a || s.start >= b) {
      out.push(s);
      continue;
    }
    if (s.start < a) out.push({ ...s, end: a });
    if (s.end > b) out.push({ ...s, start: b });
  }
  out.push({ ...mid, start: a, end: b });
  return out.sort((x, y) => x.start - y.start);
}

function localTs(date: string, hhmm: string): number {
  const { year, month, day } = parseDate(date);
  const [h, m] = hhmm.split(":").map(Number);
  return zonedToUtc(year, month, day, h, m, PLANT.timezone);
}

function localStamp(stamp: string): number {
  const [date, time] = stamp.split(" ");
  return localTs(date, time);
}

interface PendingClass {
  device_id: DeviceId;
  start: number;
  reason: string;
  note: string | null;
}

interface DeviceState {
  id: DeviceId;
  segs: Seg[];
  pending: PendingClass[];
}

function programAt(deviceId: DeviceId, ts: number): number {
  const device = DEVICES.find((d) => d.id === deviceId)!;
  let program = device.programs[0].number;
  for (const c of PROGRAM_CHANGES) {
    if (c.device_id === deviceId && ts >= localTs(c.date, c.time)) {
      program = c.program;
    }
  }
  return program;
}

function baseLayer(): Seg[] {
  const { data_start, now } = PLANT;
  const segs: Seg[] = [];
  let cursor = data_start;
  const push = (start: number, end: number, props: Props) => {
    if (end > start) segs.push({ ...props, start, end });
  };
  for (const occ of occurrences(PLANT, data_start, now)) {
    const end = Math.min(occ.end, now);
    if (occ.start >= now) break;
    push(cursor, occ.start, { ...RUN, state: "no_data" });
    const wins = windowsBetween(PLANT, occ.start, end).filter(
      (w) => w.shift_key === occ.shift_key,
    );
    let at = occ.start;
    for (const w of wins) {
      push(at, w.start, { ...RUN, state: "stopped" }); // a break
      // running, cut at every local midnight
      let s = w.start;
      while (s < w.end) {
        const nextDay = addDays(localDate(s, PLANT.timezone), 1);
        const { year, month, day } = parseDate(nextDay);
        const midnight = zonedToUtc(year, month, day, 0, 0, PLANT.timezone);
        const e = Math.min(w.end, midnight);
        push(s, e, RUN);
        s = e;
      }
      at = w.end;
    }
    push(at, end, { ...RUN, state: "stopped" });
    cursor = Math.max(cursor, end);
  }
  push(cursor, now, { ...RUN, state: "no_data" });
  // a running interval also ends where the program changes
  let out = segs;
  for (const c of PROGRAM_CHANGES) {
    const t = localTs(c.date, c.time);
    out = out.flatMap((s) =>
      s.state === "running" && s.start < t && t < s.end
        ? [
            { ...s, end: t },
            { ...s, start: t },
          ]
        : [s],
    );
  }
  return out;
}

function normal(rng: () => number): number {
  const u1 = Math.max(rng(), 1e-12);
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function pick<T>(rng: () => number, weights: [T, number][]): T {
  let u = rng();
  for (const [value, w] of weights) {
    if (u < w) return value;
    u -= w;
  }
  return weights[weights.length - 1][0];
}

function nonRunningNear(
  segs: Seg[],
  placed: { start: number; end: number }[],
  a: number,
  b: number,
): boolean {
  for (const s of segs) {
    if (s.state === "running") continue;
    if (!(b + GUARD_S <= s.start || a >= s.end + GUARD_S)) return true;
  }
  for (const p of placed) {
    if (!(b + GUARD_S <= p.start || a >= p.end + GUARD_S)) return true;
  }
  return false;
}

function addBackgroundStops(
  dev: DeviceState,
  occs: Occurrence[],
  windows: PlannedWindow[],
  rng: () => number,
): void {
  for (const occ of occs) {
    const wins = windows.filter((w) => w.shift_key === occ.shift_key);
    const planned = wins.reduce((n, w) => n + (w.end - w.start), 0);
    const roll = rng();
    const count = roll < 0.3 ? 0 : roll < 0.75 ? 1 : 2;
    const placed: { start: number; end: number }[] = [];
    for (let i = 0; i < count; i++) {
      const minutes = Math.min(
        60,
        Math.max(6, Math.exp(Math.log(14) + 0.6 * normal(rng))),
      );
      const dur = Math.round(minutes) * 60;
      const alarm = rng() < 0.1;
      const code = alarm
        ? BACKGROUND_ALARMS[Math.floor(rng() * BACKGROUND_ALARMS.length)]
        : null;
      const reason = pick(rng, REASON_WEIGHTS);
      for (let attempt = 0; attempt < 20; attempt++) {
        let t = rng() * planned;
        let s = wins[0].start;
        for (const w of wins) {
          const len = w.end - w.start;
          if (t < len) {
            s = w.start + t;
            break;
          }
          t -= len;
        }
        s = Math.floor(s / 60) * 60;
        const e = s + dur;
        const inside = wins.some(
          (w) => s >= w.start + GUARD_S && e <= w.end - GUARD_S,
        );
        if (!inside || nonRunningNear(dev.segs, placed, s, e)) continue;
        dev.segs = carve(dev.segs, s, e, {
          state: alarm ? "alarm" : "stopped",
          alarm_codes: code ? [code.code] : [],
          alarm_messages: code ? [code.message] : [],
        });
        placed.push({ start: s, end: e });
        if (reason !== "unclassified") {
          dev.pending.push({
            device_id: dev.id,
            start: s,
            reason,
            note: null,
          });
        }
        break;
      }
    }
  }
}

/** Place `k` small stops, evenly spaced over the running time of `segs` that
 *  is at least GUARD_S away from anything else. */
function placeSmallStops(dev: DeviceState, pieces: Seg[], k: number): void {
  const eligible = pieces
    .map((s) => ({ a: s.start + GUARD_S, b: s.end - GUARD_S }))
    .filter((p) => p.b - p.a >= SMALL_STOP_S);
  const total = eligible.reduce((n, p) => n + (p.b - p.a), 0);
  for (let j = 0; j < k; j++) {
    let pos = Math.floor(((j + 0.5) * total) / k);
    for (const p of eligible) {
      const len = p.b - p.a;
      if (pos < len) {
        let s = Math.floor((p.a + pos) / 60) * 60;
        s = Math.max(p.a, Math.min(s, p.b - SMALL_STOP_S));
        dev.segs = carve(dev.segs, s, s + SMALL_STOP_S, {
          ...RUN,
          state: "stopped",
        });
        break;
      }
      pos -= len;
    }
  }
}

function addSmallStops(
  dev: DeviceState,
  occ: Occurrence,
  rng: () => number,
): void {
  const scripted =
    occ.date === SCRIPTED_SHIFT_DATE && occ.name === SCRIPTED_SHIFT_NAME;
  const running = dev.segs.filter(
    (s) => s.state === "running" && s.start >= occ.start && s.end <= occ.end,
  );
  if (scripted) {
    const spec = SCRIPTED_SMALL_STOPS[dev.id];
    for (const [key, k] of Object.entries(spec)) {
      const group = running.filter(
        (s) => key === "all" || programAt(dev.id, s.start) === Number(key),
      );
      placeSmallStops(dev, group, k);
    }
    return;
  }
  const k = 3 + Math.floor(rng() * 7);
  placeSmallStops(dev, running, k);
}

function buildIntervals(dev: DeviceState): {
  intervals: Interval[];
  classifications: Classification[];
} {
  const resets = new Set<number>();
  const occs = occurrences(PLANT, PLANT.data_start, PLANT.now);
  occs.forEach((o, i) => {
    if (i === 0 || occs[i - 1].end !== o.start) resets.add(o.start);
  });
  let acc: Record<number, number> = {};
  const intervals: Interval[] = dev.segs.map((s, i) => {
    for (const r of resets) {
      if (r === s.start) acc = {};
    }
    const program = s.state === "no_data" ? null : programAt(dev.id, s.start);
    let parts = 0;
    if (s.state === "running" && program !== null) {
      const cycle = ACTUAL_CYCLE_S[`${dev.id}|${program}`];
      const before = acc[program] ?? 0;
      const after = before + (s.end - s.start);
      parts = Math.floor(after / cycle) - Math.floor(before / cycle);
      acc[program] = after;
    }
    return {
      id: i + 1,
      start: s.start,
      end: s.end,
      state: s.state,
      program_number: program,
      alarm_codes: s.alarm_codes,
      alarm_messages: s.alarm_messages,
      parts,
    };
  });
  const classifications: Classification[] = dev.pending.map((p) => {
    const iv = intervals.find((x) => x.start === p.start);
    if (!iv) throw new Error(`no interval starts at ${p.start}`);
    return {
      device_id: p.device_id,
      start_event_id: iv.id,
      reason_code: p.reason,
      note: p.note,
    };
  });
  return { intervals, classifications };
}

function trueWear(profile: WearProfile, x: number, X: number): number {
  switch (profile.kind) {
    case "linear":
      return profile.w0 + profile.slope * x;
    case "ramp":
      return profile.w0 + (profile.rise * x) / X;
    case "knee": {
      const xb = X - profile.tail;
      return (
        profile.w0 +
        (profile.rise / xb) * Math.min(x, xb) +
        profile.tailSlope * Math.max(0, x - xb)
      );
    }
  }
}

function bandOf(error: number): Band {
  const e = Math.abs(error);
  return e > 0.02 ? "fail" : e > 0.01 ? "warn" : "ok";
}

function makeWear(
  spec: ToolSpec,
  intervals: Interval[],
  rng: () => number,
): { tool: Tool; rows: WearRow[] } {
  const changed = localStamp(spec.changed_at);
  const base: Omit<Tool, "cumulative_wear" | "parts_since_change"> = {
    device_id: spec.device_id,
    tool_number: spec.tool_number,
    description: spec.description,
    wear_limit: spec.wear_limit,
    cumulative_wear_z: null,
    life_parts: spec.life_parts,
    prewarn_pct: 0.8,
    changed_at: changed,
    product_code: spec.product_code,
  };
  if (!spec.probe) {
    return {
      tool: {
        ...base,
        cumulative_wear: 0,
        parts_since_change: spec.parts_since_change ?? 0,
      },
      rows: [],
    };
  }
  const { every, nominal, profile } = spec.probe;
  const running = intervals.filter(
    (i) => i.state === "running" && i.parts > 0 && i.start >= changed,
  );
  const X = running.reduce((n, i) => n + i.parts, 0);
  const cadence: { ts: number; x: number }[] = [];
  let ri = 0;
  let cumBefore = 0;
  for (let k = 1; k * every <= X; k++) {
    const x = k * every;
    while (cumBefore + running[ri].parts < x) {
      cumBefore += running[ri].parts;
      ri++;
    }
    const iv = running[ri];
    const frac = (x - cumBefore) / iv.parts;
    const ts = Math.min(
      iv.end - 1,
      iv.start + Math.round((iv.end - iv.start) * frac),
    );
    cadence.push({ ts, x });
  }

  type Plan = { ts: number; x: number; scripted: boolean };
  const plan: Plan[] = cadence.map((c) => ({ ...c, scripted: false }));
  if (spec.device_id === OOT.device_id && spec.tool_number === OOT.tool) {
    plan.push({ ts: localTs(OOT.date, OOT.time), x: 0, scripted: true });
  }
  plan.sort((a, b) => a.ts - b.ts);

  const rows: WearRow[] = [];
  let register = 0;
  for (const p of plan) {
    const program = programAt(spec.device_id, p.ts);
    let error: number;
    let measured: number;
    let correction: number;
    if (p.scripted) {
      measured = OOT.measured;
      error = r5(OOT.measured - OOT.nominal);
      correction = OOT.correction;
    } else {
      const noise = Math.max(
        -5 * WEAR_NOISE_SD,
        Math.min(5 * WEAR_NOISE_SD, normal(rng) * WEAR_NOISE_SD),
      );
      // OD sign: the true signed wear is -w
      error = r5((register + trueWear(profile, p.x, X)) * 2 + noise * 2);
      measured = r5(nominal + error);
      correction = Math.abs(error) >= 0.008 ? r5(-error / 2) : 0;
      if (Math.abs(error) > 0.02) {
        throw new Error(`generated reading out of tolerance: ${error}`);
      }
    }
    const wearAfter = r5(register + correction);
    rows.push({
      device_id: spec.device_id,
      ts: p.ts,
      tool: spec.tool_number,
      axis: "X",
      program,
      ordinal: 1,
      measured: p.scripted ? OOT.measured : r3(measured),
      nominal: p.scripted ? OOT.nominal : nominal,
      error,
      correction,
      wear_before: register,
      wear_after: wearAfter,
      band: bandOf(error),
      divisor: 2,
      probe_every: every,
      tol: 0.02,
    });
    register = wearAfter;
  }
  return {
    tool: { ...base, cumulative_wear: register, parts_since_change: X },
    rows,
  };
}

export function generateFactory(): Factory {
  const rng = mulberry32(SEED);
  const windows = windowsBetween(PLANT, PLANT.data_start, PLANT.now);
  const allOccs = occurrences(PLANT, PLANT.data_start, PLANT.now);
  const scriptedDay = SCRIPTED_SHIFT_DATE;
  // every complete occurrence before the scripted day
  const backgroundOccs = allOccs.filter((o) => o.date < scriptedDay);
  // small stops: also in the scripted shift, never in the current one
  const smallOccs = allOccs.filter(
    (o) =>
      o.date < scriptedDay ||
      (o.date === scriptedDay && o.name === SCRIPTED_SHIFT_NAME),
  );

  const states: DeviceState[] = DEVICES.map((d) => ({
    id: d.id,
    segs: baseLayer(),
    pending: [],
  }));

  // 1. scripted events
  for (const dev of states) {
    for (const ev of SCRIPTED_STOPS.filter((e) => e.device_id === dev.id)) {
      const a = localTs(ev.date, ev.from);
      const b = ev.to === "now" ? PLANT.now : localTs(ev.date, ev.to);
      dev.segs = carve(dev.segs, a, Math.min(b, PLANT.now), {
        state: ev.state,
        alarm_codes: ev.alarm ? [ev.alarm.code] : [],
        alarm_messages: ev.alarm ? [ev.alarm.message] : [],
      });
      if (ev.reason) {
        dev.pending.push({
          device_id: dev.id,
          start: a,
          reason: ev.reason,
          note: ev.note ?? null,
        });
      }
    }
  }
  // 2. background stops
  for (const dev of states)
    addBackgroundStops(dev, backgroundOccs, windows, rng);
  // 3. small stops
  for (const dev of states) {
    for (const occ of smallOccs) addSmallStops(dev, occ, rng);
  }

  const intervals: Record<string, Interval[]> = {};
  const classifications: Classification[] = [];
  for (const dev of states) {
    const built = buildIntervals(dev);
    intervals[dev.id] = built.intervals;
    classifications.push(...built.classifications);
  }

  // 4. wear rows, last
  const tools: Tool[] = [];
  const wearRows: WearRow[] = [];
  for (const spec of TOOLS) {
    const made = makeWear(spec, intervals[spec.device_id], rng);
    tools.push(made.tool);
    wearRows.push(...made.rows);
  }
  wearRows.sort(
    (a, b) =>
      a.device_id.localeCompare(b.device_id) || a.ts - b.ts || a.tool - b.tool,
  );
  classifications.sort(
    (a, b) =>
      a.device_id.localeCompare(b.device_id) ||
      a.start_event_id - b.start_event_id,
  );

  return {
    plant: PLANT,
    devices: DEVICES,
    intervals,
    cycle_standards: CYCLE_STANDARDS,
    classifications,
    tools,
    wear_rows: wearRows,
  };
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** The committed file's exact text: sorted keys, 2-space indent, final newline. */
export function serializeFactory(factory: Factory): string {
  return JSON.stringify(sortKeys(factory), null, 2) + "\n";
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const target = fileURLToPath(
    new URL("../src/data/factory.json", import.meta.url),
  );
  const text = serializeFactory(generateFactory());
  writeFileSync(target, text);
  console.log(`wrote ${target} (${text.length} bytes)`);
}
