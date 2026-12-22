// Shift report parts and their text. Pure: the workflow's steps call the agent,
// which calls these with the session's overlay; the model only ever writes the
// short narrative, and `narrativeIsGrounded` checks it against the facts.

import { factoryLosses } from "./losses";
import { factoryOee } from "./oee";
import { listStops } from "./stops";
import { minutes, pct } from "./format";
import { toolStatus } from "./wear";
import type {
  DeviceId,
  Factory,
  Overlay,
  ReportDowntimePart,
  ReportOeePart,
  ReportParts,
  ReportWearPart,
  ShiftReport,
} from "./types";

export type ReportShift = "previous_shift" | "current_shift";

export function reportOeePart(
  factory: Factory,
  overlay: Overlay,
  shift: ReportShift,
): ReportOeePart {
  const r = factoryOee(factory, overlay, shift);
  const p = r.plant;
  return {
    shift_key: r.shift_key ?? r.period.label,
    label: r.period.label,
    oee: p?.oee ?? null,
    availability: p?.availability ?? null,
    performance: p?.performance ?? null,
    quality: p?.quality.value ?? 1,
    quality_assumed: p?.quality.assumed ?? true,
    target: r.target,
    below_target: r.below_target ?? false,
    devices: r.devices.map((d) => ({
      device_id: d.device_id,
      name: d.name,
      oee: d.figures.oee,
      availability: d.figures.availability,
      performance: d.figures.performance,
      performance_coverage: d.figures.performance_coverage,
      flags: d.figures.flags,
    })),
  };
}

export function reportWearPart(factory: Factory, now: number): ReportWearPart {
  return {
    due: toolStatus(factory, now)
      .filter((t) => t.due)
      .slice(0, 5)
      .map((t) => ({
        device_id: t.device_id,
        device_name: t.device_name,
        tool_number: t.tool_number,
        life_state: t.life_state,
        est_parts_to_limit: t.est_parts_to_limit,
        eta_run_h: t.eta_run_h,
        eta_local: t.eta_local,
        accelerating: t.accelerating,
      })),
  };
}

export function reportDowntimePart(
  factory: Factory,
  overlay: Overlay,
  shift: ReportShift,
): ReportDowntimePart {
  const losses = factoryLosses(factory, overlay, shift);
  const stops = listStops(factory, overlay, losses.period, { limit: 3 });
  return {
    planned_s: losses.planned_s,
    unclassified_s: losses.unclassified_s,
    unplanned_stops_s: losses.unplanned_stops_s,
    planned_stops_s: losses.planned_stops_s,
    no_data_s: losses.no_data_s,
    stops: stops.stops.map((s) => ({
      device_id: s.device_id,
      device_name: s.device_name,
      started_local: s.started_local,
      duration_min: minutes(s.duration_s),
      state:
        Object.entries(s.states).sort((a, b) => b[1] - a[1])[0]?.[0] ??
        "stopped",
      reason: s.reason?.label_en ?? null,
    })),
    pareto: losses.pareto.slice(0, 3).map((e) => ({
      code: e.code,
      label_en: e.label_en,
      minutes: minutes(e.seconds),
    })),
  };
}

export function assembleReport(
  parts: ReportParts,
  notes: readonly string[],
  narrative: string,
  narrativeSource: "llm" | "template",
  generatedFor: number,
): ShiftReport {
  return {
    shift_key: parts.oee.shift_key,
    label: parts.oee.label,
    generated_for: generatedFor,
    oee: parts.oee.oee,
    target: parts.oee.target,
    below_target: parts.oee.below_target,
    parts,
    notes: [...notes],
    narrative,
    narrative_source: narrativeSource,
  };
}

function deviceName(parts: ReportParts, id: DeviceId): string {
  return parts.oee.devices.find((d) => d.device_id === id)?.name ?? id;
}

/** The compact JSON the narrative is written from. Every figure is already
 *  formatted the way the text may quote it. */
export function reportFacts(parts: ReportParts): Record<string, unknown> {
  const o = parts.oee;
  const lowest = o.devices
    .filter((d) => d.oee !== null)
    .sort((a, b) => a.oee! - b.oee!)[0];
  return {
    shift: o.label,
    oee: pct(o.oee),
    target: pct(o.target),
    below_target: o.below_target,
    availability: pct(o.availability),
    performance: pct(o.performance),
    quality: o.quality_assumed ? `${pct(o.quality)} assumed` : pct(o.quality),
    lowest_machine: lowest ? { name: lowest.name, oee: pct(lowest.oee) } : null,
    machines: o.devices.map((d) => ({
      name: d.name,
      oee: pct(d.oee),
      partial_ideal_coverage: d.flags.includes("partial_ideal_coverage"),
    })),
    downtime_min: {
      unclassified: minutes(parts.downtime.unclassified_s),
      unplanned: minutes(parts.downtime.unplanned_stops_s),
      planned: minutes(parts.downtime.planned_stops_s),
      no_data: minutes(parts.downtime.no_data_s),
    },
    longest_stops: parts.downtime.stops.map((s) => ({
      machine: s.device_name,
      start: s.started_local,
      minutes: s.duration_min,
      state: s.state,
      reason: s.reason ?? "unclassified",
    })),
    tools_due: parts.wear.due.map((t) => ({
      machine: t.device_name,
      tool: `T${String(t.tool_number).padStart(2, "0")}`,
      parts_left: t.est_parts_to_limit,
      around: t.eta_local,
      accelerating: t.accelerating,
    })),
  };
}

