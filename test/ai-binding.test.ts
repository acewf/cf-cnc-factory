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
  it("drops response and top-level tool_calls when choices is present", () => {
    expect(
      normalizeSseEvent({
        choices: [{ delta: { content: "a" } }],
        response: "a",
        tool_calls: [{ name: "x" }],
        usage: { n: 1 },
      }),
    ).toEqual({ choices: [{ delta: { content: "a" } }], usage: { n: 1 } });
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
