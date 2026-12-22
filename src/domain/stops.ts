// Stops: listing, explaining and suggesting a reason (Undrd #362 downtime
// reasons; the stop identity is the start_event_id of its first interval).

import { reasonByCode } from "../data/reasons";
import {
  occurrences,
  plannedWindows,
  resolvePeriod,
  splitShiftKey,
} from "./calendar";
import { minutes } from "./format";
import {
  classificationKey,
  collectDevice,
  deviceById,
  effectiveClassifications,
} from "./oee";
import {
  NON_RUNNING,
  ShiftIndex,
  type NoDataSpan,
  type SpanStop,
} from "./spans";
import { formatLocal } from "./time";
import type {
  Classification,
  DeviceId,
  Factory,
  Interval,
  Overlay,
  Period,
  ReasonRef,
  ResolvedPeriod,
  StopView,
} from "./types";

function runFrom(intervals: readonly Interval[], startId: number): Interval[] {
  const i = intervals.findIndex((iv) => iv.id === startId);
  if (i < 0) return [];
  const out: Interval[] = [];
  for (
    let j = i;
    j < intervals.length && NON_RUNNING.has(intervals[j].state);
    j++
  ) {
    out.push(intervals[j]);
  }
  return out;
}

function reasonRef(code: string | undefined): ReasonRef | null {
  const r = code ? reasonByCode(code) : undefined;
  return r
    ? { code: r.code, label_en: r.label_en, category: r.category }
    : null;
}

function stopView(
  factory: Factory,
  index: ShiftIndex,
  classes: Map<string, Classification>,
  deviceId: DeviceId,
  stop: SpanStop,
): StopView {
  const tz = factory.plant.timezone;
  const intervals = factory.intervals[deviceId];
  const run = runFrom(intervals, stop.start_event_id);
  const last = run[run.length - 1];
  const after = intervals[intervals.indexOf(last) + 1];
  const seen = new Map<number, string>();
  for (const iv of run) {
    iv.alarm_codes.forEach((code, k) => {
      if (!seen.has(code)) seen.set(code, iv.alarm_messages[k] ?? "");
    });
  }
  const c = classes.get(classificationKey(deviceId, stop.start_event_id));
  const key = index.key(stop.planned_from);
  const { name, date } = key.includes("|")
    ? splitShiftKey(key)
    : { name: key, date: "" };
  const endedAt = stop.ended_at;
  return {
    device_id: deviceId,
    device_name: deviceById(factory, deviceId).name,
    start_event_id: stop.start_event_id,
    started_at: stop.started_at,
    ended_at: endedAt,
    started_local: formatLocal(stop.started_at, tz),
    ended_local: endedAt === null ? null : formatLocal(endedAt, tz),
    duration_s: (endedAt ?? factory.plant.now) - stop.started_at,
    planned_s: stop.planned_s,
    states: stop.states,
    alarms: [...seen].map(([code, message]) => ({ code, message })),
    shift_name: name,
    shift_date: date,
    program_number: run[0].program_number,
    next_program_number:
      after && after.state === "running" ? after.program_number : null,
    reason: reasonRef(c?.reason_code),
    note: c?.note ?? null,
  };
}

function viewsOf(
  factory: Factory,
  overlay: Overlay,
  deviceId: DeviceId,
  stops: SpanStop[],
): StopView[] {
  const plant = factory.plant;
  const index = new ShiftIndex(
    plannedWindows(plant, plant.data_start, plant.now),
    occurrences(plant, plant.data_start - 86400, plant.now),
  );
  const classes = effectiveClassifications(factory, overlay);
  return stops.map((s) => stopView(factory, index, classes, deviceId, s));
}

export interface NoDataSpanView {
  device_id: DeviceId;
  device_name: string;
  start: number;
  end: number;
  start_local: string;
  end_local: string;
  planned_s: number;
}

export interface StopList {
  period: ResolvedPeriod;
  stops: StopView[];
  total: number;
  no_data_spans: NoDataSpanView[];
}

