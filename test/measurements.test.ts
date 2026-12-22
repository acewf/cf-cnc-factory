import { describe, expect, it } from "vitest";
import { FACTORY } from "../src/data";
import { measurements } from "../src/domain/measurements";

describe("measurements", () => {
  it("returns the one out-of-tolerance reading today", () => {
    const m = measurements(FACTORY, "today");
    expect(m.total).toBe(1);
    const r = m.readings[0];
    expect([
      r.device_id,
      r.tool,
      r.ts_local,
      r.error,
      r.tolerance,
      r.band,
      r.correction,
    ]).toEqual(["cnc-05", 2, "Wed 16 Dec 14:48", 0.026, 0.02, "fail", -0.013]);
  });
  it("lists every reading newest first when asked", () => {
    const m = measurements(FACTORY, "today", { onlyOot: false });
    expect(m.total).toBeGreaterThan(1);
    expect(m.readings.length).toBeLessThanOrEqual(10);
    expect(m.readings[0].ts).toBeGreaterThanOrEqual(m.readings[1].ts);
    expect(
      measurements(FACTORY, "last_7_days", { deviceId: "cnc-01" }).total,
    ).toBe(0);
  });
});
