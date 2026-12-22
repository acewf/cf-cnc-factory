// Llama sometimes answers with a tool call written as text instead of words.
// Pure detector, so the chat can show a plain note instead.

export const TOOL_CALL_NOTE =
  "The model answered with a tool call instead of words — the tool result above has the figures.";

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

const isCall = (v: unknown): boolean => {
  if (!isObject(v)) return false;
  if (
    typeof v.name === "string" &&
    (isObject(v.parameters) || isObject(v.arguments))
  )
    return true;
  if (v.type === "function") {
    if (typeof v.name === "string") return true;
    if (isObject(v.function) && typeof v.function.name === "string")
      return true;
  }
  return false;
};

const parse = (t: string): unknown => {
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
};

/** true when the whole text is JSON tool calls and nothing else: one call
 *  such as `{"name": "get_oee", "parameters": {...}}` or `{"type":"function",
 *  ...}`, or several separated by `;` or newlines, optionally in a code fence
 *  or after Llama's `<|python_tag|>` prefix. Prose never matches. */
export function isToolCallText(text: string): boolean {
  let t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1].trim();
  t = t.replace(/^<\|python_tag\|>\s*/, "");
  if (!t.startsWith("{") || !t.endsWith("}")) return false;
  const whole = parse(t);
  if (whole !== undefined) return isCall(whole);
  const pieces = t.split(/\s*;\s*|\n+/).filter(Boolean);
  return pieces.length > 1 && pieces.every((p) => isCall(parse(p.trim())));
}
