import { describe, expect, it } from "vitest";
import { stepStatuses, type ActiveReport } from "../src/state";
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

describe("report progress steps", () => {
  const active = (step: ActiveReport["step"], status: ActiveReport["status"]) =>
    ({ instanceId: "i", step, status, percent: 0, message: "" }) as const;
  const statuses = (a: ActiveReport | null) =>
    stepStatuses(a).map((s) => s.status);

  it("lists the six steps, all pending without a report", () => {
    expect(stepStatuses(null).map((s) => s.id)).toEqual([
      "collect-oee",
      "wear-trends",
      "downtime",
      "narrative",
      "save-report",
      "schedule-follow-up",
    ]);
    expect(new Set(statuses(null))).toEqual(new Set(["pending"]));
  });

  it("shows the step after the last finished one as running", () => {
    expect(statuses(active("queued", "running"))[0]).toBe("running");
    expect(statuses(active("wear-trends", "running"))).toEqual([
      "complete",
      "complete",
      "running",
      "pending",
      "pending",
      "pending",
    ]);
  });

  it("shows the failed step on error", () => {
    expect(statuses(active("downtime", "error"))[3]).toBe("error");
  });
});
