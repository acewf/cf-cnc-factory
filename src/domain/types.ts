// Shapes of the synthetic factory and of the figures the domain code returns.
// All times are epoch seconds (UTC); local rendering goes through time.ts.

export type DeviceId = "cnc-01" | "cnc-02" | "cnc-03" | "cnc-04" | "cnc-05";

export interface ShiftBreak {
  start: string; // "HH:MM" local
  end: string;
}

export interface ShiftDef {
  name: string;
  days: number[]; // Mon = 0 .. Sun = 6, the weekday the shift starts on
  start: string; // "HH:MM" local
  end: string; // earlier than start: the shift crosses midnight
  breaks: ShiftBreak[];
}

export interface Plant {
  id: string;
  name: string;
  timezone: string;
  min_stop_s: number;
  oee_target: number;
  data_start: number;
  now: number;
  shifts: ShiftDef[];
}

export interface Device {
  id: DeviceId;
  name: string;
  machine_type: "lathe" | "mill" | "mill_turn";
  control: string;
  device_type: "production";
  capabilities: string[];
  programs: { number: number; name: string }[];
}

export type IntervalState =
  "running" | "stopped" | "alarm" | "other" | "no_data";

export interface Interval {
  id: number; // the stop's start_event_id when it opens a stop
  start: number;
  end: number;
  state: IntervalState;
  program_number: number | null;
  alarm_codes: number[];
  alarm_messages: string[]; // demo only
  parts: number; // demo only: part_completed events folded into the interval
}

export interface CycleStandard {
  device_id: DeviceId;
  program_number: number;
  manual_cycle_s: number | null;
  learned_cycle_s: number | null;
}

export interface Classification {
  device_id: DeviceId;
  start_event_id: number;
  reason_code: string;
  note: string | null;
}

/** The session's classifications; an entry wins over the factory's own. */
export type Overlay = readonly Classification[];

export interface Tool {
  device_id: DeviceId;
  tool_number: number;
  description: string;
  wear_limit: number;
  cumulative_wear: number; // X register, signed
  cumulative_wear_z: number | null;
  life_parts: number | null;
  parts_since_change: number;
  prewarn_pct: number;
  changed_at: number;
  product_code: string | null;
}

export type Band = "ok" | "warn" | "fail" | "stopped";

export interface WearRow {
  device_id: DeviceId;
  ts: number;
  tool: number;
  axis: "X" | "Z";
  program: number | null;
  ordinal: number;
  measured: number;
  nominal: number;
  error: number;
  correction: number;
  wear_before: number;
  wear_after: number;
  band: Band;
  divisor: number;
  probe_every: number | null;
  tol: number; // demo only: side tolerance of the feature
}

export interface Factory {
  plant: Plant;
  devices: Device[];
  intervals: Record<string, Interval[]>;
  cycle_standards: CycleStandard[];
  classifications: Classification[];
  tools: Tool[];
  wear_rows: WearRow[];
}

export type PeriodName =
  "previous_shift" | "current_shift" | "today" | "last_7_days";
export type Period = PeriodName | { date: string };

export interface ResolvedPeriod {
  from: number;
  to: number;
  label: string;
  shift_key?: string;
  /** The range was clipped to the start of the data. */
  pre_event_stream?: boolean;
}

export interface ReasonRef {
  code: string;
  label_en: string;
  category: string;
}

export interface Reason extends ReasonRef {
  parent: string | null;
}

export interface Quality {
  value: number;
  source: "none";
  assumed: boolean;
  assumed_devices: number;
}

export interface ProgramFigures {
  program_number: number | null;
  parts: number;
  run_s: number;
  ideal_cycle_s: number | null;
  ideal_source: string | null;
}

export interface Figures {
  planned_s: number;
  unscheduled_run_s: number;
  excluded_s: number;
  run_s: number;
  stop_s: number;
  small_stop_s: number;
  no_data_s: number;
  parts: number;
  availability: number | null;
  performance: number | null;
  performance_coverage: number | null;
  quality: Quality;
  oee: number | null;
  fully_productive_s: number | null;
  programs: ProgramFigures[] | null;
  flags: string[];
}

export interface Losses {
  period: ResolvedPeriod;
  planned_s: number;
  excluded_s: number;
  fully_productive_s: number;
  unplanned_stops_s: number;
  planned_stops_s: number;
  unclassified_s: number;
  no_data_s: number;
  small_stops_s: number;
  slow_cycles_s: number;
  unrated_run_s: number;
  rejects_s: number;
  pareto: ParetoEntry[];
}

export interface ParetoEntry {
  code: string;
  label_en: string;
  category: string | null;
  seconds: number;
  stops: number;
}

export interface StopView {
  device_id: DeviceId;
  device_name: string;
  start_event_id: number;
  started_at: number;
  ended_at: number | null;
  started_local: string;
  ended_local: string | null;
  duration_s: number;
  planned_s: number;
  states: Record<string, number>;
  alarms: { code: number; message: string }[];
  shift_name: string;
  shift_date: string;
  program_number: number | null;
  next_program_number: number | null;
  reason: ReasonRef | null;
  note: string | null;
}

export type LifeState = "ok" | "prewarn" | "expired";

export interface ToolStatus {
  device_id: DeviceId;
  device_name: string;
  tool_number: number;
  description: string;
  life_state: LifeState;
  life_ratio: number | null;
  wear: number;
  wear_limit: number;
  parts_since_change: number;
  life_parts: number | null;
  eol_state: "learning" | "flat" | "tracking" | null;
  eol_binding: "wear" | "parts" | null;
  est_parts_to_limit: number | null;
  est_parts_to_limit_min: number | null;
  probes_left: number | null;
  slope_per_part: number | null;
  swap_soon: boolean;
  probe_every: number | null;
  accel_ratio: number | null;
  accelerating: boolean;
  due: boolean;
  cycle_7d_s: number | null;
  eta_run_h: number | null;
  eta_local: string | null;
}

export interface Alert {
  severity: "warn" | "crit";
  source: string;
  message: string;
  timestamp: number;
}

export interface ShiftReport {
  shift_key: string;
  label: string;
  generated_for: number;
  oee: number | null;
  target: number;
  below_target: boolean;
  parts: ReportParts;
  notes: string[];
  narrative: string;
  narrative_source: "llm" | "template";
}

export interface ReportDeviceOee {
  device_id: DeviceId;
  name: string;
  oee: number | null;
  availability: number | null;
  performance: number | null;
  performance_coverage: number | null;
  flags: string[];
}

export interface ReportOeePart {
  shift_key: string;
  label: string;
  oee: number | null;
  availability: number | null;
  performance: number | null;
  quality: number;
  quality_assumed: boolean;
  target: number;
  below_target: boolean;
  devices: ReportDeviceOee[];
}

export interface ReportWearItem {
  device_id: DeviceId;
  device_name: string;
  tool_number: number;
  life_state: LifeState;
  est_parts_to_limit: number | null;
  eta_run_h: number | null;
  eta_local: string | null;
  accelerating: boolean;
}

export interface ReportWearPart {
  due: ReportWearItem[];
}

export interface ReportDowntimePart {
  planned_s: number;
  unclassified_s: number;
  unplanned_stops_s: number;
  planned_stops_s: number;
  no_data_s: number;
  stops: {
    device_id: DeviceId;
    device_name: string;
    started_local: string;
    duration_min: number;
    state: string;
    reason: string | null;
  }[];
  pareto: { code: string; label_en: string; minutes: number }[];
}

export interface ReportParts {
  oee: ReportOeePart;
  wear: ReportWearPart;
  downtime: ReportDowntimePart;
}
