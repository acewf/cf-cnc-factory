// The scripted part of the synthetic factory: plant, machines, ideals, tools
// and the events laid out at exact local times. Everything here is made up.

import type { CycleStandard, Device, DeviceId, Plant } from "../domain/types";

export const SEED = 1382;
export const DEVICE_ID_TUPLE = [
  "cnc-01",
  "cnc-02",
  "cnc-03",
  "cnc-04",
  "cnc-05",
] as const;
export const FACTORY_NOW = 1797454800; // Wed 2026-12-16 15:00 America/Chicago
export const DATA_START = 1796277600; // Thu 2026-12-03 00:00 America/Chicago

export const PLANT: Plant = {
  id: "cf-cnc-factory",
  name: "CF CNC Factory",
  timezone: "America/Chicago",
  min_stop_s: 300,
  oee_target: 0.8,
  data_start: DATA_START,
  now: FACTORY_NOW,
  shifts: [
    {
      name: "Early",
      days: [0, 1, 2, 3, 4],
      start: "06:00",
      end: "14:00",
      breaks: [{ start: "10:00", end: "10:30" }],
    },
    {
      name: "Late",
      days: [0, 1, 2, 3, 4],
      start: "14:00",
      end: "22:00",
      breaks: [{ start: "18:00", end: "18:30" }],
    },
  ],
};

const CAPS = ["run_state", "parts_counter"];

export const DEVICES: Device[] = [
  {
    id: "cnc-01",
    name: "Lathe 1",
    machine_type: "lathe",
    control: "Fanuc 0i-TF",
    device_type: "production",
    capabilities: CAPS,
    programs: [{ number: 1001, name: "Flange A" }],
  },
  {
    id: "cnc-02",
    name: "Lathe 2",
    machine_type: "lathe",
    control: "Siemens Sinumerik 828D",
    device_type: "production",
    capabilities: CAPS,
    programs: [{ number: 2001, name: "Shaft B" }],
  },
  {
    id: "cnc-03",
    name: "Mill 1",
    machine_type: "mill",
    control: "Haas NGC",
    device_type: "production",
    capabilities: CAPS,
    programs: [{ number: 3001, name: "Bracket C" }],
  },
  {
    id: "cnc-04",
    name: "Mill 2",
    machine_type: "mill",
    control: "Heidenhain TNC 640",
    device_type: "production",
    capabilities: CAPS,
    programs: [{ number: 4001, name: "Housing D" }],
  },
  {
    id: "cnc-05",
    name: "Mill-turn 1",
    machine_type: "mill_turn",
    control: "Mazak SmoothG",
    device_type: "production",
    capabilities: CAPS,
    programs: [
      { number: 5001, name: "Valve body E" },
      { number: 5002, name: "Valve body F" },
    ],
  },
];

/** Seconds per part the machine actually takes (the generator's cycle). */
export const ACTUAL_CYCLE_S: Record<string, number> = {
  "cnc-01|1001": 100,
  "cnc-02|2001": 165,
  "cnc-03|3001": 250,
  "cnc-04|4001": 420,
  "cnc-05|5001": 285,
  "cnc-05|5002": 300,
};

export const CYCLE_STANDARDS: CycleStandard[] = [
  {
    device_id: "cnc-01",
    program_number: 1001,
    manual_cycle_s: 92,
    learned_cycle_s: null,
  },
  {
    device_id: "cnc-02",
    program_number: 2001,
    manual_cycle_s: 145,
    learned_cycle_s: null,
  },
  {
    device_id: "cnc-03",
    program_number: 3001,
    manual_cycle_s: null,
    learned_cycle_s: 210,
  },
  {
    device_id: "cnc-04",
    program_number: 4001,
    manual_cycle_s: 380,
    learned_cycle_s: null,
  },
  {
    device_id: "cnc-05",
    program_number: 5001,
    manual_cycle_s: 260,
    learned_cycle_s: null,
  },
];

/** cnc-05 changes program at this local time. */
export const PROGRAM_CHANGES: {
  device_id: DeviceId;
  date: string;
  time: string;
  program: number;
}[] = [
  { device_id: "cnc-05", date: "2026-12-16", time: "08:48", program: 5002 },
];

export const BACKGROUND_ALARMS: { code: number; message: string }[] = [
  { code: 1010, message: "Coolant level low (simulated)" },
  { code: 3020, message: "Door interlock open (simulated)" },
  { code: 4100, message: "Tool clamp not confirmed (simulated)" },
];

