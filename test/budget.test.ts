import { describe, expect, it } from "vitest";
import {
  decide,
  decideCount,
  decideSession,
  decideTake,
  exhaust,
} from "../src/budget-logic";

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

describe("wider network and issue caps", () => {
  it("a /48 share binds across several /64 clients", () => {
    // Two /64s of one /48: 6 turns each would be 12; the /48 allows 12 in all.
    let global = null as ReturnType<typeof decideTake>["nextGlobal"] | null;
    const mine = [0, 0];
    let wide = 0;
    let ok = 0;
    for (let i = 0; i < 40; i++) {
      const c = i % 2;
      const d = decideTake(global, mine[c], 25, 6, wide, 12);
      if (d.ok) ok++;
      global = d.nextGlobal;
      mine[c] = d.nextClient;
      wide = d.nextCoarse;
    }
    expect(ok).toBe(12);
    expect(wide).toBe(12);
    expect(decideTake(null, 0, 25, 6, 12, 12)).toMatchObject({
      ok: false,
      reason: "client",
    });
  });
  it("a refused take counts nothing at any tier", () => {
    const d = decideTake({ n: 1, exhausted: false }, 6, 25, 6, 3, 12);
    expect(d).toMatchObject({ ok: false, nextClient: 6, nextCoarse: 3 });
    expect(d.nextGlobal.n).toBe(1);
  });
  const limits = { global: 500, client: 10, coarse: 30 };
  it("sessions: client, /48 and day caps each refuse, counting nothing", () => {
    expect(decideSession(0, 0, 0, limits)).toMatchObject({
      ok: true,
      nextGlobal: 1,
      nextClient: 1,
      nextCoarse: 1,
    });
    expect(decideSession(5, 10, 5, limits)).toMatchObject({
      ok: false,
      reason: "client",
      nextGlobal: 5,
    });
    expect(decideSession(5, 2, 30, limits)).toMatchObject({ ok: false });
    expect(decideSession(500, 0, 0, limits)).toMatchObject({
      ok: false,
      reason: "global",
    });
  });
  it("three /64s of one /48 get 30 sessions in all", () => {
    let wide = 0;
    let global = 0;
    const per = [0, 0, 0];
    let ok = 0;
    for (let i = 0; i < 60; i++) {
      const c = i % 3;
      const d = decideSession(global, per[c], wide, limits);
      if (d.ok) ok++;
      global = d.nextGlobal;
      per[c] = d.nextClient;
      wide = d.nextCoarse;
    }
    expect(ok).toBe(30);
  });
});
