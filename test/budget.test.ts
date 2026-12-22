import { describe, expect, it } from "vitest";
import { decide, exhaust } from "../src/budget-logic";

describe("budget decision", () => {
  it("allows until the limit and counts only allowed turns", () => {
    let row = null as ReturnType<typeof decide>["next"] | null;
    for (let i = 1; i <= 25; i++) {
      const d = decide(row, 25);
      expect(d.ok).toBe(true);
      expect(d.used).toBe(i);
      row = d.next;
    }
    const over = decide(row, 25);
    expect(over).toMatchObject({ ok: false, used: 25, limit: 25 });
    expect(over.next.n).toBe(25);
  });
  it("refuses everything once the day is marked exhausted", () => {
    const row = exhaust({ n: 3, exhausted: false });
    expect(decide(row, 25)).toMatchObject({ ok: false, used: 3 });
    expect(exhaust(null)).toEqual({ n: 0, exhausted: true });
  });
});
