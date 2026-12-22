import { describe, expect, it } from "vitest";
import { decide, decideCount, decideTake, exhaust } from "../src/budget-logic";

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

describe("per-client share", () => {
  it("counts a client's units up to its limit", () => {
    expect(decideCount(0, 2)).toEqual({ ok: true, used: 1, limit: 2 });
    expect(decideCount(1, 2)).toEqual({ ok: true, used: 2, limit: 2 });
    expect(decideCount(2, 2)).toEqual({ ok: false, used: 2, limit: 2 });
  });
  it("takes from both the day and the client, or from neither", () => {
    const d = decideTake({ n: 3, exhausted: false }, 5, 25, 6);
    expect(d).toMatchObject({ ok: true, used: 4, nextClient: 6 });
    expect(d.nextGlobal.n).toBe(4);
    const capped = decideTake({ n: 3, exhausted: false }, 6, 25, 6);
    expect(capped).toMatchObject({
      ok: false,
      reason: "client",
      nextClient: 6,
    });
    expect(capped.nextGlobal.n).toBe(3);
  });
  it("names the day's cap first when both are used up", () => {
    expect(decideTake({ n: 25, exhausted: false }, 6, 25, 6)).toMatchObject({
      ok: false,
      reason: "global",
    });
    expect(decideTake(exhaust(null), 0, 25, 6)).toMatchObject({
      ok: false,
      reason: "global",
      nextClient: 0,
    });
  });
  it("one client cannot drain the day: 6 of 25", () => {
    let global = null as ReturnType<typeof decideTake>["nextGlobal"] | null;
    let mine = 0;
    let ok = 0;
    for (let i = 0; i < 30; i++) {
      const d = decideTake(global, mine, 25, 6);
      if (d.ok) ok++;
      global = d.nextGlobal;
      mine = d.nextClient;
    }
    expect(ok).toBe(6);
    expect(global?.n).toBe(6);
  });
});
