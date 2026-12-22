import { describe, expect, it } from "vitest";
import { FACTORY, FACTORY_NOW } from "../src/data";
import type { Tool, WearRow } from "../src/domain/types";
import {
  accel,
  lifeState,
  orientedWear,
  theilSen,
  toolEol,
  toolStatus,
} from "../src/domain/wear";

const tool = (over: Partial<Tool> = {}): Tool => ({
  device_id: "cnc-01",
  tool_number: 1,
  description: "t",
  wear_limit: 0.08,
  cumulative_wear: 0,
  cumulative_wear_z: null,
  life_parts: null,
  parts_since_change: 0,
  prewarn_pct: 0.8,
  changed_at: 0,
  product_code: null,
  ...over,
});

/** rows whose true wear is w0 + slope * x, probed every `every` parts, OD sign */
const rows = (n: number, slope: number, every = 10, w0 = 0.002): WearRow[] =>
  Array.from({ length: n }, (_, i) => {
    const w = w0 + slope * (i + 1) * every;
    return {
      device_id: "cnc-01",
      ts: 1000 + i * 600,
      tool: 1,
      axis: "X",
      program: 1,
      ordinal: 1,
      measured: 10,
      nominal: 10,
      error: 2 * w,
      correction: 0,
      wear_before: 0,
      wear_after: 0,
      band: "ok",
      divisor: 2,
      probe_every: every,
      tol: 0.02,
    } as WearRow;
  });

describe("wear", () => {
  it("fits Theil-Sen on a known set and shrugs off an outlier", () => {
    const fit = theilSen([1, 2, 3, 4, 5], [2, 4, 6, 8, 100])!;
    expect(fit.slope).toBe(2);
    expect(fit.intercept).toBe(0);
    expect(theilSen([1, 1], [1, 2])).toBeNull();
  });
  it("turns the sign of an outside-diameter wear positive", () => {
    const s = orientedWear(rows(6, 0.0001)).X;
    expect(s.ws.every((w) => w > 0)).toBe(true);
    expect(s.xs).toEqual([10, 20, 30, 40, 50, 60]);
  });
  it("is learning under 5 events and flat on a flat slope", () => {
    expect(toolEol(tool(), rows(4, 0.0001)).eol_state).toBe("learning");
    const flat = toolEol(tool(), rows(10, 0));
    expect(flat.eol_state).toBe("flat");
    expect(flat.est_parts_to_limit).toBeNull();
  });
  it("counts parts to the limit from the fitted line", () => {
    // wear 0.002 + 0.0001 x; 20 events -> x = 200, w = 0.022; limit 0.08
    const e = toolEol(tool(), rows(20, 0.0001));
    expect(e.eol_state).toBe("tracking");
    expect(e.eol_binding).toBe("wear");
    expect(e.est_parts_to_limit).toBe(580);
    expect(e.est_parts_to_limit_min).toBe(571);
    expect(e.swap_soon).toBe(false);
  });
  it("lets the part-count life bind when it is shorter", () => {
    const e = toolEol(
      tool({ life_parts: 250, parts_since_change: 200 }),
      rows(20, 0.0001),
    );
    expect(e.eol_binding).toBe("parts");
    expect(e.est_parts_to_limit).toBe(50);
    expect(e.swap_soon).toBe(false);
    const none = toolEol(
      tool({ life_parts: 1200, parts_since_change: 1010 }),
      [],
    );
    expect(none.eol_binding).toBe("parts");
    expect(none.est_parts_to_limit).toBe(190);
  });
  it("evaluates the life state at the prewarn share", () => {
    expect(lifeState(tool({ cumulative_wear: -0.063 }))).toBe("ok");
    expect(lifeState(tool({ cumulative_wear: -0.064 }))).toBe("prewarn");
    expect(lifeState(tool({ cumulative_wear: -0.08 }))).toBe("expired");
    expect(
      lifeState(tool({ life_parts: 1200, parts_since_change: 1010 })),
    ).toBe("prewarn");
  });
  it("needs 42 events and half the wear life to call acceleration", () => {
    const young = orientedWear(rows(60, 0.00001)).X;
    expect(
      accel({ xs: young.xs.slice(0, 41), ws: young.ws.slice(0, 41) }, tool())
        .accel_ratio,
    ).toBeNull();
    const xs = Array.from({ length: 60 }, (_, i) => i + 1);
    const ws = xs.map((x) => 0.0001 * x + (x > 35 ? 0.0004 * (x - 35) : 0));
    expect(
      accel({ xs, ws }, tool({ cumulative_wear: -0.05 })).accelerating,
    ).toBe(true);
    expect(
      accel({ xs, ws }, tool({ cumulative_wear: -0.02 })).accelerating,
    ).toBe(false);
  });
  it("ranks the due tools by time to limit", () => {
    const all = toolStatus(FACTORY, FACTORY_NOW);
    expect(all).toHaveLength(11);
    const due = all.filter((t) => t.due);
    expect(due.map((t) => `${t.device_id}/${t.tool_number}`)).toEqual([
      "cnc-02/3",
      "cnc-03/5",
      "cnc-04/2",
    ]);
    const [a, b, c] = due;
    expect(a.est_parts_to_limit).toBeGreaterThanOrEqual(90);
    expect(a.est_parts_to_limit).toBeLessThanOrEqual(115);
    expect(a.eta_local).toMatch(/^Wed 16 Dec (19:[3-5]\d|20:\d\d|21:[0-2]\d)$/);
    expect(a.life_state).toBe("prewarn");
    expect(b.accelerating).toBe(true);
    expect(b.accel_ratio).toBeGreaterThanOrEqual(1.5);
    expect(c.eol_binding).toBe("parts");
    expect(c.est_parts_to_limit).toBe(190);
    expect(c.life_state).toBe("prewarn");
    for (const t of all.slice(3)) {
      expect(t.life_state).toBe("ok");
      expect(t.accelerating).toBe(false);
      expect(t.eta_run_h!).toBeGreaterThan(40);
    }
  });
});
