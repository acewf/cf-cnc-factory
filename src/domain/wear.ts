// Tool wear: true-wear events, parts to limit, tool life state and a demo-only
// acceleration test (Undrd #717 parts to limit, #423 tool life, #419 wear
// bands; the acceleration test simplifies ADR-0037, see docs/DEFINITIONS.md).

import { addPlannedTime, resolvePeriod } from "./calendar";
import { collectDevice, deviceById, effectiveIdeals } from "./oee";
import { formatLocal } from "./time";
import type { Factory, LifeState, Tool, ToolStatus, WearRow } from "./types";

export const MIN_EVENTS = 5;
export const BREAK_IN_DROP = 2;
export const BREAK_IN_MIN_EVENTS = MIN_EVENTS + BREAK_IN_DROP;
export const FIT_EVENTS = 50;
export const SWAP_SOON_PARTS = 50;
export const MARGIN_FRACTION = 0.25;
const EPS = 1e-9;

export const ACCEL_MIN_EVENTS = 42;
export const ACCEL_RECENT = 25;
export const ACCEL_EARLY_CAP = 125;
export const ACCEL_RATIO = 1.5;
export const ACCEL_MIN_WEAR_SHARE = 0.5;

export function median(values: readonly number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const n = v.length;
  if (n === 0) throw new Error("median of nothing");
  return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
}

/** Theil-Sen line: the median of every pairwise slope, robust to a minority of
 *  bad points. null with fewer than two distinct x. */
export function theilSen(
  xs: readonly number[],
  ys: readonly number[],
): { slope: number; intercept: number } | null {
  const slopes: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    for (let j = i + 1; j < xs.length; j++) {
      if (xs[j] !== xs[i]) slopes.push((ys[j] - ys[i]) / (xs[j] - xs[i]));
    }
  }
  if (!slopes.length) return null;
  const slope = median(slopes);
  return { slope, intercept: median(xs.map((x, i) => ys[i] - slope * x)) };
}

function usable(row: WearRow): boolean {
  return row.band !== "stopped" && row.wear_after !== null;
}

/** The offset that would have zeroed the row's error. */
export function signedTrueWear(row: WearRow): number {
  return row.wear_before - row.error / row.divisor;
}

export interface ProbeEvent {
  ts: number;
  probe_every: number | null;
  w: Record<string, number>;
}

/** In the demo one row is one probe event. Per axis the wear is turned
 *  positive by the sign of the median of its events (an outside diameter wears
 *  towards negative), read once per axis, never per row. */
export function probeEvents(rows: readonly WearRow[]): ProbeEvent[] {
  const ordered = rows.filter(usable).sort((a, b) => a.ts - b.ts);
  const orientation: Record<string, number> = {};
  for (const axis of new Set(ordered.map((r) => r.axis))) {
    const signed = ordered.filter((r) => r.axis === axis).map(signedTrueWear);
    orientation[axis] = signed.length && median(signed) < 0 ? -1 : 1;
  }
  return ordered.map((r) => ({
    ts: r.ts,
    probe_every: r.probe_every,
    w: { [r.axis]: orientation[r.axis] * signedTrueWear(r) },
  }));
}

/** Per axis, the oriented true wear of each event: [x, w] pairs. */
export function orientedWear(
  rows: readonly WearRow[],
): Record<string, { xs: number[]; ws: number[] }> {
  const events = probeEvents(rows);
  let x = 0;
  const out: Record<string, { xs: number[]; ws: number[] }> = {};
  for (const e of events) {
    x += e.probe_every ?? 1;
    for (const [axis, w] of Object.entries(e.w)) {
      const s = (out[axis] ??= { xs: [], ws: [] });
      s.xs.push(x);
      s.ws.push(w);
    }
  }
  return out;
}

export interface Eol {
  eol_state: "learning" | "flat" | "tracking" | null;
  eol_events: number;
  eol_axis: string | null;
  eol_binding: "wear" | "parts" | null;
  probes_left: number | null;
  est_parts_to_limit_min: number | null;
  est_parts_to_limit: number | null;
  probe_every: number | null;
  probe_every_assumed: boolean;
  slope_per_part: number | null;
  swap_soon: boolean;
  warnings: string[];
}

