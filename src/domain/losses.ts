// The six big losses and the downtime Pareto (Undrd #362 downtime reasons;
// the buckets and Q x earned add up to planned time).

import { reasonByCode } from "../data/reasons";
import { resolvePeriod } from "./calendar";
import {
  classificationKey,
  collectDevice,
  deviceFigures,
  effectiveClassifications,
} from "./oee";
import type {
  DeviceId,
  Factory,
  Losses,
  Overlay,
  ParetoEntry,
  Period,
  ResolvedPeriod,
} from "./types";

export const BUCKETS = [
  "unplanned_stops_s",
  "planned_stops_s",
  "unclassified_s",
  "no_data_s",
  "small_stops_s",
  "slow_cycles_s",
  "unrated_run_s",
  "rejects_s",
] as const;

type Bucket = (typeof BUCKETS)[number];

export function factoryLosses(
  factory: Factory,
  overlay: Overlay,
  period: Period | ResolvedPeriod,
  opts: { deviceId?: DeviceId; level?: "top" | "leaf" } = {},
): Losses {
  const resolved =
    typeof period === "object" && "from" in period
      ? period
      : resolvePeriod(factory.plant, period, factory.plant.now);
  const level = opts.level ?? "top";
  const sums = Object.fromEntries(BUCKETS.map((b) => [b, 0])) as Record<
    Bucket,
    number
  >;
  let planned = 0;
  let excluded = 0;
  let productive = 0;
  let noDataSpans = 0;
  const pareto = new Map<string, ParetoEntry>();
  const add = (
    key: string,
    code: string,
    label: string,
    category: string | null,
    seconds: number,
  ) => {
    const entry = pareto.get(key) ?? {
      code,
      label_en: label,
      category,
      seconds: 0,
      stops: 0,
    };
    entry.seconds += seconds;
    entry.stops += 1;
    pareto.set(key, entry);
  };
  const classes = effectiveClassifications(factory, overlay);

  for (const device of factory.devices) {
    if (opts.deviceId && device.id !== opts.deviceId) continue;
    const rate = device.capabilities.includes("parts_counter");
    const collected = collectDevice(
      factory,
      overlay,
      device.id,
      resolved.from,
      resolved.to,
    );
    const figures = deviceFigures(collected.total, { rate });
    if (figures.oee === null) continue;
    const totals = collected.total;
    planned += totals.planned_s;
    excluded += totals.excluded_s;
    sums.no_data_s += totals.no_data_s;
    noDataSpans += totals.no_data_spans;

    const progs = Object.values(totals.programs);
    const run = progs.reduce((n, p) => n + p.run_s, 0);
    let covered = 0;
    let earned = 0;
    let small = 0;
    if (rate) {
      covered = progs.reduce((n, p) => n + p.rated_run_s, 0);
      earned = Math.min(
        progs.reduce((n, p) => n + p.earned_s, 0),
        covered,
      );
      small = progs.reduce((n, p) => n + p.rated_small_stop_s, 0);
    }
    const residual = covered - earned;
    sums.small_stops_s += Math.min(small, residual);
    sums.slow_cycles_s += residual - Math.min(small, residual);
    sums.unrated_run_s += Math.max(run - covered, 0);
    sums.rejects_s += (1 - figures.quality.value) * earned;
    productive += figures.quality.value * earned;

    for (const stop of collected.stops) {
      const c = classes.get(classificationKey(device.id, stop.start_event_id));
      const reason = c ? reasonByCode(c.reason_code) : undefined;
      if (!reason) {
        sums.unclassified_s += stop.planned_s;
        add(
          "unclassified",
          "unclassified",
          "Unclassified",
          null,
          stop.planned_s,
        );
        continue;
      }
      if (reason.category === "not_scheduled") continue; // in excluded_s, not a loss
      sums[
        reason.category === "unplanned_stop"
          ? "unplanned_stops_s"
          : "planned_stops_s"
      ] += stop.planned_s;
      const shown =
        level === "top" && reason.parent
          ? (reasonByCode(reason.parent) ?? reason)
          : reason;
      add(
        shown.code,
        shown.code,
        shown.label_en,
        shown.category,
        stop.planned_s,
      );
    }
  }
  if (sums.no_data_s > 0) {
    pareto.set("no_data", {
      code: "no_data",
      label_en: "No data",
      category: null,
      seconds: sums.no_data_s,
      stops: Math.max(noDataSpans, 1),
    });
  }
  return {
    period: resolved,
    planned_s: planned,
    excluded_s: excluded,
    fully_productive_s: productive,
    ...sums,
    pareto: [...pareto.values()].sort(
      (a, b) => b.seconds - a.seconds || a.code.localeCompare(b.code),
    ),
  };
}
