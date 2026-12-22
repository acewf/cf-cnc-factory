// Llama sometimes answers with a tool call written as text instead of words.
// Pure detector, so the chat can show a plain note instead.

export const TOOL_CALL_NOTE =
  "The model answered with a tool call instead of words — the tool result above has the figures.";

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** true when the whole text is one JSON tool call, such as
 *  `{"name": "get_oee", "parameters": {...}}` or `{"type":"function", ...}`
 *  (optionally in a code fence). */
export function isToolCallText(text: string): boolean {
  let t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1].trim();
  if (!t.startsWith("{") || !t.endsWith("}")) return false;
  let v: unknown;
  try {
    v = JSON.parse(t);
  } catch {
    return false;
  }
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
}
