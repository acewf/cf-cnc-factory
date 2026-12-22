import { describe, expect, it } from "vitest";
import { EXAMPLE_PROMPTS } from "../src/client/examplePrompts";
import { routeIntent } from "../src/intent";

describe("example prompts", () => {
  it("are the eight texts of the spec, word for word", () => {
    expect(EXAMPLE_PROMPTS).toEqual([
      "Which machine needs a tool change first?",
      "What was the OEE for the last shift, and why is it below target?",
      "Explain the longest stop in the last shift.",
      "Show the six big losses for the last 7 days.",
      "Is any tool wearing faster than usual?",
      "Were there any out-of-tolerance readings today?",
      "Run the shift report for the last shift.",
      "Remember: Lathe 2 is waiting for CNMG inserts until Friday.",
    ]);
  });
  it("each routes to a forced first tool", () => {
    for (const text of EXAMPLE_PROMPTS)
      expect(routeIntent(text).force).not.toBeNull();
  });
});
