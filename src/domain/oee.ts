// OEE arithmetic: figures from additive totals, aggregation across machines
// (Undrd ADR-0035 OEE definitions). The same A x min(P,1) x Q = OEE identity
// holds for one machine and for the plant.

import { reasonByCode } from "../data/reasons";
import {
  occurrences,
  plannedWindows,
  resolvePeriod,
  type PlannedWindow,
} from "./calendar";
import {
  addTotals,
  deriveSpans,
  emptyTotals,
  programOf,
  ShiftIndex,
  type NoDataSpan,
  type SpanStop,
  type Totals,
} from "./spans";
import type {
  Classification,
  Device,
  DeviceId,
  Factory,
  Figures,
  Overlay,
  Period,
  ProgramFigures,
  ResolvedPeriod,
} from "./types";

const EPS = 1e-9;

export function classificationKey(
  deviceId: string,
  startEventId: number,
): string {
  return `${deviceId}|${startEventId}`;
}

/** The factory's classifications with the session's laid over them. */
export function effectiveClassifications(
  factory: Factory,
  overlay: Overlay,
): Map<string, Classification> {
  const map = new Map<string, Classification>();
  for (const c of factory.classifications) {
    map.set(classificationKey(c.device_id, c.start_event_id), c);
  }
  for (const c of overlay) {
    map.set(classificationKey(c.device_id, c.start_event_id), c);
  }
  return map;
}

export function deviceById(factory: Factory, id: DeviceId): Device {
  const d = factory.devices.find((x) => x.id === id);
  if (!d) throw new Error(`unknown device ${id}`);
  return d;
}

/** program number -> [seconds, source]: manual, else learned. */
export function effectiveIdeals(
  factory: Factory,
  deviceId: DeviceId,
): Map<number, [number, string]> {
  const out = new Map<number, [number, string]>();
  for (const cs of factory.cycle_standards) {
    if (cs.device_id !== deviceId) continue;
    if (cs.manual_cycle_s !== null) {
      out.set(cs.program_number, [cs.manual_cycle_s, "manual"]);
    } else if (cs.learned_cycle_s !== null) {
      out.set(cs.program_number, [cs.learned_cycle_s, "learned"]);
    }
  }
  return out;
}

export interface Collected {
  device: Device;
  byShift: Record<string, Totals>;
  total: Totals;
  stops: SpanStop[];
  noDataSpans: NoDataSpan[];
}

function windowsFor(factory: Factory): PlannedWindow[] {
  return plannedWindows(
    factory.plant,
    factory.plant.data_start,
    factory.plant.now,
  );
}

/** One machine's totals over [from, to): spans, parts and ideal cycles. */
export function collectDevice(
  factory: Factory,
  overlay: Overlay,
  deviceId: DeviceId,
  from: number,
  to: number,
): Collected {
  const plant = factory.plant;
  const device = deviceById(factory, deviceId);
  const intervals = factory.intervals[deviceId] ?? [];
  const windows = windowsFor(factory);
  const occs = occurrences(plant, plant.data_start - 86400, plant.now);
  const classes = effectiveClassifications(factory, overlay);
  const excluded = new Set<number>();
  for (const c of classes.values()) {
    if (
      c.device_id === deviceId &&
      reasonByCode(c.reason_code)?.category === "not_scheduled"
    ) {
      excluded.add(c.start_event_id);
    }
  }
  const spans = deriveSpans(intervals, windows, from, to, plant.min_stop_s, {
    observedUntil: plant.now,
    excluded,
    occurrences: occs,
  });
  const index = new ShiftIndex(windows, occs);

  // parts belong to the running interval's program and to the shift whose
  // window contains the interval; a part-cut interval counts floor(share)
  for (const iv of intervals) {
    if (iv.state !== "running" || iv.parts <= 0) continue;
    const a = Math.max(iv.start, from);
    const b = Math.min(iv.end, to);
    if (b <= a) continue;
    const parts =
      b - a >= iv.end - iv.start
        ? iv.parts
        : Math.floor((iv.parts * (b - a)) / (iv.end - iv.start));
    if (parts <= 0) continue;
    const key = index.key(a);
    const t = (spans.byShift[key] ??= emptyTotals());
    t.starts_at = t.starts_at === null ? a : Math.min(t.starts_at, a);
    programOf(t, iv.program_number).parts += parts;
    t.parts += parts;
  }

  const ideals = effectiveIdeals(factory, deviceId);
  for (const t of Object.values(spans.byShift)) {
    for (const [key, p] of Object.entries(t.programs)) {
      const ideal = key === "null" ? undefined : ideals.get(Number(key));
      if (!ideal || ideal[0] <= 0) continue;
      [p.ideal_s, p.ideal_source] = ideal;
      p.rated_run_s = p.run_s;
      p.rated_small_stop_s = p.small_stop_s;
      p.earned_s = ideal[0] * p.parts;
    }
  }
  const total = emptyTotals();
  for (const t of Object.values(spans.byShift)) addTotals(total, t);
  return {
    device,
    byShift: spans.byShift,
    total,
    stops: spans.stops,
    noDataSpans: spans.noDataSpans,
  };
}

