import { describe, expect, it } from "vitest";
import { FACTORY, FACTORY_NOW } from "../src/data";
import { buildSnapshot } from "../src/snapshot";

describe("buildSnapshot", () => {
  const s = buildSnapshot(FACTORY, [], FACTORY_NOW);
  it("states the plant clock and shift", () => {
    expect(s.clock_local).toBe("Wed 16 Dec 15:00 America/Chicago");
    expect(s.shift).toBe("Late 14:00–22:00");
    expect(s.previous_shift_key).toBe("Early|2026-12-16");
    expect(s.plant_oee).toBeCloseTo(0.77, 2);
  });
  it("has one card per machine with alerts counted per machine", () => {
    expect(s.machines.map((m) => m.id)).toEqual([
      "cnc-01",
      "cnc-02",
      "cnc-03",
      "cnc-04",
      "cnc-05",
    ]);
    expect(s.alerts).toHaveLength(4);
    const by = Object.fromEntries(s.machines.map((m) => [m.id, m]));
    expect(by["cnc-04"].alert_count).toBe(2);
    expect(by["cnc-04"].state).toBe("stopped");
    expect(by["cnc-02"].tool?.tool_number).toBe(3);
    expect(by["cnc-05"].program).toBe(5002);
    expect(by["cnc-03"].oee).toBeCloseTo(0.638, 2);
    expect(by["cnc-03"].tool).toMatchObject({
      tool_number: 5,
      accelerating: true,
      due: true,
    });
    expect(by["cnc-01"].tool).toMatchObject({
      accelerating: false,
      due: false,
    });
  });
});
