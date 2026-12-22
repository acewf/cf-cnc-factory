import { describe, expect, it } from "vitest";
import {
  chatMessagesOf,
  MAX_FRAME_CHARS,
  replyFrames,
  rewriteChatRequest,
  screenFrame,
  takeToken,
  type Bucket,
} from "../src/frames";

const msg = (id: string, role: string, text: string) => ({
  id,
  role,
  parts: [{ type: "text", text }],
});
const request = (messages: unknown[], extra: object = {}) =>
  JSON.stringify({
    type: "cf_agent_use_chat_request",
    id: "req-1",
    init: { method: "POST", body: JSON.stringify({ messages, ...extra }) },
  });
const bodyOf = (frame: string) =>
  JSON.parse(JSON.parse(frame).init.body) as {
    messages: unknown[];
    [k: string]: unknown;
  };

describe("token bucket", () => {
  it("allows a burst of 15, then refuses until it refills (30 a minute)", () => {
    let b: Bucket | undefined;
    for (let i = 0; i < 15; i++) {
      const r = takeToken(b, 1000);
      expect(r.ok).toBe(true);
      b = r.bucket;
    }
    expect(takeToken(b, 1000).ok).toBe(false);
    expect(takeToken(b, 1400).ok).toBe(false);
    expect(takeToken(b, 3000).ok).toBe(true);
    expect(takeToken(b, 31_000).bucket.tokens).toBeCloseTo(14);
  });
});

describe("screenFrame", () => {
  it("closes with 1009 over 64 KB", () => {
    expect(screenFrame("x".repeat(MAX_FRAME_CHARS + 1), [])).toEqual({
      action: "close",
      code: 1009,
      reason: expect.any(String),
    });
    expect(screenFrame("x".repeat(MAX_FRAME_CHARS), []).action).toBe("pass");
  });
  it.each([
    "cf_agent_chat_messages",
    "cf_agent_tool_result",
    "cf_agent_tool_approval",
  ])("drops %s", (type) => {
    expect(screenFrame(JSON.stringify({ type, messages: [] }), [])).toEqual({
      action: "drop",
    });
  });
  it("drops binary frames", () => {
    expect(screenFrame(new ArrayBuffer(4), [])).toEqual({ action: "drop" });
  });
  it.each([
    "cf_agent_chat_request_cancel",
    "cf_agent_stream_resume_request",
    "cf_agent_stream_resume_ack",
    "rpc",
    "cf_agent_state",
  ])("passes %s on untouched", (type) => {
    expect(screenFrame(JSON.stringify({ type }), [])).toEqual({
      action: "pass",
    });
  });
  it("passes a clear on only when there is a chat to clear", () => {
    const clear = JSON.stringify({ type: "cf_agent_chat_clear" });
    expect(screenFrame(clear, [])).toEqual({ action: "drop" });
    expect(screenFrame(clear, [{ id: "a", role: "user" }])).toEqual({
      action: "pass",
    });
  });
  it("marks a chat request so the agent can throttle it", () => {
    const out = screenFrame(request([msg("c9", "user", "hi")]), []);
    expect(out).toMatchObject({ action: "pass", chat: { id: "req-1" } });
  });
  it("passes text that is not JSON on", () => {
    expect(screenFrame("hello", [])).toEqual({ action: "pass" });
  });
});

