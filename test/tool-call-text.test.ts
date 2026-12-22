import { describe, expect, it } from "vitest";
import { isToolCallText } from "../src/client/toolCallText";

describe("isToolCallText", () => {
  it.each([
    '{"name": "get_tool_status", "parameters": {"device_id": "cnc-03"}}',
    '  {"name":"remember_note","arguments":{"text":"x"}}\n',
    '{"type":"function","name":"get_oee","parameters":{}}',
    '{"type":"function","function":{"name":"get_oee","arguments":"{}"}}',
    '```json\n{"name": "get_oee", "parameters": {}}\n```',
  ])("is a tool call: %s", (t) => expect(isToolCallText(t)).toBe(true));
  it.each([
    "The plant OEE was 77.0%.",
    'Call {"name": "x", "parameters": {}} to do it',
    '{"name": "Mill 1"}',
    '{"oee": 0.77}',
    "{not json}",
    "[]",
    "",
  ])("is words: %s", (t) => expect(isToolCallText(t)).toBe(false));
});
