// The factory panel's data for one session: the plant clock, one card per
// machine and the active alerts. Pure; the agent calls it with its overlay.

import { activeAlerts } from "./domain/alerts";
import { currentShift, previousShift } from "./domain/calendar";
import { factoryOee } from "./domain/oee";
import { clockLocal, formatLocal } from "./domain/time";
import { toolStatus } from "./domain/wear";
import type { Alert, DeviceId, Factory, Overlay } from "./domain/types";

export interface MachineCard {
  id: DeviceId;
  name: string;
  control: string;
  state: string;
  program: number | null;
  /** Previous shift's OEE, null when the machine has none. */
  oee: number | null;
  tool: {
    tool_number: number;
    life_state: string;
    eta_local: string | null;
    est_parts_to_limit: number | null;
    accelerating: boolean;
    due: boolean;
  } | null;
  alert_count: number;
}

export interface Snapshot {
  clock_local: string;
  timezone: string;
  shift: string | null;
  previous_shift_key: string | null;
  plant_oee: number | null;
  target: number;
  machines: MachineCard[];
  alerts: Alert[];
}

export function buildSnapshot(
  factory: Factory,
  overlay: Overlay,
  now: number,
): Snapshot {
  const plant = factory.plant;
  const tz = plant.timezone;
  const cur = currentShift(plant, now);
  const prev = previousShift(plant, now);
  const oee = factoryOee(factory, overlay, "previous_shift");
  const alerts = activeAlerts(factory, overlay, now);
  const tools = toolStatus(factory, now);
  return {
    clock_local: `${formatLocal(now, tz)} ${tz}`,
    timezone: tz,
    shift: cur
      ? `${cur.name} ${clockLocal(cur.start, tz)}–${clockLocal(cur.end, tz)}`
      : null,
    previous_shift_key: prev?.shift_key ?? null,
    plant_oee: oee.plant?.oee ?? null,
    target: plant.oee_target,
    machines: factory.devices.map((d) => {
      const ivs = factory.intervals[d.id];
      const program =
        [...ivs].reverse().find((i) => i.program_number !== null)
          ?.program_number ?? null;
      // toolStatus is sorted by time to limit, so the first row is the soonest.
      const soonest = tools.find((t) => t.device_id === d.id);
      return {
        id: d.id,
        name: d.name,
        control: d.control,
        state: ivs[ivs.length - 1]?.state ?? "no_data",
        program,
        oee: oee.devices.find((x) => x.device_id === d.id)?.figures.oee ?? null,
        tool: soonest
          ? {
              tool_number: soonest.tool_number,
              life_state: soonest.life_state,
              eta_local: soonest.eta_local,
              est_parts_to_limit: soonest.est_parts_to_limit,
              accelerating: soonest.accelerating,
              due: soonest.due,
            }
          : null,
        alert_count: alerts.filter((a) => a.source.startsWith(`${d.id}/`))
          .length,
      };
    }),
    alerts,
  };
}
