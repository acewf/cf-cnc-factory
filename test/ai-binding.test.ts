// The normaliser against a captured Workers AI stream (test/fixtures, trimmed
// from a real forced get_tool_status call): run through the real provider and
// streamText, the raw binding doubles text and tool-call arguments, the
// normalised one does not.

import { readFileSync } from "node:fs";
import { streamText, stepCountIs } from "ai";
import { createWorkersAI } from "workers-ai-provider";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  createSseNormalizer,
  normalizeAiBinding,
  normalizeSseEvent,
} from "../src/ai-binding";
import { stepPolicy } from "../src/intent";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const streamOf = (text: string, size = text.length) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      const bytes = new TextEncoder().encode(text);
      for (let i = 0; i < bytes.length; i += size)
        c.enqueue(bytes.slice(i, i + size));
      c.close();
    },
  });

const fakeAi = (text: string, size?: number) =>
  ({ run: async () => streamOf(text, size) }) as unknown as Ai;

async function collect(s: ReadableStream<Uint8Array>) {
  return await new Response(s).text();
}

async function turn(ai: Ai) {
  const result = streamText({
    model: createWorkersAI({ binding: ai })(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    ),
    prompt: "which machine needs a tool change?",
    tools: {
      get_tool_status: {
        description: "tool status",
        inputSchema: z.object({
          only_due: z.boolean().optional(),
          limit: z.number().optional(),
        }),
        execute: async () => ({ ok: true }),
      },
    },
    stopWhen: stepCountIs(1),
  });
  const calls: { toolName: string; input: unknown }[] = [];
  let text = "";
  const errors: unknown[] = [];
  for await (const part of result.fullStream) {
    if (part.type === "tool-call")
      calls.push({ toolName: part.toolName, input: part.input });
    if (part.type === "text-delta") text += part.text;
    if (part.type === "error") errors.push(part.error);
  }
  return { calls, text, errors };
}

describe("normalizeSseEvent", () => {
  it("drops response and tool_calls when they equal their OpenAI-style twins", () => {
    const delta = {
      content: "a",
      tool_calls: [
        { id: "x", index: 0, function: { name: "get_oee", arguments: "{}" } },
      ],
    };
    expect(
      normalizeSseEvent({
        choices: [{ delta }],
        response: "a",
        tool_calls: [{ name: "get_oee", arguments: "{}" }],
        usage: { n: 1 },
      }),
    ).toEqual({ choices: [{ delta }], usage: { n: 1 } });
  });
  it("keeps a response that differs from delta.content (content '' + response)", () => {
    const e = { choices: [{ delta: { content: "" } }], response: "text" };
    expect(normalizeSseEvent(e)).toBe(e);
  });
  it("compares arguments as JSON, so an object and its string are equal", () => {
    const e = {
      choices: [
        {
          delta: {
            tool_calls: [
              { function: { name: "get_oee", arguments: '{"a": 1}' } },
            ],
          },
        },
      ],
      tool_calls: [{ name: "get_oee", arguments: { a: 1 } }],
    };
    expect(normalizeSseEvent(e)).toEqual({ choices: e.choices });
  });
  it("keeps top-level tool_calls when delta.tool_calls is empty or missing", () => {
    const calls = [{ name: "get_oee", arguments: "{}" }];
    const e = { choices: [{ delta: { tool_calls: [] } }], tool_calls: calls };
    expect(normalizeSseEvent(e)).toBe(e);
    const e2 = { choices: [{ delta: { content: "" } }], tool_calls: calls };
    expect(normalizeSseEvent(e2)).toBe(e2);
  });
  it("drops an odd-typed legacy fragment next to a present delta.tool_calls", () => {
    const e = {
      choices: [
        { delta: { tool_calls: [{ function: { arguments: "77.0" } }] } },
      ],
      tool_calls: [{ arguments: 77 }],
    };
    expect(normalizeSseEvent(e)).toEqual({ choices: e.choices });
  });
  it("drops a numeric response beside a differing delta.content", () => {
    expect(
      normalizeSseEvent({
        choices: [{ delta: { content: "77.0" } }],
        response: 77,
      }),
    ).toEqual({ choices: [{ delta: { content: "77.0" } }] });
    expect(
      normalizeSseEvent({
        choices: [{ delta: { content: " 16" } }],
        response: 16,
      }),
    ).toEqual({ choices: [{ delta: { content: " 16" } }] });
  });
  it("keeps a numeric response when delta.content is missing or empty", () => {
    const e = { choices: [{ delta: { content: "" } }], response: 77 };
    expect(normalizeSseEvent(e)).toBe(e);
    const e2 = { choices: [{ delta: {} }], response: 77 };
    expect(normalizeSseEvent(e2)).toBe(e2);
  });
  it("keeps a legacy-only response (no delta.content string)", () => {
    const e = { choices: [{ delta: {} }], response: "text", tool_calls: [] };
    expect(normalizeSseEvent(e)).toEqual({
      choices: [{ delta: {} }],
      response: "text",
    });
    expect(normalizeSseEvent({ choices: [], response: "" })).toEqual({
      choices: [],
    });
    const e2 = { choices: [{ delta: { role: "assistant" } }], response: "t" };
    expect(normalizeSseEvent(e2)).toBe(e2);
  });
  it("keeps legacy-only tool_calls (non-empty, no delta.tool_calls)", () => {
    const e = {
      choices: [{ delta: { content: "" } }],
      response: "",
      tool_calls: [{ name: "get_oee", arguments: "{}" }],
    };
    expect(normalizeSseEvent(e)).toEqual({
      choices: [{ delta: { content: "" } }],
      tool_calls: [{ name: "get_oee", arguments: "{}" }],
    });
  });
  it("leaves events without choices alone", () => {
    const e = { response: "", usage: { n: 1 } };
    expect(normalizeSseEvent(e)).toBe(e);
    expect(normalizeSseEvent(null)).toBeNull();
    expect(normalizeSseEvent("x")).toBe("x");
  });
});

