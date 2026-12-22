import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUDGET_TEXT,
  failOpenLimit,
  guardTurn,
  isQuotaError,
  numberVar,
  recentMessages,
  resetWarnings,
  type GuardInput,
} from "../src/guards";

const input = (over: Partial<GuardInput> = {}): GuardInput => ({
  lastUserText: "hi",
  userMessageCount: 1,
  sessionLimit: 20,
  rateAllowed: async () => true,
  takeBudget: async () => ({ ok: true }),
  ...over,
});

describe("guardTurn", () => {
  it("lets a normal turn through and spends the budget", async () => {
    const take = vi.fn(async () => ({ ok: true }));
    expect(await guardTurn(input({ takeBudget: take }))).toEqual({ ok: true });
    expect(take).toHaveBeenCalledOnce();
  });
  it("refuses a message over 1000 characters without touching the budget", async () => {
    const take = vi.fn(async () => ({ ok: true }));
    const r = await guardTurn(
      input({ lastUserText: "x".repeat(1001), takeBudget: take }),
    );
    expect(r).toMatchObject({ ok: false, reason: "too_long" });
    expect(
      (await guardTurn(input({ lastUserText: "x".repeat(1000) }))).ok,
    ).toBe(true);
    expect(take).not.toHaveBeenCalled();
  });
  it("refuses at the session turn limit", async () => {
    expect(await guardTurn(input({ userMessageCount: 20 }))).toMatchObject({
      reason: "session_limit",
    });
    expect((await guardTurn(input({ userMessageCount: 19 }))).ok).toBe(true);
  });
  it("allows turn 20 and refuses turn 21 when the count excludes the current message", async () => {
    // 19 earlier user messages: this is turn 20
    expect((await guardTurn(input({ userMessageCount: 19 }))).ok).toBe(true);
    // 20 earlier: this is turn 21
    expect(await guardTurn(input({ userMessageCount: 20 }))).toMatchObject({
      reason: "session_limit",
    });
  });
  it("refuses when the rate limit says no", async () => {
    expect(
      await guardTurn(input({ rateAllowed: async () => false })),
    ).toMatchObject({ reason: "rate_limited" });
  });
  it("answers the budget sentence when the day is used up", async () => {
    const r = await guardTurn(
      input({ takeBudget: async () => ({ ok: false }) }),
    );
    expect(r).toEqual({ ok: false, reason: "budget", reply: BUDGET_TEXT });
  });
});

describe("failOpenLimit", () => {
  beforeEach(resetWarnings);
  it("returns the binding's answer", async () => {
    expect(
      await failOpenLimit(
        "CHAT_RATE",
        { limit: async () => ({ success: false }) },
        "k",
      ),
    ).toBe(false);
  });
  it("fails open and warns once per isolate when the binding is missing or throws", async () => {
    const warn = vi.fn();
    expect(await failOpenLimit("CHAT_RATE", undefined, "k", warn)).toBe(true);
    const broken = {
      limit: async () => {
        throw new Error("boom");
      },
    };
    expect(await failOpenLimit("CHAT_RATE", broken, "k", warn)).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
    expect(await failOpenLimit("CONNECT_RATE", broken, "k", warn)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe("isQuotaError and helpers", () => {
  it("recognises the daily allocation error", () => {
    expect(
      isQuotaError(
        new Error(
          "4006: you have used up your daily free allocation of 10,000 neurons",
        ),
      ),
    ).toBe(true);
    expect(isQuotaError("4006: x")).toBe(true);
    expect(isQuotaError(new Error("socket closed"))).toBe(false);
    expect(isQuotaError(undefined)).toBe(false);
  });
  it("reads numeric vars with a fallback", () => {
    expect(numberVar("25", 1)).toBe(25);
    expect(numberVar(undefined, 20)).toBe(20);
    expect(numberVar("abc", 120)).toBe(120);
  });
  it("keeps the last N messages, starting at a user message", () => {
    const m = ["user", "assistant", "user", "assistant", "user"].map(
      (role, i) => ({ role, i }),
    );
    expect(recentMessages(m, 4).map((x) => x.i)).toEqual([2, 3, 4]);
    expect(recentMessages(m, 10).map((x) => x.i)).toEqual([0, 1, 2, 3, 4]);
    expect(recentMessages(m, 1).map((x) => x.i)).toEqual([4]);
    expect(recentMessages([{ role: "assistant" }], 3)).toEqual([]);
  });
});
