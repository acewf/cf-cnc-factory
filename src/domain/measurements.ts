// Probe readings in a period; bands are ok | warn | fail | stopped as stored.

import { resolvePeriod } from "./calendar";
import { deviceById } from "./oee";
import { formatLocal } from "./time";
import type { Band, DeviceId, Factory, Period, ResolvedPeriod } from "./types";

export interface Reading {
  device_id: DeviceId;
  device_name: string;
  tool: number;
  program: number | null;
  ordinal: number;
  ts: number;
  ts_local: string;
  nominal: number;
  measured: number;
  error: number;
  tolerance: number;
  band: Band;
  correction: number;
  wear_before: number;
  wear_after: number;
}

export interface MeasurementList {
  period: ResolvedPeriod;
  total: number;
  readings: Reading[];
}

export const MAX_READINGS = 10;

export function measurements(
  factory: Factory,
  period: Period | ResolvedPeriod,
  opts: { onlyOot?: boolean; deviceId?: DeviceId; limit?: number } = {},
): MeasurementList {
  const plant = factory.plant;
  const resolved =
    typeof period === "object" && "from" in period
      ? period
      : resolvePeriod(plant, period, plant.now);
  const onlyOot = opts.onlyOot ?? true;
  const rows = factory.wear_rows
    .filter(
      (r) =>
        r.ts >= resolved.from &&
        r.ts < resolved.to &&
        (!opts.deviceId || r.device_id === opts.deviceId) &&
        (!onlyOot || r.band === "fail" || r.band === "stopped"),
    )
    .sort((a, b) => b.ts - a.ts || a.device_id.localeCompare(b.device_id));
  return {
    period: resolved,
    total: rows.length,
    readings: rows.slice(0, opts.limit ?? MAX_READINGS).map((r) => ({
      device_id: r.device_id,
      device_name: deviceById(factory, r.device_id).name,
      tool: r.tool,
      program: r.program,
      ordinal: r.ordinal,
      ts: r.ts,
      ts_local: formatLocal(r.ts, plant.timezone),
      nominal: r.nominal,
      measured: r.measured,
      error: r.error,
      tolerance: r.tol,
      band: r.band,
      correction: r.correction,
      wear_before: r.wear_before,
      wear_after: r.wear_after,
    })),
  };
}
