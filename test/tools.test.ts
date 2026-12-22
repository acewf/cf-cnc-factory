import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { FACTORY } from "../src/data";
import type { Classification, DeviceId } from "../src/domain/types";
import { TOOL_GROUPS } from "../src/intent";
import { checkClassification, withClassification } from "../src/session";
import {
  summarizeLosses,
  summarizeMeasurements,
  summarizeTools,
} from "../src/summaries";
import { TOOL_NAMES, TOOL_SPECS } from "../src/tool-specs";
import {
  buildTools,
  clip,
  MAX_TOOL_OUTPUT_CHARS,
  type ToolHost,
} from "../src/tools";

/** A host with an in-memory overlay and the agent's pure checks, no Worker. */
function makeHost(initial: Classification[] = []) {
  let overlay = initial;
  const host = {
    overlay: () => overlay,
    classifyStop: vi.fn(
      (i: {
        device_id: DeviceId;
        stop_id: number;
        reason_code: string;
        note?: string;
      }) => {
        const r = checkClassification(FACTORY, overlay, i);
        if (!r.ok) return { ok: false, error: r.error };
        overlay = withClassification(overlay, r.row);
        return { ok: true, reason: r.reason.code };
      },
    ),
    rememberNote: vi.fn(() => ({ ok: true })),
    startShiftReport: vi.fn(async () => ({ ok: false })),
    scheduleFollowUp: vi.fn(async () => ({ ok: true })),
  } satisfies ToolHost;
  return host;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function run(
  tools: ReturnType<typeof buildTools>,
  name: keyof typeof TOOL_SPECS,
  input: object = {},
): Promise<Json> {
  const t = tools[name];
  const parsed = (TOOL_SPECS[name].inputSchema as z.ZodType).parse(input);
  const out = await (t.execute as (i: unknown, o: unknown) => Promise<unknown>)(
    parsed,
    { toolCallId: "t", messages: [] },
  );
  expect(JSON.stringify(out).length).toBeLessThanOrEqual(MAX_TOOL_OUTPUT_CHARS);
  return out;
}

describe("tools", () => {
  it("has the ten tools, each with the spec's description and schema", () => {
    const tools = buildTools(makeHost());
    expect(Object.keys(tools).sort()).toEqual([...TOOL_NAMES].sort());
    for (const name of TOOL_NAMES) {
      expect(tools[name].description).toBe(TOOL_SPECS[name].description);
    }
    expect(Object.keys(TOOL_GROUPS)).toContain("all");
  });

  it("get_oee previous_shift: plant and per-machine figures", async () => {
    const out = await run(buildTools(makeHost()), "get_oee");
    expect(out.shift_key).toBe("Early|2026-12-16");
    expect(out.plant.oee).toBeCloseTo(0.77, 2);
    expect(out.plant.availability).toBeCloseTo(0.912, 2);
    expect(out.plant.performance).toBeCloseTo(0.844, 2);
    expect(out.plant.quality).toEqual({
      value: 1,
      assumed: true,
      assumed_devices: 5,
    });
    expect(out.plant.oee_pct).toBe("77.0%");
    expect(out.target).toBe(0.8);
    expect(out.below_target).toBe(true);
    const by = Object.fromEntries(
      out.devices.map((d: Json) => [d.device_id, d]),
    );
    expect(by["cnc-01"].oee).toBeCloseTo(0.859, 2);
    expect(by["cnc-03"].oee).toBeCloseTo(0.638, 2);
    expect(by["cnc-05"].performance_coverage).toBeCloseTo(0.316, 2);
    expect(by["cnc-05"].flags).toContain("partial_ideal_coverage");
    expect(out.plant.flags).toContain("quality_assumed");
  });

  it("get_oee reports a period error instead of throwing", async () => {
    const out = await run(buildTools(makeHost()), "get_oee", {
      date: "2026-12-01",
    });
    expect(out.error).toBe("empty_period");
  });

  it("get_losses previous_shift: the pinned buckets", async () => {
    const out = await run(buildTools(makeHost()), "get_losses");
    expect(out.planned_s).toBe(135000);
    expect(out.unclassified_s).toBe(6900);
    expect(out.unplanned_stops_s).toBe(1320);
    expect(out.no_data_s).toBe(3000);
    expect(out.pareto.slice(0, 2).map((p: Json) => p.code)).toEqual([
      "unclassified",
      "no_data",
    ]);
  });

  it("list_stops: the longest stop first, no-data apart", async () => {
    const out = await run(buildTools(makeHost()), "list_stops");
    const first = out.stops[0];
    expect(first).toMatchObject({
      device_id: "cnc-03",
      started_local: "Wed 16 Dec 06:52",
      duration_min: 52,
      state: "alarm",
      alarm_codes: [2051],
      reason: null,
    });
    expect(
      out.stops.every((s: Json) => s.device_id !== "cnc-04" || s.open),
    ).toBe(true);
    expect(out.no_data_spans[0]).toMatchObject({
      device_id: "cnc-04",
      min: 50,
    });
  });

  it("explain_stop: earlier alarms and a suggested reason", async () => {
    const tools = buildTools(makeHost());
    const list = await run(tools, "list_stops");
    const out = await run(tools, "explain_stop", {
      device_id: "cnc-03",
      stop_id: list.stops[0].stop_id,
    });
    expect(out.earlier_same_alarm).toHaveLength(2);
    expect(out.total_min_with_this_alarm).toBe(84);
    expect(out.suggested_reason).toBe("breakdown.cnc_alarm");
    const none = await run(tools, "explain_stop", {
      device_id: "cnc-03",
      stop_id: 1,
    });
    expect(none.error).toBe("unknown_stop");
  });

  it("classify_stop changes only this host's overlay (criterion 10)", async () => {
    const a = makeHost();
    const ta = buildTools(a);
    const stop = (await run(ta, "list_stops")).stops[0];
    const done = await run(ta, "classify_stop", {
      device_id: stop.device_id,
      stop_id: stop.stop_id,
      reason_code: "breakdown.cnc_alarm",
    });
    expect(done.ok).toBe(true);
    const la = await run(ta, "get_losses");
    expect(la.unclassified_s).toBe(3780);
    expect(la.unplanned_stops_s).toBe(4440);
    const lb = await run(buildTools(makeHost()), "get_losses");
    expect(lb.unclassified_s).toBe(6900);
    expect(lb.unplanned_stops_s).toBe(1320);
  });

  it("classify_stop refuses an unknown stop", async () => {
    const out = await run(buildTools(makeHost()), "classify_stop", {
      device_id: "cnc-01",
      stop_id: 3,
      reason_code: "setup",
    });
    expect(out).toEqual({ ok: false, error: "unknown_stop" });
  });

  it("get_tool_status only_due: the three due tools in order", async () => {
    const out = await run(buildTools(makeHost()), "get_tool_status", {
      only_due: true,
    });
    expect(out.total).toBe(3);
    const t = out.tools;
    expect(t.map((x: Json) => `${x.device_id}/T${x.tool_number}`)).toEqual([
      "cnc-02/T3",
      "cnc-03/T5",
      "cnc-04/T2",
    ]);
    expect(t[0].est_parts_to_limit).toBeGreaterThanOrEqual(90);
    expect(t[0].est_parts_to_limit).toBeLessThanOrEqual(115);
    expect(t[0].life_state).toBe("prewarn");
    expect(t[1].accelerating).toBe(true);
    expect(t[1].accel_ratio).toBeGreaterThanOrEqual(1.5);
    expect(t[2]).toMatchObject({
      eol_binding: "parts",
      est_parts_to_limit: 190,
      life_state: "prewarn",
    });
  });

  it("get_tool_status default: all 11 tools, limited to 5", async () => {
    const out = await run(buildTools(makeHost()), "get_tool_status");
    expect(out.total).toBe(11);
    expect(out.tools).toHaveLength(5);
  });

  it("get_measurements today: exactly the one out-of-tolerance reading", async () => {
    const out = await run(buildTools(makeHost()), "get_measurements");
    expect(out.total).toBe(1);
    expect(out.readings[0]).toMatchObject({
      device_id: "cnc-05",
      tool: 2,
      band: "fail",
      error: 0.026,
      tolerance: 0.02,
      correction: -0.013,
    });
    expect(out.readings[0].ts_local).toContain("14:48");
  });

  it("the four writes go to the host", async () => {
    const host = makeHost();
    const tools = buildTools(host);
    await run(tools, "remember_note", {
      text: "Lathe 2 waits for inserts",
      device_id: "cnc-02",
    });
    expect(host.rememberNote).toHaveBeenCalledWith({
      text: "Lathe 2 waits for inserts",
      device_id: "cnc-02",
    });
    await run(tools, "schedule_follow_up", {
      minutes: 2,
      message: "Check Lathe 2",
    });
    expect(host.scheduleFollowUp).toHaveBeenCalledWith({
      minutes: 2,
      message: "Check Lathe 2",
    });
    await run(tools, "start_shift_report", {});
    expect(host.startShiftReport).toHaveBeenCalledWith("previous_shift");
  });

  it("zod rejects an unknown device or reason", () => {
    const { get_oee, classify_stop } = TOOL_SPECS;
    expect(get_oee.inputSchema.safeParse({ device_id: "cnc-09" }).success).toBe(
      false,
    );
    expect(
      classify_stop.inputSchema.safeParse({
        device_id: "cnc-01",
        stop_id: 1,
        reason_code: "breakdown",
      }).success,
    ).toBe(false);
    expect(
      classify_stop.inputSchema.safeParse({
        device_id: "cnc-01",
        stop_id: 1,
        reason_code: "setup",
      }).success,
    ).toBe(true);
  });

  it("the read tools and the report accept {}; tools that need a target or text do not", () => {
    const needInput = new Set([
      "explain_stop",
      "classify_stop",
      "remember_note",
      "schedule_follow_up",
    ]);
    for (const name of TOOL_NAMES) {
      const ok = TOOL_SPECS[name].inputSchema.safeParse({}).success;
      expect(ok).toBe(!needInput.has(name));
    }
  });

  it("get_losses last_7_days stays inside the size budget", async () => {
    const out = await run(buildTools(makeHost()), "get_losses", {
      period: "last_7_days",
    });
    expect(out.planned_s).toBeGreaterThan(135000);
  });
});

describe("clip", () => {
  it("returns a small value unchanged and halves the longest array otherwise", () => {
    const small = { a: [1, 2, 3] };
    expect(clip(small)).toBe(small);
    const big = {
      rows: Array.from({ length: 400 }, (_, i) => ({ i, t: "x".repeat(20) })),
    };
    const out = clip(big) as { rows: unknown[]; truncated?: boolean };
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(
      MAX_TOOL_OUTPUT_CHARS,
    );
    expect(out.truncated).toBe(true);
    expect(out.rows.length).toBeGreaterThan(0);
  });
});

describe("machine filter guard", () => {
  it("ignores a device_id the user did not name and says so", async () => {
    const tools = buildTools(
      makeHost(),
      "Which machine needs a tool change first?",
    );
    const out = await run(tools, "get_tool_status", {
      device_id: "cnc-02",
      only_due: true,
    });
    expect(out.device_filter_ignored).toBe("cnc-02");
    expect(
      new Set(out.tools.map((t: Json) => t.device_id)).size,
    ).toBeGreaterThan(1);
  });
  it("applies it when the user names the machine", async () => {
    const tools = buildTools(makeHost(), "Is Lathe 2 worn?");
    const out = await run(tools, "get_tool_status", { device_id: "cnc-02" });
    expect(out.device_filter_ignored).toBeUndefined();
    expect(out.tools.every((t: Json) => t.device_id === "cnc-02")).toBe(true);
  });
  it("covers the other optional-device tools", async () => {
    const tools = buildTools(makeHost(), "any trouble?");
    for (const name of [
      "get_oee",
      "get_losses",
      "list_stops",
      "get_measurements",
    ] as const) {
      const out = await run(tools, name, { device_id: "cnc-05" });
      expect(out.device_filter_ignored, name).toBe("cnc-05");
    }
    const oee = await run(tools, "get_oee", { device_id: "cnc-05" });
    expect(oee.devices).toHaveLength(5);
  });
  it("leaves explain_stop's required device alone", async () => {
    const tools = buildTools(makeHost(), "why?");
    const out = await run(tools, "explain_stop", {
      device_id: "cnc-03",
      stop_id: 307,
    });
    expect(out.device_filter_ignored).toBeUndefined();
    expect(out.stop.device_id).toBe("cnc-03");
  });
});

describe("summaries (the README 'Try it' answers)", () => {
  const summary = async (name: keyof typeof TOOL_SPECS, input: object = {}) => {
    const out = await run(buildTools(makeHost()), name, input);
    expect(typeof out.summary).toBe("string");
    expect(out.summary.length).toBeLessThanOrEqual(400);
    return out.summary as string;
  };
  it("get_tool_status: all three due tools, the acceleration said once", async () => {
    const s = await summary("get_tool_status", { only_due: true, limit: 3 });
    expect(s.startsWith("Due first: Lathe 2 (cnc-02) T03")).toBe(true);
    expect(s).toContain("108 parts left (105 at the low end)");
    expect(s).toContain("about 5.2 h, Wed 16 Dec 20:40");
    expect(s).toContain("Then Mill 1 (cnc-03) T05 — accelerating (ratio 2.9)");
    expect(s).toContain("Thu 17 Dec 06:11");
    expect(s).toContain(
      "Then Mill 2 (cnc-04) T02 — part-count life, 190 parts, about 23.2 h, Fri 18 Dec 07:42.",
    );
    expect(s.endsWith(" No other tool is accelerating.")).toBe(true);
    expect(s).not.toContain("Accelerating wear");
  });
  it("get_tool_status: an accelerating tool not among the shown ones gets its own sentence", () => {
    const row = (
      id: string,
      name: string,
      n: number,
      due: boolean,
      accel: boolean,
    ) => ({
      device_id: id,
      device_name: name,
      tool_number: n,
      due,
      accelerating: accel,
      accel_ratio: accel ? 2.9 : null,
      eol_binding: "wear",
      est_parts_to_limit: 100,
      est_parts_to_limit_min: 100,
      eta_run_h: 5,
      eta_local: "Wed 16 Dec 20:40",
    });
    const s = summarizeTools({
      tools: [
        row("cnc-02", "Lathe 2", 3, true, false),
        row("cnc-03", "Mill 1", 5, false, true),
      ],
    });
    expect(s).toContain("Due first: Lathe 2 (cnc-02) T03");
    expect(s).toContain(
      "Accelerating wear: Mill 1 (cnc-03) T05, ratio 2.9 (flag at 1.5 or more); no other tool is accelerating.",
    );
    expect(s.length).toBeLessThanOrEqual(400);
  });
  it("get_tool_status: Mill 2's part-count life, and no accelerating tool", async () => {
    const s = await summary("get_tool_status", { device_id: "cnc-04" });
    expect(s).toContain("Mill 2 (cnc-04) T02 — part-count life, 190 parts");
    expect(s).toContain("Fri 18 Dec 07:42");
    expect(s).toContain("No tool on Mill 2 (cnc-04) is accelerating.");
  });
  it("get_measurements unfiltered: counts by band and the failing reading first", async () => {
    const today = await summary("get_measurements", {
      period: "today",
      only_out_of_tolerance: false,
    });
    expect(today).toMatch(
      /\d+ readings \(ok \d+, warn \d+, fail 1, stopped 0\)/,
    );
    expect(today).toContain("Mill-turn 1 (cnc-05) T02, Wed 16 Dec 14:48");
    expect(today).toContain("out of tolerance, inspect the part");
    const prev = await summary("get_measurements", {
      period: "previous_shift",
      only_out_of_tolerance: false,
    });
    expect(prev).toContain("readings (ok");
  });
  it("get_measurements: 'inspect the part' only for out-of-tolerance bands", async () => {
    const s = await summary("get_measurements", {
      period: "today",
      only_out_of_tolerance: false,
      device_id: "cnc-02",
    });
    // a filter on cnc-02 is dropped (no chat text means: applied as given)
    expect(s).not.toContain("inspect the part");
    expect(s).toContain(
      "None of Lathe 2 (cnc-02)'s readings is out of tolerance.",
    );
  });
  it("summarizeMeasurements: a warn-only period names the newest warn", () => {
    const warn = {
      device_id: "cnc-02",
      device_name: "Lathe 2",
      tool: 3,
      ts_local: "Wed 16 Dec 10:00",
      nominal: 20,
      measured: 20.012,
      error: 0.012,
      tolerance: 0.02,
      band: "warn",
      correction: -0.006,
    };
    const ok = { ...warn, band: "ok", error: 0, correction: 0 };
    const s = summarizeMeasurements(
      { period: "Today" },
      { only_out_of_tolerance: false },
      [ok, warn, ok],
    );
    expect(s).toContain("3 readings (ok 2, warn 1, fail 0, stopped 0)");
    expect(s).toContain("None is out of tolerance.");
    expect(s).toContain("Newest warn: Lathe 2 (cnc-02) T03");
    expect(s).not.toContain("inspect the part");
  });
  it("plurals: one stop, one reading, one time", () => {
    expect(
      summarizeLosses({
        period: "P",
        pareto: [{ label_en: "No data", min: 50, stops: 1 }],
      }),
    ).toContain("No data 50 min (1 stop)");
    expect(
      summarizeMeasurements({ period: "Today" }, {}, [
        {
          device_id: "cnc-05",
          device_name: "Mill-turn 1",
          tool: 2,
          ts_local: "t",
          nominal: 25,
          measured: 25.026,
          error: 0.026,
          tolerance: 0.02,
          band: "fail",
          correction: -0.013,
        },
      ]),
    ).toContain("1 out-of-tolerance reading.");
  });
  it("get_oee: plant figures and the lowest machine", async () => {
    const s = await summary("get_oee");
    expect(s).toContain(
      "plant OEE 77.0% against the 80.0% target (below target)",
    );
    expect(s).toContain(
      "availability 91.2%, performance 84.4%, quality 100% assumed",
    );
    expect(s).toContain("Lowest: Mill 1 (cnc-03) at 63.8%");
  });
  it("list_stops: the longest stops and the no-data span", async () => {
    const s = await summary("list_stops", { limit: 5 });
    expect(s).toContain(
      "Longest: Mill 1 (cnc-03) Wed 16 Dec 06:52, 52 min, alarm 2051, no reason yet (stop_id 307)",
    );
    expect(s).toContain("Mill-turn 1 (cnc-05)");
    expect(s).toContain("38 min");
    expect(s).toContain("Mill 2 (cnc-04) has 50 min of no data (not a stop)");
  });
  it("explain_stop: alarm, history and the suggested reason", async () => {
    const s = await summary("explain_stop", {
      device_id: "cnc-03",
      stop_id: 307,
    });
    expect(s).toContain("Mill 1 (cnc-03)");
    expect(s).toContain("06:52");
    expect(s).toContain("alarm 2051");
    expect(s).toContain("3 times");
    expect(s).toContain("84 min in total");
    expect(s).toContain("Suggested reason: CNC alarm");
  });
  it("get_losses: the Pareto with minutes", async () => {
    const s = await summary("get_losses", { period: "last_7_days" });
    expect(s).toContain("Unclassified 217 min (9 stops)");
    expect(s).toContain("Tool change 182 min (14 stops)");
    expect(s).toContain("Setup / changeover 158 min (8 stops)");
    expect(s).toContain("Breakdown 130 min (6 stops)");
    expect(s).toContain("No operator 103 min");
    expect(s).toContain("Waiting for material 85 min");
  });
  it("get_measurements: the out-of-tolerance reading", async () => {
    const s = await summary("get_measurements", { period: "today" });
    expect(s).toContain("1 out-of-tolerance reading.");
    expect(s).toContain("Mill-turn 1 (cnc-05) T02");
    expect(s).toContain("14:48");
    expect(s).toContain("error +0.026, tolerance ±0.020");
    expect(s).toContain("corrected by -0.013");
  });
  it("writes: the report, the note, the reminder and the classification", async () => {
    const host = makeHost();
    host.startShiftReport.mockResolvedValue({
      ok: true,
      message: "Shift report started; its progress shows in the panel.",
    } as never);
    const tools = buildTools(host);
    expect((await run(tools, "start_shift_report", {})).summary).toContain(
      "progress shows in the panel",
    );
    const note = await run(tools, "remember_note", {
      text: "Lathe 2 is waiting for CNMG inserts until Friday",
      device_id: "cnc-02",
    });
    expect(note.summary).toContain("Note saved for cnc-02");
    expect(
      (
        await run(tools, "schedule_follow_up", {
          minutes: 2,
          message: "check Lathe 2",
        })
      ).summary,
    ).toContain("2 minutes");
  });
  it("no summary on an error result", async () => {
    const out = await run(buildTools(makeHost()), "explain_stop", {
      device_id: "cnc-03",
      stop_id: 99999,
    });
    expect(out.summary).toBeUndefined();
  });
});

describe("summaries of one machine's result name the machine", () => {
  const filtered = buildTools(makeHost(), "How is Mill 1 doing?");
  const fleet = buildTools(makeHost(), "How is the plant doing?");
  const call = async (
    tools: ReturnType<typeof buildTools>,
    name: keyof typeof TOOL_SPECS,
    input: object,
  ) => (await run(tools, name, input)).summary as string;
  const cases: [keyof typeof TOOL_SPECS, object][] = [
    ["get_oee", { device_id: "cnc-03" }],
    ["get_losses", { period: "last_7_days", device_id: "cnc-03" }],
    ["list_stops", { device_id: "cnc-03" }],
    ["get_tool_status", { device_id: "cnc-03" }],
    [
      "get_measurements",
      { period: "today", only_out_of_tolerance: false, device_id: "cnc-03" },
    ],
  ];
  it.each(cases)(
    "%s under a filter names Mill 1 and never says plant",
    async (name, input) => {
      const s = await call(filtered, name, input);
      expect(s).toContain("Mill 1 (cnc-03)");
      expect(s.toLowerCase()).not.toContain("plant");
      expect(s).not.toContain("Lowest:");
    },
  );
  it("OEE under a filter is that machine's figure, not the plant's", async () => {
    const s = await call(filtered, "get_oee", { device_id: "cnc-03" });
    expect(s).toContain("Mill 1 (cnc-03), Early shift, Wed 16 Dec: OEE 63.8%");
    expect(s).not.toContain("77.0%");
  });
  it("tools and measurements scope their 'none' sentences", async () => {
    const t = await call(
      buildTools(makeHost(), "Lathe 2 tools"),
      "get_tool_status",
      {
        device_id: "cnc-02",
      },
    );
    expect(t).toContain("No tool on Lathe 2 (cnc-02) is accelerating.");
  });
  it("unfiltered summaries keep the plant wording", async () => {
    expect(await call(fleet, "get_oee", { device_id: "cnc-03" })).toContain(
      "plant OEE 77.0%",
    );
    expect(
      await call(fleet, "get_losses", { period: "last_7_days" }),
    ).toContain("Largest losses, ");
    expect(await call(fleet, "get_tool_status", {})).toContain(
      "No other tool is accelerating.",
    );
  });
});

describe("summarizeOee with no figure", () => {
  it("a machine with no ideal cycle is a full sentence naming scope and reason", async () => {
    const tools = buildTools(makeHost(), "Mill-turn 1 now");
    const out = await run(tools, "get_oee", {
      period: "current_shift",
      device_id: "cnc-05",
    });
    expect(out.summary).toBe(
      "Mill-turn 1 (cnc-05), Late shift, Wed 16 Dec: no OEE figure yet (no ideal cycle time).",
    );
  });
  it("the fleet summary lists the machine it could not rate", async () => {
    const out = await run(buildTools(makeHost()), "get_oee", {
      period: "current_shift",
    });
    expect(out.summary).toContain(
      "Left out of the plant OEE: Mill-turn 1 (cnc-05) (no ideal cycle time).",
    );
    expect(out.summary).toContain("plant OEE");
  });
});

describe("tool summary: acceleration over every tool in scope", () => {
  const fleet = () =>
    buildTools(makeHost(), "Which machine needs a tool change first?");
  it.each([true, false])(
    "limit 1, only_due %s: Mill 1 T05 is still named",
    async (only_due) => {
      const out = await run(fleet(), "get_tool_status", { only_due, limit: 1 });
      expect(out.tools).toHaveLength(1);
      expect(out.summary).toContain("Due first: Lathe 2 (cnc-02) T03");
      expect(out.summary).toContain(
        "Accelerating wear: Mill 1 (cnc-03) T05, ratio 2.9 (flag at 1.5 or more); no other tool is accelerating.",
      );
      expect(out.summary).not.toContain("No tool is accelerating");
      expect(out.summary.length).toBeLessThanOrEqual(400);
    },
  );
  it("a named machine with no accelerating tool still says so", async () => {
    const tools = buildTools(makeHost(), "Lathe 2 tools");
    const out = await run(tools, "get_tool_status", {
      device_id: "cnc-02",
      limit: 1,
    });
    expect(out.summary).toContain(
      "No tool on Lathe 2 (cnc-02) is accelerating.",
    );
  });
  it("the default prompt-1 summary is unchanged", async () => {
    const out = await run(fleet(), "get_tool_status", {
      only_due: true,
      limit: 3,
    });
    expect(out.summary).toBe(
      "Due first: Lathe 2 (cnc-02) T03 — 108 parts left (105 at the low end), about 5.2 h, Wed 16 Dec 20:40. Then Mill 1 (cnc-03) T05 — accelerating (ratio 2.9), 92 parts left (91 at the low end), about 6.7 h, Thu 17 Dec 06:11. Then Mill 2 (cnc-04) T02 — part-count life, 190 parts, about 23.2 h, Fri 18 Dec 07:42. No other tool is accelerating.",
    );
  });
});
