// Active alerts, in the source-key shape of Undrd's fleet alerts (device /
// kind / ids): tool life, out-of-tolerance readings, unclassified open stops.

import {
  collectDevice,
  effectiveClassifications,
  classificationKey,
} from "./oee";
import { minutes } from "./format";
import { describeLife, lifeState } from "./wear";
import type { Alert, Factory, Overlay } from "./types";

export const OOT_WINDOW_S = 1800;
export const UNCLASSIFIED_STOP_S = 1800;

export function activeAlerts(
  factory: Factory,
  overlay: Overlay,
  now: number,
): Alert[] {
  const out: Alert[] = [];

  for (const tool of factory.tools) {
    const state = lifeState(tool);
    if (state === "ok") continue;
    out.push({
      severity: state === "expired" ? "crit" : "warn",
      source: `${tool.device_id}/tool_life/${tool.tool_number}`,
      message: `T${String(tool.tool_number).padStart(2, "0")} ${tool.description}: ${describeLife(tool)} (${state})`,
      timestamp: now,
    });
  }

  for (const row of factory.wear_rows) {
    if (row.ts > now || now - row.ts > OOT_WINDOW_S) continue;
    if (row.band !== "fail" && row.band !== "stopped") continue;
    out.push({
      severity: "warn",
      source: `${row.device_id}/oot/${row.program ?? "-"}/${row.ordinal}`,
      message: `T${String(row.tool).padStart(2, "0")} reading ${row.error >= 0 ? "+" : ""}${row.error.toFixed(3)} against ±${row.tol.toFixed(3)} (${row.band})`,
      timestamp: row.ts,
    });
  }

  const classes = effectiveClassifications(factory, overlay);
  for (const device of factory.devices) {
    const c = collectDevice(
      factory,
      overlay,
      device.id,
      factory.plant.data_start,
      now,
    );
    for (const stop of c.stops) {
      if (stop.ended_at !== null) continue;
      if (stop.planned_s < UNCLASSIFIED_STOP_S) continue;
      if (classes.has(classificationKey(device.id, stop.start_event_id)))
        continue;
      out.push({
        severity: "warn",
        source: `${device.id}/unclassified_stop`,
        message: `${device.name} has been stopped for ${minutes(stop.planned_s)} min with no reason`,
        timestamp: stop.started_at,
      });
    }
  }
  return out.sort(
    (a, b) =>
      (a.severity === b.severity ? 0 : a.severity === "crit" ? -1 : 1) ||
      a.source.localeCompare(b.source),
  );
}