export function listStops(
  factory: Factory,
  overlay: Overlay,
  period: Period | ResolvedPeriod,
  opts: {
    deviceId?: DeviceId;
    onlyUnclassified?: boolean;
    limit?: number;
  } = {},
): StopList {
  const tz = factory.plant.timezone;
  const resolved =
    typeof period === "object" && "from" in period
      ? period
      : resolvePeriod(factory.plant, period, factory.plant.now);
  let stops: StopView[] = [];
  const spans: NoDataSpanView[] = [];
  for (const d of factory.devices) {
    if (opts.deviceId && d.id !== opts.deviceId) continue;
    const c = collectDevice(factory, overlay, d.id, resolved.from, resolved.to);
    stops.push(...viewsOf(factory, overlay, d.id, c.stops));
    spans.push(
      ...c.noDataSpans.map((s: NoDataSpan) => ({
        device_id: d.id,
        device_name: d.name,
        start: s.start,
        end: s.end,
        start_local: formatLocal(s.start, tz),
        end_local: formatLocal(s.end, tz),
        planned_s: s.planned_s,
      })),
    );
  }
  if (opts.onlyUnclassified) stops = stops.filter((s) => s.reason === null);
  stops.sort(
    (a, b) =>
      b.planned_s - a.planned_s ||
      a.started_at - b.started_at ||
      a.device_id.localeCompare(b.device_id),
  );
  const total = stops.length;
  return {
    period: resolved,
    stops: stops.slice(0, opts.limit ?? 5),
    total,
    no_data_spans: spans.sort((a, b) => a.start - b.start),
  };
}

/** A reason for an unexplained stop, or null. An alarm-dominated stop gets the
 *  reason most used by earlier stops with the same alarm code, else
 *  `breakdown.cnc_alarm`; a stop followed by a program change is `setup`. */
export function suggestReason(
  stop: StopView,
  history: readonly StopView[],
): string | null {
  const total = Object.values(stop.states).reduce((n, s) => n + s, 0);
  if (total > 0 && (stop.states.alarm ?? 0) / total > 0.5) {
    const codes = new Set(stop.alarms.map((a) => a.code));
    const counts = new Map<string, number>();
    for (const h of history) {
      if (h.start_event_id === stop.start_event_id || !h.reason) continue;
      if (h.alarms.some((a) => codes.has(a.code))) {
        counts.set(h.reason.code, (counts.get(h.reason.code) ?? 0) + 1);
      }
    }
    const best = [...counts].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    )[0];
    return best ? best[0] : "breakdown.cnc_alarm";
  }
  if (
    stop.next_program_number !== null &&
    stop.next_program_number !== stop.program_number
  ) {
    return "setup";
  }
  return null;
}

export interface StopExplanation {
  stop: StopView;
  same_alarm_history: {
    start_event_id: number;
    started_local: string;
    duration_min: number;
    reason: string | null;
  }[];
  occurrences_with_this_alarm: number;
  total_min_with_this_alarm: number;
  suggested_reason: string | null;
  suggested_reason_label: string | null;
  followed_by_program_change: boolean;
}

/** The stop, the earlier stops of the same machine that shared one of its
 *  alarm codes, and a suggested reason. null when no such stop exists. */
export function explainStop(
  factory: Factory,
  overlay: Overlay,
  deviceId: DeviceId,
  stopId: number,
): StopExplanation | null {
  const plant = factory.plant;
  const all = viewsOf(
    factory,
    overlay,
    deviceId,
    collectDevice(factory, overlay, deviceId, plant.data_start, plant.now)
      .stops,
  );
  const stop = all.find((s) => s.start_event_id === stopId);
  if (!stop) return null;
  const codes = new Set(stop.alarms.map((a) => a.code));
  const earlier = all
    .filter(
      (s) =>
        s.started_at < stop.started_at &&
        s.alarms.some((a) => codes.has(a.code)),
    )
    .sort((a, b) => a.started_at - b.started_at);
  const suggestion = suggestReason(stop, all);
  return {
    stop,
    same_alarm_history: earlier.map((s) => ({
      start_event_id: s.start_event_id,
      started_local: s.started_local,
      duration_min: minutes(s.duration_s),
      reason: s.reason?.code ?? null,
    })),
    occurrences_with_this_alarm: earlier.length + 1,
    total_min_with_this_alarm: minutes(
      [...earlier, stop].reduce((n, s) => n + s.duration_s, 0),
    ),
    suggested_reason: suggestion,
    suggested_reason_label:
      reasonRef(suggestion ?? undefined)?.label_en ?? null,
    followed_by_program_change:
      stop.next_program_number !== null &&
      stop.next_program_number !== stop.program_number,
  };
}