export const SPINDLE_FAULT = {
  code: 2051,
  message: "Spindle drive fault (simulated)",
};

export interface ScriptedStop {
  device_id: DeviceId;
  date: string; // local date
  from: string; // "HH:MM" local
  to: string | "now";
  state: "stopped" | "alarm" | "no_data";
  alarm?: { code: number; message: string };
  reason?: string; // classification; absent = unclassified
  note?: string;
}

export const SCRIPTED_STOPS: ScriptedStop[] = [
  // previous shift, Early | Wed 16 Dec
  {
    device_id: "cnc-01",
    date: "2026-12-16",
    from: "08:20",
    to: "08:32",
    state: "stopped",
    reason: "quality_check",
  },
  {
    device_id: "cnc-02",
    date: "2026-12-16",
    from: "11:05",
    to: "11:27",
    state: "stopped",
    reason: "material",
    note: "Waiting for bar stock",
  },
  {
    device_id: "cnc-03",
    date: "2026-12-16",
    from: "06:52",
    to: "07:44",
    state: "alarm",
    alarm: SPINDLE_FAULT,
  },
  {
    device_id: "cnc-03",
    date: "2026-12-16",
    from: "12:30",
    to: "12:55",
    state: "stopped",
  },
  {
    device_id: "cnc-04",
    date: "2026-12-16",
    from: "12:15",
    to: "13:05",
    state: "no_data",
  },
  {
    device_id: "cnc-05",
    date: "2026-12-16",
    from: "08:10",
    to: "08:48",
    state: "stopped",
  },
  // earlier spindle faults, classified
  {
    device_id: "cnc-03",
    date: "2026-12-09",
    from: "16:10",
    to: "16:24",
    state: "alarm",
    alarm: SPINDLE_FAULT,
    reason: "breakdown.cnc_alarm",
  },
  {
    device_id: "cnc-03",
    date: "2026-12-14",
    from: "09:05",
    to: "09:23",
    state: "alarm",
    alarm: SPINDLE_FAULT,
    reason: "breakdown.cnc_alarm",
  },
  // planned maintenance: out of planned time
  {
    device_id: "cnc-04",
    date: "2026-12-08",
    from: "08:00",
    to: "10:00",
    state: "stopped",
    reason: "planned_maintenance",
  },
  // tool changes
  {
    device_id: "cnc-02",
    date: "2026-12-14",
    from: "06:00",
    to: "06:15",
    state: "stopped",
    reason: "tool_change",
    note: "T03 insert changed",
  },
  {
    device_id: "cnc-03",
    date: "2026-12-15",
    from: "06:00",
    to: "06:12",
    state: "stopped",
    reason: "tool_change",
    note: "T05 end mill changed",
  },
  // current shift: Mill 2 stopped since 14:22, still open
  {
    device_id: "cnc-04",
    date: "2026-12-16",
    from: "14:22",
    to: "now",
    state: "stopped",
  },
];

/** Small stops (180 s each) in the scripted shift, per device and program.
 *  `null` program key = the device's only program. */
export const SCRIPTED_SMALL_STOPS: Record<string, Record<string, number>> = {
  "cnc-01": { all: 6 },
  "cnc-02": { all: 8 },
  "cnc-03": { all: 10 },
  "cnc-04": { all: 4 },
  "cnc-05": { "5001": 1, "5002": 4 },
};

export const SCRIPTED_SHIFT_DATE = "2026-12-16";
export const SCRIPTED_SHIFT_NAME = "Early";

export type WearProfile =
  | { kind: "linear"; w0: number; slope: number }
  // w0 + rise * x / X: reaches w0 + rise at the generator's own part count X
  | { kind: "ramp"; w0: number; rise: number }
  // a slow ramp over the first X - tail parts, then a steep one for the last `tail`
  | { kind: "knee"; w0: number; rise: number; tail: number; tailSlope: number };

export interface ToolSpec {
  device_id: DeviceId;
  tool_number: number;
  description: string;
  wear_limit: number;
  /** local "YYYY-MM-DD HH:MM" */
  changed_at: string;
  product_code: string | null;
  life_parts: number | null;
  /** fixed when the tool has no wear rows */
  parts_since_change?: number;
  probe?: {
    every: number;
    nominal: number;
    profile: WearProfile;
  };
}

