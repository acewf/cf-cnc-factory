// The ten tools: tool-specs.ts (names, descriptions, input schemas) plus an
// `execute` each. Every execute calls a src/domain function and returns compact
// JSON: raw numbers plus display strings. Writes go through the host (the agent).

import { tool, type ToolSet } from "ai";
import { FACTORY, FACTORY_NOW } from "./data";
import { PeriodError } from "./domain/calendar";
import { minutes, pct, round } from "./domain/format";
import { factoryLosses } from "./domain/losses";
import { factoryOee } from "./domain/oee";
import { explainStop, listStops } from "./domain/stops";
import {
  MAX_READINGS,
  measurements,
  type Reading,
} from "./domain/measurements";
import { toolStatus } from "./domain/wear";
import type {
  DeviceId,
  Figures,
  Overlay,
  Period,
  StopView,
} from "./domain/types";
import { guardDevice } from "./device-filter";
import {
  summarizeExplain,
  summarizeLosses,
  summarizeMeasurements,
  summarizeOee,
  summarizeStops,
  summarizeTools,
  summarizeWrite,
} from "./summaries";
import { TOOL_SPECS } from "./tool-specs";

export { TOOL_GROUPS } from "./intent";

export const MAX_TOOL_OUTPUT_CHARS = 2500;

/** What the tools need from the agent: the session's classifications and the
 *  four writes. Plain methods, so tests pass a stub. */
export interface ToolHost {
  overlay(): Overlay;
  classifyStop(input: {
    device_id: DeviceId;
    stop_id: number;
    reason_code: string;
    note?: string;
  }): unknown;
  rememberNote(input: { text: string; device_id?: DeviceId }): unknown;
  startShiftReport(shift: "previous_shift" | "current_shift"): Promise<unknown>;
  scheduleFollowUp(input: {
    minutes: number;
    message: string;
  }): Promise<unknown>;
}

/** Shrink a result to the size budget: halve its longest array until it fits. */
export function clip<T>(value: T): T | (T & { truncated: true }) {
  if (JSON.stringify(value).length <= MAX_TOOL_OUTPUT_CHARS) return value;
  const copy = structuredClone(value) as Record<string, unknown>;
  for (let i = 0; i < 20; i++) {
    let longest: unknown[] | null = null;
    const walk = (o: unknown) => {
      if (Array.isArray(o)) {
        if (!longest || o.length > longest.length) longest = o;
        o.forEach(walk);
      } else if (o && typeof o === "object") {
        Object.values(o).forEach(walk);
      }
    };
    walk(copy);
    const arr = longest as unknown[] | null;
    if (!arr || arr.length <= 1) break;
    arr.length = Math.ceil(arr.length / 2);
    copy.truncated = true;
    if (JSON.stringify(copy).length <= MAX_TOOL_OUTPUT_CHARS) break;
  }
  return copy as T & { truncated: true };
}

function periodOf(input: { period?: Period | string; date?: string }): Period {
  return input.date
    ? { date: input.date }
    : ((input.period ?? "previous_shift") as Period);
}

/** Run a read tool: its result gets a `summary` (written by src/summaries.ts)
 *  and, when a machine filter was dropped, `device_filter_ignored`. */
async function guarded<T extends object>(
  run: () => T | Promise<T>,
  summarize?: (out: T) => string | null,
  ignored?: string,
): Promise<object> {
  try {
    const out = await run();
    const summary = "error" in out ? null : summarize?.(out);
    return clip({
      ...(summary ? { summary } : {}),
      ...(ignored ? { device_filter_ignored: ignored } : {}),
      ...out,
    });
  } catch (e) {
    if (e instanceof PeriodError) return { error: e.code, message: e.message };
    throw e;
  }
}

function withWriteSummary(name: string, out: unknown, input: object) {
  const failed = !!out && typeof out === "object" && "ok" in out && !out.ok;
  const summary = failed ? null : summarizeWrite(name, out, input);
  return clip(
    summary && out && typeof out === "object" ? { summary, ...out } : out,
  );
}

const r3 = (x: number | null) => (x === null ? null : round(x, 3));

function rates(f: Figures) {
  return {
    oee: r3(f.oee),
    oee_pct: pct(f.oee),
    availability: r3(f.availability),
    availability_pct: pct(f.availability),
    performance: r3(f.performance),
    performance_pct: pct(f.performance),
  };
}

