// One deterministic summary line per tool result: the facts a good answer
// states, with machine names and ids and the figures, so the model quotes them
// instead of re-deriving them. Pure; each takes the tool's own output.

export const MAX_SUMMARY_CHARS = 400;

/* eslint-disable @typescript-eslint/no-explicit-any */
type Out = any;

/** Join sentences, dropping whole trailing ones past the cap. */
function fit(parts: string[]): string {
  let s = "";
  for (const p of parts) {
    const next = s ? `${s} ${p}` : p;
    if (next.length > MAX_SUMMARY_CHARS) break;
    s = next;
  }
  return s || parts[0].slice(0, MAX_SUMMARY_CHARS);
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

const who = (name: string, id: string) => `${name} (${id})`;

const OEE_REASONS: Record<string, string> = {
  ideal_cycle_missing: "no ideal cycle time",
  no_planned_time: "no planned time",
  no_parts_counter: "no parts counter",
  no_data: "no data",
};
const reasonText = (r: string) => OEE_REASONS[r] ?? r.replace(/_/g, " ");

/** `scope` is the applied machine ("Mill 1 (cnc-03)"), when the result is one
 *  machine's and not the plant's. */
export function summarizeOee(o: Out, scope?: string): string {
  const devices: Out[] = o.devices ?? [];
  const excluded: Out[] = o.excluded ?? [];
  const f = o.plant;
  const head = `${scope ? `${scope}, ` : ""}${o.period}`;
  if (!f || f.oee === null || f.oee === undefined) {
    const why = excluded[0]
      ? reasonText(excluded[0].reason)
      : devices[0]?.flags?.length
        ? reasonText(
            ["no_planned_time", "no_parts_counter", "ideal_cycle_missing"].find(
              (r) => devices[0].flags.includes(r),
            ) ?? "no_data",
          )
        : "no data";
    return fit([
      `${scope ?? "Plant"}, ${o.period}: no OEE figure yet (${why}).`,
    ]);
  }
  const parts = [
    `${head}: ${scope ? "" : "plant "}OEE ${f.oee_pct} against the ${o.target_pct} target${o.below_target ? " (below target)" : ""}; availability ${f.availability_pct}, performance ${f.performance_pct}, quality ${f.quality.assumed ? "100% assumed (no inspection camera linked)" : "measured"}.`,
  ];
  const ranked = devices
    .filter((d) => d.oee !== null)
    .sort((a, b) => a.oee - b.oee);
  if (!scope && ranked.length > 1) {
    const d = ranked[0];
    parts.push(`Lowest: ${who(d.name, d.device_id)} at ${d.oee_pct}.`);
  }
  if (!scope && excluded.length) {
    const names = excluded.map((e) => {
      const d = devices.find((x) => x.device_id === e.device_id);
      return `${d ? who(d.name, d.device_id) : e.device_id} (${reasonText(e.reason)})`;
    });
    parts.push(`Left out of the plant OEE: ${names.join(", ")}.`);
  }
  return fit(parts);
}

export function summarizeLosses(o: Out, scope?: string): string {
  const p: Out[] = o.pareto ?? [];
  if (!p.length)
    return fit([
      `${o.period}: no losses recorded${scope ? ` on ${scope}` : ""}.`,
    ]);
  const list = p
    .map(
      (x) =>
        `${x.label_en} ${x.min} min${x.stops ? ` (${plural(x.stops, "stop")})` : ""}`,
    )
    .join(", ");
  return fit([
    `Largest losses${scope ? ` on ${scope}` : ""}, ${o.period}: ${list}.`,
  ]);
}

const stopLine = (s: Out) =>
  `${who(s.device_name, s.device_id)} ${s.started_local}, ${s.duration_min} min${s.alarm_codes?.length ? `, alarm ${s.alarm_codes.join("/")}` : ""}, ${s.reason ?? "no reason yet"} (stop_id ${s.stop_id})`;

export function summarizeStops(o: Out, scope?: string): string {
  const stops: Out[] = o.stops ?? [];
  if (!stops.length)
    return fit([`${o.period}: no stops${scope ? ` on ${scope}` : ""} match.`]);
  const [first, ...rest] = stops;
  const parts = [
    `${plural(o.total, "stop")}${scope ? ` on ${scope}` : ""}, ${o.period}. Longest: ${stopLine(first)}.`,
  ];
  for (const s of rest.slice(0, 2)) parts.push(`Then ${stopLine(s)}.`);
  if (o.no_data_spans?.length) {
    const n = o.no_data_spans[0];
    parts.push(
      `${who(n.device_name, n.device_id)} has ${n.min} min of no data (not a stop).`,
    );
  }
  return fit(parts);
}

export function summarizeExplain(o: Out): string {
  const s = o.stop;
  const msg = s.alarm_messages?.[0];
  const parts = [
    `${who(s.device_name, s.device_id)}, ${s.started_local} to ${s.ended_local ?? "now"}, ${s.duration_min} min${s.alarm_codes?.length ? `, alarm ${s.alarm_codes.join("/")}${msg ? ` (${msg})` : ""}` : `, ${s.state}`}; ${s.reason ? `reason ${s.reason}` : "no reason yet"}.`,
  ];
  if (s.alarm_codes?.length) {
    parts.push(
      `Alarm seen ${plural(o.occurrences_with_this_alarm, "time")} in the data, ${o.total_min_with_this_alarm} min in total.`,
    );
  }
  if (o.suggested_reason_label)
    parts.push(`Suggested reason: ${o.suggested_reason_label}.`);
  return fit(parts);
}

const tNo = (n: number) => `T${String(n).padStart(2, "0")}`;

const toolLine = (t: Out) => {
  const life =
    t.eol_binding === "parts"
      ? `part-count life, ${t.est_parts_to_limit} parts`
      : t.est_parts_to_limit_min !== null &&
          t.est_parts_to_limit_min !== t.est_parts_to_limit
        ? `${t.est_parts_to_limit} parts left (${t.est_parts_to_limit_min} at the low end)`
        : `${t.est_parts_to_limit} parts`;
  const accel = t.accelerating ? `accelerating (ratio ${t.accel_ratio}), ` : "";
  return `${who(t.device_name, t.device_id)} ${tNo(t.tool_number)} — ${accel}${life}, about ${t.eta_run_h} h, ${t.eta_local}`;
};

/** `inScope` is every tool of the machine filter (not cut by only_due or
 *  limit), so "accelerating" is decided over all of them, not just the rows
 *  returned. */
export function summarizeTools(
  o: Out,
  scope?: string,
  inScope: Out[] = o.tools ?? [],
): string {
  const rows: Out[] = o.tools ?? [];
  const on = scope ? ` on ${scope}` : "";
  if (!rows.length) return fit([`No tools${on} match.`]);
  const due = rows.filter((t) => t.due && t.est_parts_to_limit !== null);
  const list = (
    due.length ? due : rows.filter((t) => t.est_parts_to_limit !== null)
  ).slice(0, 3);
  const lines = list.map(
    (t, i) =>
      `${i === 0 ? (due.length ? "Due first:" : "Soonest:") : "Then"} ${toolLine(t)}.`,
  );
  const key = (t: Out) => `${t.device_id}/${t.tool_number}`;
  const fast = inScope.filter((t) => t.accelerating);
  const ratio = (t: Out) => Math.round(t.accel_ratio * 10) / 10;
  // an accelerating tool already shown with "accelerating (ratio x)" is not
  // stated twice; the full sentence is for one that is not in the shown lines
  const accelFor = (shown: Out[]) => {
    if (!fast.length) return `No tool${on} is accelerating.`;
    if (fast.every((t) => shown.some((x) => key(x) === key(t))))
      return inScope.length > fast.length
        ? `No other tool${on} is accelerating.`
        : "";
    return `Accelerating wear: ${fast.map((t) => `${who(t.device_name, t.device_id)} ${tNo(t.tool_number)}, ratio ${ratio(t)}`).join("; ")} (flag at 1.5 or more)${inScope.length > fast.length ? `; no other tool${on} is accelerating` : ""}.`;
  };
  if (!lines.length)
    return fit([`No tool${on} is near its limit.`, accelFor([])]);
  // the accelerating sentence is never dropped: the last tool lines go first
  for (let n = lines.length; n >= 1; n--) {
    const s = [...lines.slice(0, n), accelFor(list.slice(0, n))]
      .filter(Boolean)
      .join(" ");
    if (s.length <= MAX_SUMMARY_CHARS) return s;
  }
  return fit([lines[0], accelFor(list.slice(0, 1))]);
}

const OOT = new Set(["fail", "stopped"]);
const sign = (n: number) => (n > 0 ? `+${n}` : `${n}`);

const readingLine = (x: Out) =>
  `${who(x.device_name, x.device_id)} ${tNo(x.tool)}, ${x.ts_local}: measured ${x.measured} against nominal ${x.nominal} (error ${sign(x.error)}, tolerance ±${x.tolerance.toFixed(3)}), band ${x.band}, corrected by ${sign(x.correction)}${OOT.has(x.band) ? "; out of tolerance, inspect the part" : ""}`;

/** `all` is every reading of the period (the tool output lists only the
 *  newest few), so the counts and the failing readings are complete. */
export function summarizeMeasurements(
  o: Out,
  input: Out,
  all: Out[] = o.readings ?? [],
  scope?: string,
): string {
  const on = scope ? ` on ${scope}` : "";
  const filtered = input?.only_out_of_tolerance !== false;
  if (!all.length) {
    return fit([
      `${o.period}: no ${filtered ? "out-of-tolerance " : ""}readings${on}.`,
    ]);
  }
  const bands = { ok: 0, warn: 0, fail: 0, stopped: 0 } as Record<
    string,
    number
  >;
  for (const x of all) bands[x.band] = (bands[x.band] ?? 0) + 1;
  const oot = all.filter((x) => OOT.has(x.band));
  const parts: string[] = [];
  if (filtered) {
    parts.push(
      `${o.period}: ${plural(all.length, "out-of-tolerance reading")}${on}.`,
    );
  } else {
    parts.push(
      `${o.period}: ${plural(all.length, "reading")}${on} (ok ${bands.ok}, warn ${bands.warn}, fail ${bands.fail}, stopped ${bands.stopped}).`,
    );
    if (!oot.length)
      parts.push(
        scope
          ? `None of ${scope}'s readings is out of tolerance.`
          : "None is out of tolerance.",
      );
  }
  for (const x of oot.slice(0, 2)) parts.push(`${readingLine(x)}.`);
  if (!filtered && oot.length < 2) {
    const w = all.find((x) => x.band === "warn");
    if (w) parts.push(`Newest warn: ${readingLine(w)}.`);
  }
  return fit(parts);
}

export function summarizeWrite(
  name: string,
  o: Out,
  input: Out,
): string | null {
  if (!o || typeof o !== "object") return null;
  if (o.ok === false) return fit([String(o.message ?? o.error ?? "Not done.")]);
  switch (name) {
    case "start_shift_report":
      return fit([
        String(
          o.message ?? "Shift report started; progress shows in the panel.",
        ),
      ]);
    case "remember_note":
      return fit([
        `Note saved${input?.device_id ? ` for ${input.device_id}` : ""}: ${input?.text ?? ""}`,
      ]);
    case "schedule_follow_up":
      return fit([
        `Reminder set for ${input?.minutes} minutes from now: ${input?.message ?? ""}`,
      ]);
    case "classify_stop":
      return fit([
        `Stop ${o.stop_id} on ${o.device_id} classified as ${o.reason_label ?? o.reason} (this session only).`,
      ]);
    default:
      return null;
  }
}
