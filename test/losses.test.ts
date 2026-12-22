import { describe, expect, it } from "vitest";
import { FACTORY } from "../src/data";
import { BUCKETS, factoryLosses } from "../src/domain/losses";

const sum = (l: ReturnType<typeof factoryLosses>) =>
  BUCKETS.reduce((n, b) => n + l[b], 0) + l.fully_productive_s;

describe("losses", () => {
  const l = factoryLosses(FACTORY, [], "previous_shift");
  it("matches the pinned previous-shift buckets", () => {
    expect(l.planned_s).toBe(135000);
    expect(Math.abs(sum(l) - l.planned_s)).toBeLessThanOrEqual(1);
    const near = (a: number, b: number) =>
      expect(Math.abs(a - b)).toBeLessThanOrEqual(2);
    near(l.unclassified_s, 6900);
    near(l.planned_stops_s, 720);
    near(l.unplanned_stops_s, 1320);
    near(l.no_data_s, 3000);
    near(l.small_stops_s, 5220);
    near(l.slow_cycles_s, 11686);
    near(l.unrated_run_s, 16920);
    near(l.rejects_s, 0);
    near(l.fully_productive_s, 89234);
    expect(l.pareto.slice(0, 2).map((e) => e.code)).toEqual([
      "unclassified",
      "no_data",
    ]);
  });
  it("keeps a machine with no OEE in planned time (current shift)", () => {
    const c = factoryLosses(FACTORY, [], "current_shift");
    expect(c.planned_s).toBe(18000);
    expect(c.unrated_run_s).toBeGreaterThanOrEqual(3600);
    expect(Math.abs(sum(c) - c.planned_s)).toBeLessThanOrEqual(1);
  });
  it("adds up over the last 7 days and excludes nothing", () => {
    const w = factoryLosses(FACTORY, [], "last_7_days");
    expect(Math.abs(sum(w) - w.planned_s)).toBeLessThanOrEqual(1);
    expect(w.excluded_s).toBe(0);
    expect(w.unclassified_s).toBeGreaterThanOrEqual(6900);
  });
  it("matches the last-7-days snapshot", () => {
    const w = factoryLosses(FACTORY, [], "last_7_days");
    expect({
      planned_s: w.planned_s,
      unclassified_s: w.unclassified_s,
      unplanned_stops_s: w.unplanned_stops_s,
      planned_stops_s: w.planned_stops_s,
      no_data_s: w.no_data_s,
      small_stops_s: w.small_stops_s,
      slow_cycles_s: Math.round(w.slow_cycles_s),
      unrated_run_s: w.unrated_run_s,
      fully_productive_s: Math.round(w.fully_productive_s),
      pareto: w.pareto.map((e) => [e.code, e.seconds, e.stops]),
    }).toMatchInlineSnapshot(`
      {
        "fully_productive_s": 981941,
        "no_data_s": 3000,
        "pareto": [
          [
            "unclassified",
            13020,
            9,
          ],
          [
            "tool_change",
            10920,
            14,
          ],
          [
            "setup",
            9480,
            8,
          ],
          [
            "breakdown",
            7800,
            6,
          ],
          [
            "no_operator",
            6180,
            6,
          ],
          [
            "material",
            5100,
            6,
          ],
          [
            "quality_check",
            3180,
            4,
          ],
          [
            "no_data",
            3000,
            1,
          ],
        ],
        "planned_s": 1233000,
        "planned_stops_s": 23580,
        "slow_cycles_s": 122899,
        "small_stops_s": 48960,
        "unclassified_s": 13020,
        "unplanned_stops_s": 19080,
        "unrated_run_s": 20520,
      }
    `);
  });
});