function figuresView(f: Figures) {
  return {
    ...rates(f),
    performance_coverage: r3(f.performance_coverage),
    quality: {
      value: f.quality.value,
      assumed: f.quality.assumed,
      assumed_devices: f.quality.assumed_devices,
    },
    planned_min: minutes(f.planned_s),
    run_min: minutes(f.run_s),
    parts: f.parts,
    flags: f.flags,
  };
}

function dominantState(s: StopView): string {
  return (
    Object.entries(s.states).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "stopped"
  );
}

function stopRow(s: StopView) {
  return {
    device_id: s.device_id,
    device_name: s.device_name,
    stop_id: s.start_event_id,
    started_local: s.started_local,
    ended_local: s.ended_local,
    open: s.ended_at === null,
    duration_min: minutes(s.duration_s),
    planned_min: minutes(s.planned_s),
    state: dominantState(s),
    alarm_codes: s.alarms.map((a) => a.code),
    alarm_messages: s.alarms.map((a) => a.message),
    reason: s.reason?.code ?? null,
    note: s.note,
  };
}

/** `lastUserText` is the user's last message: an optional `device_id` is used
 *  only when it names that machine (undefined = no chat, applied as given). */
export function buildTools(host: ToolHost, lastUserText?: string) {
  const dev = (input: { device_id?: DeviceId }) =>
    guardDevice(input.device_id, lastUserText, FACTORY.devices);
  /** "Mill 1 (cnc-03)" for the machine the tool was narrowed to, else undefined */
  const scopeOf = (input: { device_id?: DeviceId }) => {
    const id = dev(input).device_id;
    const d = FACTORY.devices.find((x) => x.id === id);
    return d ? `${d.name} (${d.id})` : undefined;
  };
  const tools = {
    get_oee: tool({
      ...TOOL_SPECS.get_oee,
      execute: (input) =>
        guarded(
          () => {
            const r = factoryOee(
              FACTORY,
              host.overlay(),
              periodOf(input),
              dev(input).device_id,
            );
            return {
              period: r.period.label,
              shift_key: r.shift_key ?? null,
              pre_event_stream: r.period.pre_event_stream ?? false,
              plant: r.plant ? figuresView(r.plant) : null,
              target: r.target,
              target_pct: pct(r.target),
              below_target: r.below_target,
              devices: r.devices.map((d) => ({
                device_id: d.device_id,
                name: d.name,
                ...rates(d.figures),
                performance_coverage: r3(d.figures.performance_coverage),
                flags: d.figures.flags,
              })),
              excluded: r.excluded,
            };
          },
          (o) => summarizeOee(o, scopeOf(input)),
          dev(input).ignored,
        ),
    }),

    get_losses: tool({
      ...TOOL_SPECS.get_losses,
      execute: (input) =>
        guarded(
          () => {
            const l = factoryLosses(FACTORY, host.overlay(), periodOf(input), {
              deviceId: dev(input).device_id,
            });
            return {
              period: l.period.label,
              planned_s: l.planned_s,
              excluded_s: l.excluded_s,
              fully_productive_s: l.fully_productive_s,
              unplanned_stops_s: l.unplanned_stops_s,
              planned_stops_s: l.planned_stops_s,
              unclassified_s: l.unclassified_s,
              no_data_s: l.no_data_s,
              small_stops_s: l.small_stops_s,
              slow_cycles_s: l.slow_cycles_s,
              unrated_run_s: l.unrated_run_s,
              rejects_s: l.rejects_s,
              pareto: l.pareto.slice(0, 6).map((p) => ({
                code: p.code,
                label_en: p.label_en,
                min: minutes(p.seconds),
                stops: p.stops,
              })),
            };
          },
          (o) => summarizeLosses(o, scopeOf(input)),
          dev(input).ignored,
        ),
    }),

    list_stops: tool({
      ...TOOL_SPECS.list_stops,
      execute: (input) =>
        guarded(
          () => {
            const r = listStops(FACTORY, host.overlay(), periodOf(input), {
              deviceId: dev(input).device_id,
              onlyUnclassified: input.only_unclassified,
              limit: input.limit,
            });
            return {
              period: r.period.label,
              total: r.total,
              stops: r.stops.map(stopRow),
              no_data_spans: r.no_data_spans.slice(0, 3).map((s) => ({
                device_id: s.device_id,
                device_name: s.device_name,
                start_local: s.start_local,
                end_local: s.end_local,
                min: minutes(s.planned_s),
              })),
              note: "no_data_spans are missing data, not stops.",
            };
          },
          (o) => summarizeStops(o, scopeOf(input)),
          dev(input).ignored,
        ),
    }),

    explain_stop: tool({
      ...TOOL_SPECS.explain_stop,
      execute: (input) =>
        guarded(() => {
          const e = explainStop(
            FACTORY,
            host.overlay(),
            input.device_id,
            input.stop_id,
          );
          if (!e) return { error: "unknown_stop", message: "No such stop." };
          return {
            stop: stopRow(e.stop),
            earlier_same_alarm: e.same_alarm_history,
            occurrences_with_this_alarm: e.occurrences_with_this_alarm,
            total_min_with_this_alarm: e.total_min_with_this_alarm,
            suggested_reason: e.suggested_reason,
            suggested_reason_label: e.suggested_reason_label,
            followed_by_program_change: e.followed_by_program_change,
          };
        }, summarizeExplain),
    }),

    classify_stop: tool({
      ...TOOL_SPECS.classify_stop,
      execute: async (input) =>
        withWriteSummary("classify_stop", host.classifyStop(input), input),
    }),

    get_tool_status: tool({
      ...TOOL_SPECS.get_tool_status,
      execute: (input) => {
        // every tool of the machine filter, for the acceleration sentence
        let inScope: ReturnType<typeof toolStatus> = [];
        return guarded(
          () => {
            inScope = toolStatus(FACTORY, FACTORY_NOW).filter(
              (t) =>
                !dev(input).device_id || t.device_id === dev(input).device_id,
            );
            const rows = inScope.filter((t) => !input.only_due || t.due);
            return {
              total: rows.length,
              tools: rows.slice(0, input.limit).map((t) => ({
                device_id: t.device_id,
                device_name: t.device_name,
                tool_number: t.tool_number,
                description: t.description,
                life_state: t.life_state,
                life_pct: t.life_ratio === null ? null : pct(t.life_ratio),
                wear: round(t.wear, 3),
                wear_limit: t.wear_limit,
                parts_since_change: t.parts_since_change,
                life_parts: t.life_parts,
                eol_binding: t.eol_binding,
                est_parts_to_limit: t.est_parts_to_limit,
                est_parts_to_limit_min: t.est_parts_to_limit_min,
                eta_run_h: t.eta_run_h === null ? null : round(t.eta_run_h, 1),
                eta_local: t.eta_local,
                accelerating: t.accelerating,
                accel_ratio:
                  t.accel_ratio === null ? null : round(t.accel_ratio, 1),
                swap_soon: t.swap_soon,
                due: t.due,
              })),
            };
          },
          (o) => summarizeTools(o, scopeOf(input), inScope),
          dev(input).ignored,
        );
      },
    }),

    get_measurements: tool({
      ...TOOL_SPECS.get_measurements,
      execute: (input) => {
        let all: Reading[] = [];
        return guarded(
          () => {
            const m = measurements(FACTORY, input.period, {
              onlyOot: input.only_out_of_tolerance,
              deviceId: dev(input).device_id,
              limit: Number.MAX_SAFE_INTEGER,
            });
            // every reading of the period, for the summary's counts
            all = m.readings;
            m.readings = m.readings.slice(0, MAX_READINGS);
            return {
              period: m.period.label,
              total: m.total,
              readings: m.readings.map((x) => ({
                device_id: x.device_id,
                device_name: x.device_name,
                tool: x.tool,
                program: x.program,
                ts_local: x.ts_local,
                nominal: x.nominal,
                measured: x.measured,
                error: x.error,
                tolerance: x.tolerance,
                band: x.band,
                correction: x.correction,
              })),
            };
          },
          (o) => summarizeMeasurements(o, input, all, scopeOf(input)),
          dev(input).ignored,
        );
      },
    }),

    start_shift_report: tool({
      ...TOOL_SPECS.start_shift_report,
      execute: async (input) =>
        withWriteSummary(
          "start_shift_report",
          await host.startShiftReport(input.shift),
          input,
        ),
    }),

    remember_note: tool({
      ...TOOL_SPECS.remember_note,
      execute: async (input) =>
        withWriteSummary("remember_note", host.rememberNote(input), input),
    }),

    schedule_follow_up: tool({
      ...TOOL_SPECS.schedule_follow_up,
      execute: async (input) =>
        withWriteSummary(
          "schedule_follow_up",
          await host.scheduleFollowUp(input),
          input,
        ),
    }),
  };
  return tools satisfies ToolSet;
}

export type FactoryTools = ReturnType<typeof buildTools>;