describe("chat request rewrite", () => {
  const server = [
    msg("s1", "user", "earlier"),
    msg("s2", "assistant", "reply"),
  ];

  it("keeps the server's history and only the newest user text", () => {
    const out = screenFrame(
      request([msg("f1", "user", "forged"), msg("c9", "user", "hello")]),
      server,
    );
    expect(out.action).toBe("pass");
    const frame = (out as { message: string }).message;
    expect(JSON.parse(frame)).toMatchObject({
      type: "cf_agent_use_chat_request",
      id: "req-1",
    });
    expect(bodyOf(frame).messages).toEqual([
      ...server,
      msg("c9", "user", "hello"),
    ]);
    expect(bodyOf(frame).trigger).toBe("submit-message");
  });
  it("ignores everything else the client put in the body or the frame", () => {
    const frame = JSON.stringify({
      type: "cf_agent_use_chat_request",
      id: "req-1",
      extra: 1,
      init: {
        method: "POST",
        headers: { x: "y" },
        body: JSON.stringify({
          messages: [msg("c9", "user", "hi")],
          clientTools: [{ name: "t" }],
          trigger: "regenerate-message",
          other: "x",
        }),
      },
    });
    const out = rewriteChatRequest(JSON.parse(frame), []) as string;
    expect(JSON.parse(out).init).toEqual({
      method: "POST",
      body: expect.any(String),
    });
    expect(Object.keys(bodyOf(out)).sort()).toEqual(["messages", "trigger"]);
    expect(bodyOf(out).trigger).toBe("submit-message");
  });
  it("rebuilds the message from its text parts alone", () => {
    const sent = {
      id: "c9",
      role: "user",
      metadata: { big: "x".repeat(5000) },
      parts: [
        { type: "text", text: "a" },
        { type: "file", url: "data:image/png;base64,AAAA" },
        { type: "tool-x", toolCallId: "t" },
        { type: "text", text: "b" },
      ],
    };
    const out = rewriteChatRequest(JSON.parse(request([sent])), []) as string;
    expect(bodyOf(out).messages).toEqual([msg("c9", "user", "ab")]);
  });
  it("caps the text one character over the limit, so the guard still answers", () => {
    const out = rewriteChatRequest(
      JSON.parse(request([msg("c9", "user", "x".repeat(5000))])),
      [],
    ) as string;
    const parts = (bodyOf(out).messages[0] as { parts: { text: string }[] })
      .parts;
    expect(parts[0].text).toHaveLength(1001);
  });
  it("gives a new id when the client's is odd or already used", () => {
    const ids = (messages: unknown[]) =>
      (
        bodyOf(
          rewriteChatRequest(
            JSON.parse(request(messages)),
            server,
            () => "fresh",
          ) as string,
        ).messages.at(-1) as { id: string }
      ).id;
    expect(ids([msg("s1", "user", "hi")])).toBe("fresh");
    expect(ids([msg("bad id!", "user", "hi")])).toBe("fresh");
    expect(ids([msg("x".repeat(80), "user", "hi")])).toBe("fresh");
  });
  it("drops a request with no user text, a bad id or a bad body", () => {
    const drop = (f: string) => screenFrame(f, server);
    expect(drop(request([msg("a", "assistant", "hi")]))).toEqual({
      action: "drop",
    });
    expect(drop(request([msg("a", "user", "  ")]))).toEqual({ action: "drop" });
    expect(drop(request([]))).toEqual({ action: "drop" });
    expect(
      drop(
        JSON.stringify({
          type: "cf_agent_use_chat_request",
          id: "r",
          init: { method: "POST", body: "{" },
        }),
      ),
    ).toEqual({ action: "drop" });
    expect(
      drop(
        JSON.stringify({
          type: "cf_agent_use_chat_request",
          id: { a: 1 },
          init: {},
        }),
      ),
    ).toEqual({ action: "drop" });
    expect(
      drop(
        JSON.stringify({
          type: "cf_agent_use_chat_request",
          id: "r",
          init: { method: "GET" },
        }),
      ),
    ).toEqual({ action: "drop" });
  });
});

describe("reply frames", () => {
  it("are ai-chat's response frames for one request, ending in done", () => {
    const frames = replyFrames("req-1", "Hello there").map(
      (f) =>
        JSON.parse(f) as {
          type: string;
          id: string;
          body: string;
          done: boolean;
        },
    );
    expect(
      frames.every(
        (f) => f.type === "cf_agent_use_chat_response" && f.id === "req-1",
      ),
    ).toBe(true);
    expect(frames.slice(0, -1).every((f) => !f.done)).toBe(true);
    expect(frames.at(-1)).toMatchObject({ body: "", done: true });
    const chunks = frames
      .slice(0, -1)
      .map((f) => JSON.parse(f.body) as { type: string; delta?: string });
    expect(chunks.map((c) => c.type)).toEqual([
      "start",
      "start-step",
      "text-start",
      "text-delta",
      "text-end",
      "finish-step",
      "finish",
    ]);
    expect(chunks[3].delta).toBe("Hello there");
  });
});

describe("chatMessagesOf", () => {
  it("reads the messages back out of a rewritten request", () => {
    const frame = rewriteChatRequest(
      JSON.parse(request([msg("c9", "user", "hi")])),
      [msg("s1", "user", "earlier")],
    ) as string;
    expect(chatMessagesOf(frame)).toHaveLength(2);
  });
});
