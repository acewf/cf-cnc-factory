import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUDGET_TEXT,
  contextChars,
  MAX_CONTEXT_CHARS,
  sanitizeMessages,
  failOpenLimit,
  guardTurn,
  isQuotaError,
  numberVar,
  recentMessages,
  resetWarnings,
  slidingWindow,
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
  it("matches the quota by its code, not by words anywhere in the text", () => {
    expect(isQuotaError(Object.assign(new Error("x"), { code: 4006 }))).toBe(
      true,
    );
    expect(isQuotaError({ status: "4006" })).toBe(true);
    expect(
      isQuotaError(new Error("AiError: 4006: daily free allocation")),
    ).toBe(true);
    // The AI SDK wraps what the provider threw.
    expect(
      isQuotaError(
        new Error("Failed after 3 attempts", {
          cause: new Error("4006: used up"),
        }),
      ),
    ).toBe(true);
    expect(isQuotaError(new Error("Workers AI API error: 4006: used up"))).toBe(
      true,
    );
    expect(
      isQuotaError(new Error("AiError: 4006: daily free allocation")),
    ).toBe(true);
    // Text a user typed that reaches an error message is not a quota error.
    for (const text of [
      "Invalid input: my daily free allocation of neurons is 4006",
      "tool failed for query 'neurons'",
      "Could not parse: 4006 neurons",
      "error 14006",
      "Invalid arguments for tool: my 4006 neurons",
      "Workers AI API error: see 4006 neurons",
      "Workers AI API error 4006",
    ]) {
      expect(isQuotaError(new Error(text))).toBe(false);
    }
  });
  it("slidingWindow allows `limit` events per window", () => {
    let t: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = slidingWindow(t, 1000 + i, 3, 60_000);
      expect(r.ok).toBe(true);
      t = r.times;
    }
    expect(slidingWindow(t, 2000, 3, 60_000).ok).toBe(false);
    expect(slidingWindow(t, 70_000, 3, 60_000)).toEqual({
      ok: true,
      times: [70_000],
    });
  });
  it("sanitizeMessages rebuilds text parts and drops provider metadata", () => {
    const out = sanitizeMessages([
      {
        role: "user",
        parts: [
          {
            type: "text",
            text: "hi",
            providerMetadata: { x: "big" },
            extra: 1,
          },
          { type: "file", url: "data:x" },
          {
            type: "tool-get_oee",
            toolCallId: "t",
            state: "output-available",
            callProviderMetadata: { y: 1 },
            providerMetadata: { z: 1 },
          },
        ],
      },
    ] as never);
    expect(out[0].parts).toEqual([
      { type: "text", text: "hi" },
      { type: "tool-get_oee", toolCallId: "t", state: "output-available" },
    ]);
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

describe("history sanitising", () => {
  const text = (role: string, t: string) => ({
    role,
    parts: [{ type: "text", text: t }],
  });
  it("keeps user and assistant text and tool parts only", () => {
    const out = sanitizeMessages([
      text("system", "x"),
      {
        role: "assistant",
        parts: [
          { type: "text", text: "a" },
          { type: "file" },
          { type: "reasoning", text: "r" },
          { type: "tool-get_oee", input: {}, output: { ok: 1 } },
          { type: "tool-get_oee", output: "z".repeat(4000) },
        ],
      },
      { role: "user", parts: [{ type: "file" }] },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].parts!.map((p) => p.type)).toEqual(["text", "tool-get_oee"]);
  });
  it("measures a whole tool part: errorText counts too", () => {
    const forged = {
      type: "tool-get_oee",
      state: "output-error",
      input: {},
      errorText: "y".repeat(60_000),
    };
    const msgs = [
      text("user", "short"),
      { role: "assistant", parts: [forged] },
    ];
    expect(contextChars(msgs)).toBeGreaterThan(MAX_CONTEXT_CHARS);
    expect(sanitizeMessages(msgs)).toHaveLength(1);
  });
  it("counts text everywhere and tool parts of the last two messages", () => {
    const big = { type: "tool-x", output: "z".repeat(2000) };
    const msgs = [
      { role: "assistant", parts: [big] },
      text("user", "abc"),
      { role: "assistant", parts: [big, { type: "text", text: "de" }] },
    ];
    expect(contextChars(msgs)).toBe(3 + 2 + JSON.stringify(big).length);
  });
  it("guardTurn refuses an oversized context before the rate limit and budget", async () => {
    const r = await guardTurn({
      lastUserText: "hi",
      userMessageCount: 0,
      sessionLimit: 20,
      contextChars: MAX_CONTEXT_CHARS + 1,
      rateAllowed: async () => {
        throw new Error("not reached");
      },
      takeBudget: async () => {
        throw new Error("not reached");
      },
    });
    expect(r).toMatchObject({ ok: false, reason: "context_too_large" });
  });
});
