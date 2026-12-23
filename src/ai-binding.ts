// Workers AI now streams every delta twice per chunk: in the legacy fields
// (`response`, top-level `tool_calls`) and in the OpenAI-style
// `choices[0].delta`. workers-ai-provider reads both, so text and tool-call
// arguments double. This wraps the AI binding and drops the legacy copies from
// every streamed event that carries `choices`, before the provider sees it.

/** Drop the legacy duplicates of one parsed SSE chunk. The OpenAI-style field
 *  is authoritative whenever it carries something, whatever type or value the
 *  legacy one has (a numeric token arrives as `response: 77` beside
 *  `delta.content: "77.0"`): `response` goes when it is empty or
 *  `choices[0].delta.content` is a non-empty string; top-level `tool_calls`
 *  goes when it is empty or `choices[0].delta.tool_calls` is a non-empty array.
 *  A legacy-only chunk (no OpenAI-style text or calls) keeps its field, so
 *  nothing is lost. A chunk without a `choices` array is returned unchanged. */
export function normalizeSseEvent(json: unknown): unknown {
  if (!json || typeof json !== "object" || Array.isArray(json)) return json;
  const chunk = json as Record<string, unknown>;
  if (!Array.isArray(chunk.choices)) return json;
  const first: unknown = chunk.choices[0];
  const delta =
    first && typeof first === "object"
      ? (first as { delta?: unknown }).delta
      : undefined;
  const d =
    delta && typeof delta === "object"
      ? (delta as Record<string, unknown>)
      : {};
  const dropResponse =
    chunk.response === "" ||
    chunk.response === null ||
    (typeof d.content === "string" && d.content !== "" && "response" in chunk);
  const top = chunk.tool_calls;
  const dropToolCalls =
    Array.isArray(top) &&
    (top.length === 0 ||
      (Array.isArray(d.tool_calls) && d.tool_calls.length > 0));
  if (!dropResponse && !dropToolCalls) return json;
  const out = { ...chunk };
  if (dropResponse) delete out.response;
  if (dropToolCalls) delete out.tool_calls;
  return out;
}

/** One SSE line (no line ending) with its JSON `data:` payload normalised;
 *  anything else (`event:`, `id:`, comments, `[DONE]`, non-JSON) as it came. */
function normalizeLine(line: string): string {
  if (!line.startsWith("data:")) return line;
  const data = line.slice(5).trim();
  if (!data.startsWith("{")) return line;
  try {
    const parsed = JSON.parse(data) as unknown;
    const out = normalizeSseEvent(parsed);
    return out === parsed ? line : `data: ${JSON.stringify(out)}`;
  } catch {
    return line;
  }
}

/** A byte transform that handles each complete line as the provider's SSE
 *  decoder does (split on "\n", a trailing "\r" is part of the ending), so
 *  CRLF framing and events of several `data:`/`event:`/`id:` lines stream
 *  line by line and each JSON `data:` line is de-duplicated on its own. */
export function createSseNormalizer(): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const emit = (
    controller: TransformStreamDefaultController<Uint8Array>,
    raw: string,
    ending: string,
  ) => {
    const cr = raw.endsWith("\r");
    const line = cr ? raw.slice(0, -1) : raw;
    controller.enqueue(
      encoder.encode(normalizeLine(line) + (cr ? "\r" : "") + ending),
    );
  };
  return new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      let i: number;
      while ((i = buffer.indexOf("\n")) !== -1) {
        emit(controller, buffer.slice(0, i), "\n");
        buffer = buffer.slice(i + 1);
      }
    },
    flush(controller) {
      buffer += decoder.decode();
      if (buffer) emit(controller, buffer, "");
    },
  });
}

/** An empty tool list (the SDK sends `tools: []` when a step offers none) is
 *  removed with its `tool_choice`, so Workers AI gets no tool definitions. */
function dropEmptyTools(inputs: unknown): void {
  if (!inputs || typeof inputs !== "object") return;
  const i = inputs as Record<string, unknown>;
  if (Array.isArray(i.tools) && i.tools.length === 0) {
    delete i.tools;
    delete i.tool_choice;
  }
}

/** The binding with `run` streaming a normalised SSE body; every other result
 *  and every other method is untouched. */
export function normalizeAiBinding(ai: Ai): Ai {
  return new Proxy(ai, {
    get(target, prop) {
      if (prop === "run") {
        return async (...args: unknown[]) => {
          dropEmptyTools(args[1]);
          const out: unknown = await (
            target.run as (...a: unknown[]) => Promise<unknown>
          ).apply(target, args);
          return out instanceof ReadableStream
            ? (out as ReadableStream<Uint8Array>).pipeThrough(
                createSseNormalizer(),
              )
            : out;
        };
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function"
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}