describe("createSseNormalizer", () => {
  const run = async (input: string, size: number) =>
    collect(streamOf(input, size).pipeThrough(createSseNormalizer()));

  it("keeps [DONE], non-JSON lines and comments untouched", async () => {
    const input = ": keepalive\n\ndata: not json\n\ndata: [DONE]\n\n";
    expect(await run(input, input.length)).toBe(input);
  });
  it("handles events split across chunk boundaries", async () => {
    const input = fixture("text.sse");
    const whole = await run(input, input.length);
    expect(await run(input, 7)).toBe(whole);
    expect(whole).not.toContain('"response":"Hel"');
    expect(whole).toContain('"content":"Hel"');
    expect(whole.endsWith("data: [DONE]\n\n")).toBe(true);
  });
});

describe("line framing", () => {
  const crlf = (t: string) => t.replace(/\n/g, "\r\n");
  it("streams CRLF events incrementally and de-duplicates them", async () => {
    const input = crlf(fixture("forced-tool.sse"));
    const out = streamOf(input, 9).pipeThrough(createSseNormalizer());
    const reader = out.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    // the first line comes out before the input is finished
    expect(new TextDecoder().decode(first.value)).toMatch(/\r\n$/);
    reader.releaseLock();
    const { calls, errors } = await turn(normalizeAiBinding(fakeAi(input, 9)));
    expect(errors).toEqual([]);
    expect(calls).toEqual([
      { toolName: "get_tool_status", input: { only_due: true, limit: 1 } },
    ]);
  });
  it("de-duplicates a data line inside a multi-line event", async () => {
    const input =
      'event: message\nid: 7\ndata: {"choices":[{"delta":{"content":"A"}}],"response":"A","tool_calls":[]}\n\n';
    const out = await collect(
      streamOf(input, 5).pipeThrough(createSseNormalizer()),
    );
    expect(out).toBe(
      'event: message\nid: 7\ndata: {"choices":[{"delta":{"content":"A"}}]}\n\n',
    );
  });
});

describe("empty tool lists", () => {
  it("are removed with tool_choice before the binding is called", async () => {
    const seen: Record<string, unknown>[] = [];
    const ai = {
      run: async (_m: string, inputs: Record<string, unknown>) => {
        seen.push({ ...inputs });
        return { response: "ok" };
      },
    } as unknown as Ai;
    const w = normalizeAiBinding(ai);
    await w.run(
      "m" as never,
      { tools: [], tool_choice: "none", x: 1 } as never,
    );
    await w.run(
      "m" as never,
      { tools: [{ a: 1 }], tool_choice: "auto" } as never,
    );
    expect(seen[0]).toEqual({ x: 1 });
    expect(seen[1]).toEqual({ tools: [{ a: 1 }], tool_choice: "auto" });
  });
});

