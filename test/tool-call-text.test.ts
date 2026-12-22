import { describe, expect, it } from "vitest";
import { isToolCallText } from "../src/client/toolCallText";

describe("isToolCallText", () => {
  it.each([
    '{"name": "get_tool_status", "parameters": {"device_id": "cnc-03"}}',
    '  {"name":"remember_note","arguments":{"text":"x"}}\n',
    '{"type":"function","name":"get_oee","parameters":{}}',
    '{"type":"function","function":{"name":"get_oee","arguments":"{}"}}',
    '<|python_tag|>{"name": "get_oee", "parameters": {}}',
    '{"name": "get_oee", "parameters": {}}; {"name": "list_stops", "parameters": {}}',
    '<|python_tag|>{"name": "get_oee", "parameters": {}}\n{"name": "list_stops", "parameters": {"limit": 3}}',
    '```json\n{"name": "get_oee", "parameters": {}}\n```',
  ])("is a tool call: %s", (t) => expect(isToolCallText(t)).toBe(true));
  it.each([
    "The plant OEE was 77.0%.",
    'Call {"name": "x", "parameters": {}} to do it',
    '{"name": "Mill 1"}',
    '{"oee": 0.77}',
    "{not json}",
    '{"name": "get_oee", "parameters": {}}; and then I will explain',
    '{"name": "get_oee", "parameters": {}}; {"oee": 0.77}',
    "<|python_tag|>The OEE was 77%.",
    "[]",
    "",
  ])("is words: %s", (t) => expect(isToolCallText(t)).toBe(false));
});
