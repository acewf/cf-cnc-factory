import { describe, expect, it } from "vitest";
import type { PlannedWindow } from "../src/domain/calendar";
import { deriveSpans, UNSCHEDULED } from "../src/domain/spans";
import type { Interval, IntervalState } from "../src/domain/types";

let id = 0;
const iv = (
  start: number,
  end: number,
  state: IntervalState,
  program = 1,
): Interval => ({
  id: ++id,
  start,
  end,
  state,
  program_number: state === "no_data" ? null : program,
  alarm_codes: [],
  alarm_messages: [],
  parts: 0,
});
const win = (start: number, end: number, key = "S|d"): PlannedWindow => ({
  start,
  end,
  shift_key: key,
});

describe("deriveSpans", () => {
  it("splits a stop from a small stop at min_stop_s", () => {
    const ivs = [
      iv(0, 1000, "running"),
      iv(1000, 1299, "stopped"),
      iv(1299, 2000, "running"),
      iv(2000, 2300, "stopped"),
      iv(2300, 3000, "running"),
    ];
    const s = deriveSpans(ivs, [win(0, 3000)], 0, 3000, 300);
    expect(s.stops).toHaveLength(1);
    expect(s.stops[0].planned_s).toBe(300);
    const t = s.byShift["S|d"];
    expect(t.small_stop_s).toBe(299);
    expect(t.stop_s).toBe(300);
    expect(t.run_s).toBe(3000 - 300);
    expect(t.planned_s).toBe(3000);
  });
  it("counts only planned overlap of a run across a break", () => {
    const ivs = [iv(0, 1000, "running"), iv(1000, 2000, "running")];
    const s = deriveSpans(ivs, [win(0, 1200), win(1500, 2000)], 0, 2000, 300);
    expect(s.byShift["S|d"].run_s).toBe(1700);
    expect(s.byShift["S|d"].planned_s).toBe(1700);
  });
  it("lets no-data break continuity", () => {
    const ivs = [
      iv(0, 200, "stopped"),
      iv(200, 400, "no_data"),
      iv(400, 600, "stopped"),
    ];
    const s = deriveSpans(ivs, [win(0, 600)], 0, 600, 300);
    expect(s.stops).toHaveLength(0);
    expect(s.byShift["S|d"].no_data_s).toBe(200);
    expect(s.byShift["S|d"].small_stop_s).toBe(400);
    expect(s.noDataSpans).toHaveLength(1);
  });
  it("leaves an open stop open", () => {
    const ivs = [iv(0, 500, "running"), iv(500, 1000, "stopped")];
    const s = deriveSpans(ivs, [win(0, 1000)], 0, 1000, 300, {
      observedUntil: 1000,
    });
    expect(s.stops[0].ended_at).toBeNull();
    expect(s.openRun).toBe(true);
  });
  it("moves a not-scheduled stop to excluded_s", () => {
    const ivs = [
      iv(0, 500, "running"),
      iv(500, 1500, "stopped"),
      iv(1500, 2000, "running"),
    ];
    const first = ivs[1].id;
    const s = deriveSpans(ivs, [win(0, 2000)], 0, 2000, 300, {
      excluded: new Set([first]),
    });
    const t = s.byShift["S|d"];
    expect(t.excluded_s).toBe(1000);
    expect(t.stop_s).toBe(0);
    expect(t.planned_s).toBe(1000);
  });
  it("books running outside the windows as unscheduled", () => {
    const ivs = [iv(0, 1000, "running")];
    const s = deriveSpans(ivs, [win(0, 600)], 0, 1000, 300);
    expect(s.byShift["S|d"].planned_s).toBe(600);
    expect(s.byShift[UNSCHEDULED].unscheduled_run_s).toBe(400);
    expect(s.byShift[UNSCHEDULED].run_s).toBe(400);
  });
  it("judges a run whole when the slice cuts it", () => {
    const ivs = [
      iv(0, 400, "running"),
      iv(400, 1000, "stopped"),
      iv(1000, 1400, "running"),
    ];
    const s = deriveSpans(ivs, [win(0, 1400)], 0, 700, 300);
    expect(s.stops[0].planned_s).toBe(300);
  });
});