interface AxisInfo {
  events: number;
  state: "learning" | "flat" | "tracking";
  rate: number | null;
  probes_left: number | null;
  hi: number | null;
  lo: number | null;
}

/** Parts left before the tool reaches its wear limit, from its wear rows since
 *  the last reset. `n` is the parts between probes for rows that carry none.
 *  The remaining wear D = limit - max(fitted wear now, |register|) becomes
 *  probes_left = ceil(D / (rate x N)) and the parts are
 *  [probes_left x N - (N - 1), probes_left x N]; the part-count life caps it
 *  and names itself when it binds. */
export function toolEol(tool: Tool, rows: readonly WearRow[], n = 1): Eol {
  const events = probeEvents(rows);
  const nByEvent = events.map((e) => ({
    n: Math.max(1, Math.trunc(e.probe_every ?? n)),
    assumed: e.probe_every === null,
  }));
  let acc = 0;
  const xsEvent = nByEvent.map((p) => (acc += p.n));
  const last = nByEvent[nByEvent.length - 1];
  const nNow = events.length ? last.n : 1;
  const assumed = events.length ? last.assumed : false;
  const xNow = events.length ? xsEvent[xsEvent.length - 1] : 0;
  const limit = tool.wear_limit;
  const register = Math.abs(tool.cumulative_wear);

  const axes: Record<string, AxisInfo> = {};
  const axisNames = [
    ...new Set(events.flatMap((e) => Object.keys(e.w))),
  ].sort();
  for (const axis of axisNames) {
    const idx = events
      .map((e, i) => (axis in e.w ? i : -1))
      .filter((i) => i >= 0);
    const pts = idx.map((i) => [xsEvent[i], events[i].w[axis]] as const);
    const info: AxisInfo = {
      events: pts.length,
      state: "learning",
      rate: null,
      probes_left: null,
      hi: null,
      lo: null,
    };
    if (pts.length >= MIN_EVENTS) {
      let fitPts =
        pts.length >= BREAK_IN_MIN_EVENTS ? pts.slice(BREAK_IN_DROP) : pts;
      fitPts = fitPts.slice(-FIT_EVENTS);
      const fit = theilSen(
        fitPts.map((p) => p[0]),
        fitPts.map((p) => p[1]),
      );
      if (!fit || fit.slope <= 0) {
        info.state = "flat";
      } else {
        info.state = "tracking";
        info.rate = fit.slope;
        const now = Math.max(fit.intercept + fit.slope * xNow, register);
        const d = limit - now;
        const probesLeft =
          d > 0 ? Math.max(0, Math.ceil(d / (fit.slope * nNow) - EPS)) : 0;
        const hi = probesLeft * nNow;
        info.probes_left = probesLeft;
        info.hi = hi;
        info.lo = hi ? Math.max(0, hi - (nNow - 1)) : 0;
      }
    }
    axes[axis] = info;
  }

  const tracking = Object.entries(axes).filter(
    ([, i]) => i.state === "tracking",
  );
  const withEst = tracking.filter(([, i]) => i.hi !== null);
  const binding = withEst.length
    ? withEst.reduce((a, b) => (b[1].hi! < a[1].hi! ? b : a))
    : null;
  const eolEvents = Math.max(0, ...Object.values(axes).map((i) => i.events));
  const infos = Object.values(axes);
  const state: Eol["eol_state"] = tracking.length
    ? "tracking"
    : infos.some((i) => i.state === "flat")
      ? "flat"
      : infos.length
        ? "learning"
        : null;

  const lifeLeft =
    tool.life_parts === null
      ? null
      : Math.max(0, tool.life_parts - tool.parts_since_change);
  let estLo: number | null = null;
  let estHi: number | null = null;
  let probesLeft: number | null = null;
  let bind: Eol["eol_binding"] = null;
  if (binding) {
    const a = binding[1];
    estLo = a.lo;
    estHi = a.hi;
    probesLeft = a.probes_left;
    bind = "wear";
    if (lifeLeft !== null && lifeLeft < estHi!) {
      estLo = Math.min(estLo!, lifeLeft);
      estHi = lifeLeft;
      bind = "parts";
    }
  } else if (lifeLeft !== null) {
    estLo = estHi = lifeLeft;
    bind = "parts";
  }

  const warnings: string[] = [];
  for (const [axis, info] of tracking) {
    const axisRows = rows.filter((r) => usable(r) && r.axis === axis);
    const lastRow = axisRows[axisRows.length - 1];
    if (
      lastRow &&
      nNow * info.rate! * lastRow.divisor > MARGIN_FRACTION * lastRow.tol
    ) {
      warnings.push("probe_interval_long");
      break;
    }
  }
  // Only the wear figure says "swap soon"; a binding part-count life warns
  // through its own life state.
  const swapSoon =
    bind === "wear" &&
    ((estLo !== null && estLo <= SWAP_SOON_PARTS) ||
      (probesLeft !== null && probesLeft <= 1));
  return {
    eol_state: state,
    eol_events: eolEvents,
    eol_axis: binding ? binding[0] : null,
    eol_binding: bind,
    probes_left: probesLeft,
    est_parts_to_limit_min: estLo,
    est_parts_to_limit: estHi,
    probe_every: events.length ? nNow : null,
    probe_every_assumed: assumed,
    slope_per_part: binding ? binding[1].rate : null,
    swap_soon: swapSoon,
    warnings,
  };
}

