// Workers AI now streams every delta twice per chunk: in the legacy fields
// (`response`, top-level `tool_calls`) and in the OpenAI-style
// `choices[0].delta`. workers-ai-provider reads both, so text and tool-call
// arguments double. This wraps the AI binding and drops the legacy copies from
// every streamed event that carries `choices`, before the provider sees it.

/** Drop the legacy duplicates of one parsed SSE chunk; returns it unchanged
 *  when it has no `choices` array. */
export function normalizeSseEvent(json: unknown): unknown {
  if (!json || typeof json !== "object" || Array.isArray(json)) return json;
  const chunk = json as Record<string, unknown>;
  if (!Array.isArray(chunk.choices)) return json;
  const { response: _r, tool_calls: _t, ...rest } = chunk;
  return rest;
}

/** One SSE event (the lines between blank lines) with its JSON data
 *  normalised; anything else is returned as it came. */
function normalizeEventText(event: string): string {
  const lines = event.split("\n");
  if (lines.length !== 1 || !lines[0].startsWith("data:")) return event;
  const data = lines[0].slice(5).trim();
  if (!data.startsWith("{")) return event;
  try {
    const parsed = JSON.parse(data) as unknown;
    const out = normalizeSseEvent(parsed);
    return out === parsed ? event : `data: ${JSON.stringify(out)}`;
  } catch {
    return event;
  }
}

/** A byte transform that re-frames SSE events (split on a blank line, so an
 *  event may span chunks) and normalises each one. */
export function createSseNormalizer(): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  return new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const e of events)
        controller.enqueue(encoder.encode(normalizeEventText(e) + "\n\n"));
    },
    flush(controller) {
      buffer += decoder.decode();
      if (buffer)
        controller.enqueue(encoder.encode(normalizeEventText(buffer)));
    },
  });
}

/** The binding with `run` streaming a normalised SSE body; every other result
 *  and every other method is untouched. */
export function normalizeAiBinding(ai: Ai): Ai {
  return new Proxy(ai, {
    get(target, prop) {
      if (prop === "run") {
        return async (...args: unknown[]) => {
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
