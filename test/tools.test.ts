import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { FACTORY } from "../src/data";
import type { Classification, DeviceId } from "../src/domain/types";
import { TOOL_GROUPS } from "../src/intent";
import { checkClassification, withClassification } from "../src/session";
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