describe("per-step requests with the step policy", () => {
  it("sends no tools field on the last step", async () => {
    const seen: Record<string, unknown>[] = [];
    const tool = (n: string) => ({
      description: n,
      inputSchema: z.object({}),
      execute: async () => ({ ok: true }),
    });
    const tools = { a: tool("a"), b: tool("b") };
    const called: string[] = [];
    const ai = {
      run: async (_m: string, inputs: Record<string, unknown>) => {
        seen.push(JSON.parse(JSON.stringify(inputs)));
        const n = seen.length;
        const evt = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
        const body =
          n < 3
            ? evt({
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          id: `c${n}`,
                          index: 0,
                          type: "function",
                          function: {
                            name: n === 1 ? "a" : "b",
                            arguments: "{}",
                          },
                        },
                      ],
                    },
                    finish_reason: "tool_calls",
                  },
                ],
              })
            : evt({
                choices: [
                  {
                    index: 0,
                    delta: { content: "done" },
                    finish_reason: "stop",
                  },
                ],
              });
        return streamOf(body + "data: [DONE]\n\n");
      },
    } as unknown as Ai;
    const route = {
      group: "t",
      tools: ["a", "b"] as never[],
      followUps: ["b"] as never[],
      force: null,
    };
    const result = streamText({
      model: createWorkersAI({ binding: normalizeAiBinding(ai) })("m"),
      prompt: "x",
      tools,
      stopWhen: stepCountIs(3),
      prepareStep: ({ stepNumber, steps }) =>
        stepPolicy(
          route,
          stepNumber,
          steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)),
        ) as never,
    });
    let text = "";
    for await (const p of result.fullStream) {
      if (p.type === "text-delta") text += p.text;
      if (p.type === "tool-call") called.push(p.toolName);
    }
    expect(called).toEqual(["a", "b"]);
    expect(text).toBe("done");
    const names = (i: Record<string, unknown>) =>
      (i.tools as { function: { name: string } }[] | undefined)?.map(
        (t) => t.function.name,
      );
    expect(names(seen[0])).toEqual(["a", "b"]);
    expect(names(seen[1])).toEqual(["b"]);
    expect("tools" in seen[2]).toBe(false);
    expect("tool_choice" in seen[2]).toBe(false);
  });
});

describe("normalizeAiBinding", () => {
  it("passes non-stream results and other members through", async () => {
    const out = { response: "hi", choices: [] };
    const ai = {
      run: async () => out,
      other: function () {
        return this === ai;
      },
    } as unknown as Ai & { other(): boolean };
    const wrapped = normalizeAiBinding(ai) as Ai & { other(): boolean };
    expect(await wrapped.run("m" as never, {} as never)).toBe(out);
    expect(wrapped.other()).toBe(true);
  });
});

describe("through the provider and streamText", () => {
  it("raw stream reproduces the bug: text doubled", async () => {
    const { text } = await turn(fakeAi(fixture("text.sse")));
    expect(text).toBe("HelHellolo the therere");
  });
  it("normalised stream: each token once", async () => {
    const { text, errors } = await turn(
      normalizeAiBinding(fakeAi(fixture("text.sse"), 11)),
    );
    expect(errors).toEqual([]);
    expect(text).toBe("Hello there");
  });
  it("numeric tokens: raw stream doubles, normalised gives OEE 77.0% on day 16", async () => {
    const raw = await turn(fakeAi(fixture("numeric.sse")));
    expect(raw.text).not.toBe("OEE 77.0% on day 16");
    const { text, errors } = await turn(
      normalizeAiBinding(fakeAi(fixture("numeric.sse"), 17)),
    );
    expect(errors).toEqual([]);
    expect(text).toBe("OEE 77.0% on day 16");
  });
  it("raw stream reproduces the bug: tool call arguments garbled", async () => {
    const { calls, errors } = await turn(fakeAi(fixture("forced-tool.sse")));
    const ok =
      calls.length === 1 &&
      JSON.stringify(calls[0].input) === '{"only_due":true,"limit":1}';
    expect(ok && errors.length === 0).toBe(false);
  });
  it("normalised stream: exactly one tool call with the arguments", async () => {
    const { calls, errors, text } = await turn(
      normalizeAiBinding(fakeAi(fixture("forced-tool.sse"), 13)),
    );
    expect(errors).toEqual([]);
    expect(text).toBe("");
    expect(calls).toEqual([
      { toolName: "get_tool_status", input: { only_due: true, limit: 1 } },
    ]);
  });
});