/** The deterministic narrative: only figures the facts hold. */
export function templateNarrative(parts: ReportParts): string {
  const o = parts.oee;
  const f = reportFacts(parts);
  const lines: string[] = [];
  lines.push(
    `${o.label}: OEE was ${pct(o.oee)} against a target of ${pct(o.target)}` +
      `${o.below_target ? ", which is below target" : ", which meets the target"}` +
      ` (availability ${pct(o.availability)}, performance ${pct(o.performance)},` +
      ` quality ${pct(o.quality)}${o.quality_assumed ? " assumed" : ""}).`,
  );
  const low = f.lowest_machine as { name: string; oee: string } | null;
  if (low) lines.push(`The lowest machine was ${low.name} at ${low.oee}.`);
  const stop = parts.downtime.stops[0];
  if (stop) {
    lines.push(
      `The longest stop was ${stop.device_name} from ${stop.started_local}, ` +
        `${stop.duration_min} min (${stop.state}), ${stop.reason ? `classified as ${stop.reason}` : "still unclassified"}.`,
    );
  }
  const tool = parts.wear.due[0];
  if (tool) {
    lines.push(
      `Next tool to change: ${deviceName(parts, tool.device_id)} T${String(tool.tool_number).padStart(2, "0")}` +
        `${tool.est_parts_to_limit !== null ? `, about ${tool.est_parts_to_limit} parts left` : ""}` +
        `${tool.eta_local ? `, around ${tool.eta_local}` : ""}.`,
    );
  }
  return lines.join(" ");
}

// "1,320" is one number (thousands separator), "1,5" a decimal comma.
const NUMBER_TOKEN = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?/g;

function value(token: string): number {
  return Number(
    /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(token)
      ? token.replace(/,/g, "")
      : token.replace(",", "."),
  );
}

function canonical(token: string): string {
  return String(value(token));
}

/** Every number token of `text` must match a value in the facts after
 *  formatting: integers, 0- and 1-decimal percentages, minutes, the HH and MM
 *  pieces of times and day numbers. A decimal in the facts also allows its
 *  rounded integer. */
export function narrativeIsGrounded(text: string, parts: ReportParts): boolean {
  const allowed = new Set<string>();
  for (const token of JSON.stringify(reportFacts(parts)).match(NUMBER_TOKEN) ??
    []) {
    allowed.add(canonical(token));
    allowed.add(String(Math.round(value(token))));
  }
  return (text.match(NUMBER_TOKEN) ?? []).every((t) =>
    allowed.has(canonical(t)),
  );
}

export function reportMarkdown(report: ShiftReport): string {
  const { oee, wear, downtime } = report.parts;
  const lines: string[] = [];
  lines.push(`# Shift report: ${report.label}`, "");
  lines.push(
    `**OEE ${pct(oee.oee)}** against a target of ${pct(oee.target)}` +
      `${oee.below_target ? " (below target)" : ""}. ` +
      `Availability ${pct(oee.availability)}, performance ${pct(oee.performance)}, ` +
      `quality ${pct(oee.quality)}${oee.quality_assumed ? " (assumed: no inspection camera is linked)" : ""}.`,
    "",
  );
  lines.push(
    "| Machine | OEE | Availability | Performance |",
    "|---|---|---|---|",
  );
  for (const d of oee.devices) {
    lines.push(
      `| ${d.name} (${d.device_id}) | ${pct(d.oee)} | ${pct(d.availability)} | ${pct(d.performance)} |`,
    );
  }
  lines.push("", "## Downtime", "");
  lines.push(
    `- Unclassified: ${minutes(downtime.unclassified_s)} min`,
    `- Unplanned stops: ${minutes(downtime.unplanned_stops_s)} min`,
    `- Planned stops: ${minutes(downtime.planned_stops_s)} min`,
    `- No data: ${minutes(downtime.no_data_s)} min`,
  );
  if (downtime.stops.length) {
    lines.push("", "Longest stops:");
    for (const s of downtime.stops) {
      lines.push(
        `- ${s.device_name} (${s.device_id}), ${s.started_local}, ${s.duration_min} min, ${s.state}: ${s.reason ?? "unclassified"}`,
      );
    }
  }
  lines.push("", "## Tools due", "");
  if (wear.due.length) {
    for (const t of wear.due) {
      lines.push(
        `- ${t.device_name} (${t.device_id}) T${String(t.tool_number).padStart(2, "0")}: ` +
          `${t.est_parts_to_limit !== null ? `about ${t.est_parts_to_limit} parts left` : "no estimate"}` +
          `${t.eta_local ? `, around ${t.eta_local}` : ""} (${t.life_state}${t.accelerating ? ", wearing faster than usual" : ""})`,
      );
    }
  } else {
    lines.push("- None");
  }
  if (report.notes.length) {
    lines.push("", "## Notes", "");
    for (const n of report.notes) lines.push(`- ${n}`);
  }
  lines.push("", "## Summary", "", report.narrative, "");
  lines.push(`_Narrative: ${report.narrative_source}._`, "");
  return lines.join("\n");
}