function programRows(t: Totals): ProgramFigures[] {
  const rows: ProgramFigures[] = [];
  const keys = Object.keys(t.programs).sort((a, b) =>
    a === "null" ? 1 : b === "null" ? -1 : Number(a) - Number(b),
  );
  for (const key of keys) {
    const p = t.programs[key];
    if (p.run_s > 0 || p.parts > 0) {
      rows.push({
        program_number: key === "null" ? null : Number(key),
        parts: p.parts,
        run_s: p.run_s,
        ideal_cycle_s: p.ideal_s,
        ideal_source: p.ideal_source,
      });
    }
  }
  return rows;
}

/** The figures of one machine over `totals`. Quality is assumed to be 1 and
 *  flagged (the demo has no inspection camera). `rate` false is a machine that
 *  reports no parts counter: performance and OEE are not computed. */
export function deviceFigures(
  totals: Totals,
  opts: { rate: boolean } = { rate: true },
): Figures {
  const flags: string[] = [];
  const run = totals.run_s;
  const availability = totals.planned_s > 0 ? run / totals.planned_s : null;
  if (availability === null) flags.push("no_planned_time");

  const progs = Object.values(totals.programs);
  const rated = progs.reduce((n, p) => n + p.rated_run_s, 0);
  const earned = progs.reduce((n, p) => n + p.earned_s, 0);
  let performance: number | null = null;
  let coverage: number | null = null;
  if (!opts.rate) {
    flags.push("no_parts_counter");
  } else if (run > 0) {
    coverage = rated / run;
    if (rated <= 0) {
      flags.push("ideal_cycle_missing");
    } else {
      performance = earned / rated;
      if (coverage < 1 - EPS) flags.push("partial_ideal_coverage");
    }
  }
  if (performance !== null && performance > 1)
    flags.push("performance_over_100");
  flags.push("quality_assumed");

  let oee: number | null = null;
  if (opts.rate && availability !== null) {
    if (run <= 0) oee = 0;
    else if (performance !== null)
      oee = availability * Math.min(performance, 1);
  }
  return {
    planned_s: totals.planned_s,
    unscheduled_run_s: totals.unscheduled_run_s,
    excluded_s: totals.excluded_s,
    run_s: run,
    stop_s: totals.stop_s,
    small_stop_s: totals.small_stop_s,
    no_data_s: totals.no_data_s,
    parts: totals.parts,
    availability,
    performance,
    performance_coverage: coverage,
    quality: { value: 1, source: "none", assumed: true, assumed_devices: 1 },
    oee,
    fully_productive_s: oee === null ? null : oee * totals.planned_s,
    programs: programRows(totals),
    flags,
  };
}