export function worstWear(tool: Tool): number {
  return Math.max(
    Math.abs(tool.cumulative_wear),
    Math.abs(tool.cumulative_wear_z ?? 0),
  );
}

/** How far along the tool is on its furthest criterion (1 = used up), null
 *  with neither a wear limit nor a part-count life. */
export function lifeRatio(tool: Tool): number | null {
  const ratios: number[] = [];
  if (tool.wear_limit > 0) ratios.push(worstWear(tool) / tool.wear_limit);
  if (tool.life_parts) ratios.push(tool.parts_since_change / tool.life_parts);
  return ratios.length ? Math.max(...ratios) : null;
}

export function lifeState(tool: Tool): LifeState {
  const ratio = lifeRatio(tool);
  if (ratio === null) return "ok";
  if (ratio + EPS >= 1) return "expired";
  if (ratio + EPS >= tool.prewarn_pct) return "prewarn";
  return "ok";
}

/** One line on the furthest criterion, for an alert message. */
export function describeLife(tool: Tool): string {
  const wearRatio =
    tool.wear_limit > 0 ? worstWear(tool) / tool.wear_limit : null;
  const partsRatio = tool.life_parts
    ? tool.parts_since_change / tool.life_parts
    : null;
  if (partsRatio !== null && (wearRatio === null || partsRatio >= wearRatio)) {
    return `${tool.parts_since_change} of ${tool.life_parts} parts`;
  }
  return `wear ${worstWear(tool).toFixed(3)} of ${tool.wear_limit.toFixed(3)} mm`;
}

export interface Accel {
  accel_ratio: number | null;
  accelerating: boolean;
}

/** Demo-only acceleration test (a simplification of ADR-0037): the Theil-Sen
 *  slope of the last 25 events against that of the earlier ones (a window capped
 *  at 100 events). Needs 42 events; flagged only in the second half of the
 *  wear life, so noise on a young tool never raises it. */
export function accel(
  series: { xs: readonly number[]; ws: readonly number[] } | undefined,
  tool: Tool,
): Accel {
  const none = { accel_ratio: null, accelerating: false };
  if (!series || series.xs.length < ACCEL_MIN_EVENTS) return none;
  const n = series.xs.length;
  const recent = theilSen(
    series.xs.slice(n - ACCEL_RECENT),
    series.ws.slice(n - ACCEL_RECENT),
  );
  const lo = Math.max(2, n - ACCEL_EARLY_CAP);
  const early = theilSen(
    series.xs.slice(lo, n - ACCEL_RECENT),
    series.ws.slice(lo, n - ACCEL_RECENT),
  );
  if (!recent || !early || early.slope <= 0) return none;
  const ratio = recent.slope / early.slope;
  return {
    accel_ratio: ratio,
    accelerating:
      ratio >= ACCEL_RATIO &&
      tool.wear_limit > 0 &&
      worstWear(tool) / tool.wear_limit >= ACCEL_MIN_WEAR_SHARE,
  };
}