const LIN = (slope: number, w0 = 0.002): WearProfile => ({
  kind: "linear",
  w0,
  slope,
});

export const TOOLS: ToolSpec[] = [
  {
    device_id: "cnc-01",
    tool_number: 1,
    description: "OD rough",
    wear_limit: 0.08,
    changed_at: "2026-12-10 06:00",
    product_code: null,
    life_parts: null,
    probe: { every: 10, nominal: 48, profile: LIN(0.000012, 0.003) },
  },
  {
    device_id: "cnc-01",
    tool_number: 2,
    description: "OD finish",
    wear_limit: 0.08,
    changed_at: "2026-12-07 06:00",
    product_code: null,
    life_parts: null,
    probe: { every: 10, nominal: 45, profile: LIN(0.000008) },
  },
  {
    device_id: "cnc-02",
    tool_number: 1,
    description: "OD rough",
    wear_limit: 0.08,
    changed_at: "2026-12-07 06:00",
    product_code: null,
    life_parts: null,
    probe: { every: 10, nominal: 60, profile: LIN(0.000008) },
  },
  {
    device_id: "cnc-02",
    tool_number: 3,
    description: "OD finish CNMG 120408",
    wear_limit: 0.08,
    changed_at: "2026-12-14 06:00",
    product_code: "CNMG120408",
    life_parts: null,
    probe: {
      every: 4,
      nominal: 38,
      profile: { kind: "ramp", w0: 0.004, rise: 0.067 },
    },
  },
  {
    device_id: "cnc-03",
    tool_number: 2,
    description: "Face mill",
    wear_limit: 0.08,
    changed_at: "2026-12-07 06:00",
    product_code: null,
    life_parts: null,
    probe: { every: 10, nominal: 12, profile: LIN(0.000008) },
  },
  {
    device_id: "cnc-03",
    tool_number: 5,
    description: "Ø10 end mill",
    wear_limit: 0.06,
    changed_at: "2026-12-15 06:00",
    product_code: null,
    life_parts: null,
    probe: {
      every: 2,
      nominal: 10,
      profile: {
        kind: "knee",
        w0: 0.002,
        rise: 0.012,
        tail: 100,
        tailSlope: 0.00024,
      },
    },
  },
  {
    device_id: "cnc-04",
    tool_number: 1,
    description: "Face mill",
    wear_limit: 0.08,
    changed_at: "2026-12-07 06:00",
    product_code: null,
    life_parts: 3000,
    parts_since_change: 500,
  },
  {
    device_id: "cnc-04",
    tool_number: 2,
    description: "Drill Ø12",
    wear_limit: 0.08,
    changed_at: "2026-12-07 06:00",
    product_code: null,
    life_parts: 1200,
    parts_since_change: 1010,
  },
  {
    device_id: "cnc-04",
    tool_number: 3,
    description: "Tap M8",
    wear_limit: 0.08,
    changed_at: "2026-12-07 06:00",
    product_code: null,
    life_parts: 3000,
    parts_since_change: 500,
  },
  {
    device_id: "cnc-05",
    tool_number: 2,
    description: "Bore finish",
    wear_limit: 0.08,
    changed_at: "2026-12-07 06:00",
    product_code: null,
    life_parts: null,
    probe: { every: 5, nominal: 25, profile: LIN(0.00001) },
  },
  {
    device_id: "cnc-05",
    tool_number: 4,
    description: "Grooving",
    wear_limit: 0.08,
    changed_at: "2026-12-07 06:00",
    product_code: null,
    life_parts: null,
    probe: { every: 10, nominal: 30, profile: LIN(0.000008) },
  },
];

/** The scripted out-of-tolerance reading. */
export const OOT = {
  device_id: "cnc-05" as DeviceId,
  tool: 2,
  program: 5002,
  ordinal: 1,
  date: "2026-12-16",
  time: "14:48",
  nominal: 25,
  measured: 25.026,
  correction: -0.013,
};

export const WEAR_NOISE_SD = 0.0006;
export const REASON_WEIGHTS: [string, number][] = [
  ["setup", 0.25],
  ["tool_change", 0.15],
  ["material", 0.15],
  ["no_operator", 0.1],
  ["quality_check", 0.07],
  ["breakdown.mechanical", 0.08],
  ["breakdown.electrical", 0.05],
  ["unclassified", 0.15],
];
