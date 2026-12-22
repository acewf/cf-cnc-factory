import { describe, expect, it } from "vitest";
import { FACTORY, FACTORY_NOW } from "../src/data";
import { MAX_PROMPT_CHARS, systemPrompt } from "../src/prompt";

describe("system prompt", () => {
  const base = { factory: FACTORY, overlay: [], now: FACTORY_NOW };
  it("holds the clock, the shift, the alerts and the notes", () => {
    const p = systemPrompt({
      ...base,
      notes: [{ text: "Lathe 2 waits for inserts", device_id: "cnc-02" }],
    });
    expect(p.length).toBeLessThanOrEqual(MAX_PROMPT_CHARS);
    expect(p).toContain("Wed 16 Dec 15:00 America/Chicago");
    expect(p).toContain("Current shift: Late");
    for (const s of [
      "cnc-02/tool_life/3",
      "cnc-04/tool_life/2",
      "cnc-05/oot/5002/1",
      "cnc-04/unclassified_stop",
    ]) {
      expect(p).toContain(s);
    }
    expect(p).toContain("[cnc-02] Lathe 2 waits for inserts");
    expect(
      p.startsWith("Answer questions about figures by calling a tool"),
    ).toBe(true);
  });
  it("stays under the limit with twenty long notes", () => {
    const notes = Array.from({ length: 20 }, (_, i) => ({
      text: `${i} ${"x".repeat(197)}`,
      device_id: null,
    }));
    const p = systemPrompt({ ...base, notes });
    expect(p.length).toBeLessThanOrEqual(MAX_PROMPT_CHARS);
    expect(p).toContain("Rules:");
  });
});

describe("summary rule", () => {
  it("tells the model to quote the summary", async () => {
    const { systemPrompt } = await import("../src/prompt");
    const { FACTORY, FACTORY_NOW } = await import("../src/data");
    const p = systemPrompt({
      factory: FACTORY,
      overlay: [],
      notes: [],
      now: FACTORY_NOW,
    });
    expect(p).toContain("`summary`");
    expect(p).toContain("Never write JSON or a tool call");
    expect(p.length).toBeLessThanOrEqual(2500);
  });
});