/** One row per tool, due ones first: expired, then by time to limit. */
export function toolStatus(factory: Factory, now: number): ToolStatus[] {
  const plant = factory.plant;
  const week = resolvePeriod(plant, "last_7_days", now);
  const cache = new Map<string, number | null>();
  const cycle7d = (deviceId: string): number | null => {
    if (cache.has(deviceId)) return cache.get(deviceId)!;
    const ivs = factory.intervals[deviceId];
    const program =
      [...ivs].reverse().find((i) => i.program_number !== null)
        ?.program_number ?? null;
    let value: number | null = null;
    if (program !== null) {
      const c = collectDevice(
        factory,
        [],
        deviceId as Tool["device_id"],
        week.from,
        week.to,
      );
      const p = c.total.programs[String(program)];
      if (p && p.parts > 0) value = p.run_s / p.parts;
      else
        value =
          effectiveIdeals(factory, deviceId as Tool["device_id"]).get(
            program,
          )?.[0] ?? null;
    }
    cache.set(deviceId, value);
    return value;
  };

  const rows: ToolStatus[] = factory.tools.map((tool) => {
    const toolRows = factory.wear_rows
      .filter(
        (r) =>
          r.device_id === tool.device_id &&
          r.tool === tool.tool_number &&
          r.ts >= tool.changed_at,
      )
      .sort((a, b) => a.ts - b.ts);
    const eol = toolEol(tool, toolRows);
    const series = orientedWear(toolRows)[eol.eol_axis ?? "X"];
    const a = accel(series, tool);
    const state = lifeState(tool);
    const cycle = cycle7d(tool.device_id);
    const etaRunH =
      eol.est_parts_to_limit !== null && cycle !== null
        ? (eol.est_parts_to_limit * cycle) / 3600
        : null;
    const due =
      state === "prewarn" ||
      state === "expired" ||
      eol.swap_soon ||
      a.accelerating ||
      (etaRunH !== null && etaRunH <= 8);
    return {
      device_id: tool.device_id,
      device_name: deviceById(factory, tool.device_id).name,
      tool_number: tool.tool_number,
      description: tool.description,
      life_state: state,
      life_ratio: lifeRatio(tool),
      wear: worstWear(tool),
      wear_limit: tool.wear_limit,
      parts_since_change: tool.parts_since_change,
      life_parts: tool.life_parts,
      eol_state: eol.eol_state,
      eol_binding: eol.eol_binding,
      est_parts_to_limit: eol.est_parts_to_limit,
      est_parts_to_limit_min: eol.est_parts_to_limit_min,
      probes_left: eol.probes_left,
      slope_per_part: eol.slope_per_part,
      swap_soon: eol.swap_soon,
      probe_every: eol.probe_every,
      accel_ratio: a.accel_ratio,
      accelerating: a.accelerating,
      due,
      cycle_7d_s: cycle,
      eta_run_h: etaRunH,
      eta_local:
        etaRunH === null
          ? null
          : formatLocal(
              addPlannedTime(plant, now, etaRunH * 3600),
              plant.timezone,
            ),
    };
  });
  return rows.sort((a, b) => {
    const ea = a.life_state === "expired" ? 0 : 1;
    const eb = b.life_state === "expired" ? 0 : 1;
    if (ea !== eb) return ea - eb;
    if (a.eta_run_h !== b.eta_run_h) {
      if (a.eta_run_h === null) return 1;
      if (b.eta_run_h === null) return -1;
      return a.eta_run_h - b.eta_run_h;
    }
    return (
      a.device_id.localeCompare(b.device_id) || a.tool_number - b.tool_number
    );
  });
}
