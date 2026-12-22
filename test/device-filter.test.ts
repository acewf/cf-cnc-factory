import { describe, expect, it } from "vitest";
import { FACTORY } from "../src/data";
import {
  deviceContext,
  guardDevice,
  mentionsDevice,
} from "../src/device-filter";
import { EXAMPLE_PROMPTS } from "../src/client/examplePrompts";
import { previousUserText } from "../src/guards";

const dev = (id: string) => FACTORY.devices.find((d) => d.id === id)!;

describe("mentionsDevice", () => {
  it.each([
    ["How is cnc-02 doing?", "cnc-02"],
    ["how is CNC 02 doing", "cnc-02"],
    ["cnc02 status", "cnc-02"],
    ["Cnc-2?", "cnc-02"],
    ["Is Lathe 2 worn?", "cnc-02"],
    ["lathe2 please", "cnc-02"],
    ["Mill 1 stops", "cnc-03"],
    ["mill-turn 1 readings", "cnc-05"],
    ["LATHE 02 status", "cnc-02"],
    ["lathe #2 status", "cnc-02"],
    ["Mill-turn #1?", "cnc-05"],
    ["cnc #2 and cnc #02", "cnc-02"],
  ])("%s names %s", (text, id) => {
    expect(mentionsDevice(text, dev(id))).toBe(true);
  });
  it.each([
    ["Which machine needs a tool change first?", "cnc-02"],
    ["Is any tool wearing faster than usual?", "cnc-03"],
    ["Lathe 20 and cnc-021", "cnc-02"],
    ["Lathe 1 only", "cnc-02"],
    ["Mill-turn 1", "cnc-03"],
    ["", "cnc-01"],
  ])("%s does not name %s", (text, id) => {
    expect(mentionsDevice(text, dev(id))).toBe(false);
  });
});

describe("guardDevice", () => {
  it("applies a named machine and ignores an unnamed one", () => {
    expect(guardDevice("cnc-02", "Lathe 2 tools?", FACTORY.devices)).toEqual({
      device_id: "cnc-02",
    });
    expect(guardDevice("cnc-02", "Any tool due?", FACTORY.devices)).toEqual({
      device_id: undefined,
      ignored: "cnc-02",
    });
  });
  it("passes through when nothing was requested or there is no chat text", () => {
    expect(guardDevice(undefined, "x", FACTORY.devices)).toEqual({
      device_id: undefined,
    });
    expect(guardDevice("cnc-02", undefined, FACTORY.devices)).toEqual({
      device_id: "cnc-02",
    });
  });
});

describe("the previous user message keeps the machine", () => {
  it("applies cnc-02 for 'And its OEE?' after a Lathe 2 question", () => {
    const ctx = `${previousUserText([
      {
        role: "user",
        parts: [{ type: "text", text: "Which tool is due on Lathe 2?" }],
      },
      { role: "assistant", parts: [{ type: "text", text: "T03." }] },
      { role: "user", parts: [{ type: "text", text: "And its OEE?" }] },
    ])}\nAnd its OEE?`;
    expect(guardDevice("cnc-02", ctx, FACTORY.devices).device_id).toBe(
      "cnc-02",
    );
    expect(previousUserText([])).toBe("");
  });
});

describe("deviceContext", () => {
  const ds = FACTORY.devices;
  const prev = "Remember: Lathe 2 is waiting for CNMG inserts until Friday.";
  const inherits = (cur: string, p = prev) =>
    guardDevice("cnc-02", deviceContext(p, cur, ds), ds).device_id === "cnc-02";
  it("a follow-up inherits the previous machine", () => {
    for (const cur of [
      "And its OEE?",
      "what about the losses?",
      "Explain it",
      "Show stops there",
      "Is that machine on target?",
      "How about the same machine yesterday",
      "Also show the readings",
    ])
      expect(inherits(cur), cur).toBe(true);
  });
  it("none of the eight example prompts inherits a machine from before", () => {
    // prompt 8 names Lathe 2 itself, so it is the only one that has it
    for (const cur of EXAMPLE_PROMPTS)
      expect(inherits(cur), cur).toBe(cur === prev);
  });
  it("other fresh fleet questions do not inherit", () => {
    for (const cur of [
      "Is there any tool wearing faster than usual?",
      "What's the plant OEE? Is it on target?",
    ])
      expect(inherits(cur), cur).toBe(false);
  });
  it("a message that names a machine uses only itself", () => {
    expect(deviceContext("Lathe 2?", "And Mill 1?", ds)).toBe("And Mill 1?");
  });
});
