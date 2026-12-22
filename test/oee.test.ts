import { describe, expect, it } from "vitest";
import { FACTORY } from "../src/data";
import { factoryOee } from "../src/domain/oee";

const close = (a: number | null, b: number) =>
  expect(Math.abs((a ?? NaN) - b)).toBeLessThanOrEqual(0.005);

describe("OEE, previous shift", () => {
  const r = factoryOee(FACTORY, [], "previous_shift");
  it("matches the pinned plant figures", () => {
    expect(r.shift_key).toBe("Early|2026-12-16");
    const p = r.plant!;
    close(p.oee, 0.77);
    close(p.availability, 0.912);
    close(p.performance, 0.844);
    expect(p.quality.value).toBe(1);
    expect(p.quality.assumed).toBe(true);
    expect(p.quality.assumed_devices).toBe(5);
    expect(r.target).toBe(0.8);
    expect(r.below_target).toBe(true);
    expect(p.planned_s).toBe(135000);
    expect(p.run_s).toBe(123060);
    expect(p.flags).toContain("quality_assumed");
  });
  it("matches the pinned machine figures", () => {
    const want = {
      "cnc-01": 0.859,
      "cnc-02": 0.784,
      "cnc-03": 0.638,
      "cnc-04": 0.774,
      "cnc-05": 0.794,
    };
    for (const d of r.devices) close(d.figures.oee, want[d.device_id]);
    const c5 = r.devices.find((d) => d.device_id === "cnc-05")!.figures;
    expect(c5.flags).toContain("partial_ideal_coverage");
    close(c5.performance_coverage, 0.316);
    expect(r.devices.map((d) => d.figures.parts)).toEqual([
      252, 146, 82, 55, 80,
    ]);
  });
  it("keeps A x P x Q = OEE", () => {
    const p = r.plant!;
    expect(
      Math.abs(p.availability! * p.performance! * p.quality.value - p.oee!),
    ).toBeLessThan(1e-9);
  });
  it("covers a period of several shifts", () => {
    const w = factoryOee(FACTORY, [], "last_7_days").plant!;
    expect(
      Math.abs(w.availability! * w.performance! * w.quality.value - w.oee!),
    ).toBeLessThan(1e-9);
  });
});