/** Combine machines that have an OEE so that A x P x Q = OEE exactly:
 *  A = sum(run)/sum(planned); P = sum(P' x run)/sum(run) with P' = min(P,1);
 *  Q = sum(FPT)/sum(P' x run); OEE = sum(FPT)/sum(planned). */
export function aggregate(figures: readonly Figures[]): Figures {
  if (!figures.length || figures.some((f) => f.oee === null)) {
    throw new Error("aggregate needs figures that all have an OEE");
  }
  const sum = (pick: (f: Figures) => number) =>
    figures.reduce((n, f) => n + pick(f), 0);
  const planned = sum((f) => f.planned_s);
  const run = sum((f) => f.run_s);
  const cappedRun = sum((f) =>
    f.performance === null ? 0 : Math.min(f.performance, 1) * f.run_s,
  );
  const fpt = sum((f) => f.fully_productive_s ?? 0);
  const rated = sum((f) => (f.performance_coverage ?? 0) * f.run_s);
  const quality =
    cappedRun > 0
      ? fpt / cappedRun
      : run > 0
        ? sum((f) => f.quality.value * f.run_s) / run
        : 1;
  const assumedDevices = sum((f) => f.quality.assumed_devices);
  const flags = [...new Set(figures.flatMap((f) => f.flags))];
  return {
    planned_s: planned,
    unscheduled_run_s: sum((f) => f.unscheduled_run_s),
    excluded_s: sum((f) => f.excluded_s),
    run_s: run,
    stop_s: sum((f) => f.stop_s),
    small_stop_s: sum((f) => f.small_stop_s),
    no_data_s: sum((f) => f.no_data_s),
    parts: sum((f) => f.parts),
    availability: run / planned,
    performance: run > 0 ? cappedRun / run : null,
    performance_coverage: run > 0 ? rated / run : null,
    quality: {
      value: quality,
      source: "none",
      assumed: assumedDevices > 0,
      assumed_devices: assumedDevices,
    },
    oee: fpt / planned,
    fully_productive_s: fpt,
    programs: null,
    flags,
  };
}

export interface DeviceOee {
  device_id: DeviceId;
  name: string;
  figures: Figures;
}

export interface FactoryOee {
  period: ResolvedPeriod;
  shift_key?: string;
  plant: Figures | null;
  devices: DeviceOee[];
  excluded: { device_id: DeviceId; reason: string }[];
  target: number;
  below_target: boolean | null;
}

function excludedReason(f: Figures): string {
  const order = ["no_parts_counter", "no_planned_time", "ideal_cycle_missing"];
  return order.find((r) => f.flags.includes(r)) ?? "no_data";
}

export function factoryOee(
  factory: Factory,
  overlay: Overlay,
  period: Period | ResolvedPeriod,
  deviceId?: DeviceId,
): FactoryOee {
  const resolved =
    typeof period === "object" && "from" in period
      ? period
      : resolvePeriod(factory.plant, period, factory.plant.now);
  const devices: DeviceOee[] = [];
  for (const d of factory.devices) {
    if (deviceId && d.id !== deviceId) continue;
    const collected = collectDevice(
      factory,
      overlay,
      d.id,
      resolved.from,
      resolved.to,
    );
    devices.push({
      device_id: d.id,
      name: d.name,
      figures: deviceFigures(collected.total, {
        rate: d.capabilities.includes("parts_counter"),
      }),
    });
  }
  const included = devices.filter((d) => d.figures.oee !== null);
  const plant = included.length
    ? aggregate(included.map((d) => d.figures))
    : null;
  const target = factory.plant.oee_target;
  return {
    period: resolved,
    shift_key: resolved.shift_key,
    plant,
    devices,
    excluded: devices
      .filter((d) => d.figures.oee === null)
      .map((d) => ({
        device_id: d.device_id,
        reason: excludedReason(d.figures),
      })),
    target,
    below_target: plant && plant.oee !== null ? plant.oee < target : null,
  };
}
