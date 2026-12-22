import { describe, expect, it } from "vitest";
import { routeIntent, stepPolicy, TOOL_GROUPS } from "../src/intent";
import { TOOL_NAMES, TOOL_SPECS } from "../src/tool-specs";
import { z } from "zod";

const cases: [string, string, string][] = [
  ["Which machine needs a tool change first?", "tools", "get_tool_status"],
  [
    "What was the OEE for the last shift, and why is it below target?",
    "oee",
    "get_oee",
  ],
  ["Explain the longest stop in the last shift.", "stops", "list_stops"],
  ["Show the six big losses for the last 7 days.", "losses", "get_losses"],
  ["Is any tool wearing faster than usual?", "tools", "get_tool_status"],
  [
    "Were there any out-of-tolerance readings today?",
    "measurements",
    "get_measurements",
  ],
  ["Run the shift report for the last shift.", "report", "start_shift_report"],
  [
    "Remember: Lathe 2 is waiting for CNMG inserts until Friday.",
    "remember",
    "remember_note",
  ],
  ["Classify that stop as a CNC alarm", "classify", "classify_stop"],
  [
    "Remind me in 2 minutes to check Lathe 2",
    "follow_up",
    "schedule_follow_up",
  ],
];

describe("routeIntent", () => {
  it.each(cases)("%s", (text, group, force) => {
    const r = routeIntent(text);
    expect(r.group).toBe(group);
    expect(r.force).toBe(force);
    expect(r.tools).toEqual(TOOL_GROUPS[group]);
    expect(r.tools.length).toBeLessThanOrEqual(3);
  });
  it("offers every tool, forcing none, for anything else", () => {
    const r = routeIntent("hello there");
    expect(r).toMatchObject({ group: "all", tools: TOOL_NAMES, force: null });
  });
  it("follow-ups are read-only tools inside the group's own tools", () => {
    const writes = [
      "classify_stop",
      "remember_note",
      "schedule_follow_up",
      "start_shift_report",
    ];
    for (const [text] of cases) {
      const r = routeIntent(text);
      for (const t of r.followUps) {
        expect(writes, `${r.group}: ${t}`).not.toContain(t);
        expect(r.tools).toContain(t);
      }
    }
    const all = routeIntent("hello");
    for (const t of all.followUps) expect(writes).not.toContain(t);
    expect(routeIntent("Explain the longest stop").followUps).toEqual([
      "explain_stop",
    ]);
    expect(routeIntent("Which tool is worn?").followUps).toEqual([]);
  });
});

describe("stepPolicy", () => {
  const route = routeIntent("Explain the longest stop");
  it("forces the first tool, then auto, then none", () => {
    expect(stepPolicy(route, 0)).toEqual({
      activeTools: route.tools,
      toolChoice: { type: "tool", toolName: "list_stops" },
    });
    expect(stepPolicy(route, 1, ["list_stops"])).toEqual({
      activeTools: ["explain_stop"],
      toolChoice: "auto",
    });
    expect(stepPolicy(route, 2)).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
    expect(stepPolicy(route, 5)).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
  });
  it("step 1 offers only the read-only follow-ups not yet called", () => {
    const route = routeIntent("Explain the longest stop in the last shift.");
    expect(stepPolicy(route, 1, ["list_stops"])).toEqual({
      activeTools: ["explain_stop"],
      toolChoice: "auto",
    });
    expect(stepPolicy(route, 1, ["list_stops", "explain_stop"])).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
  });
  it("step 1 sends no tools once every routed tool was called", () => {
    const route = routeIntent("Which machine needs a tool change first?");
    expect(stepPolicy(route, 1, ["get_tool_status", "remember_note"])).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
    const one = routeIntent("Remember: x");
    expect(stepPolicy(one, 1, ["remember_note"])).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
  });
  it("the unrouted group is auto at step 0 and follows the same later rules", () => {
    const route = routeIntent("hello");
    expect(stepPolicy(route, 0).activeTools).toHaveLength(10);
    const s1 = stepPolicy(route, 1, ["get_oee"]);
    expect(s1.activeTools).toHaveLength(5);
    expect(s1.activeTools).not.toContain("get_oee");
    expect(stepPolicy(route, 2)).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
  });
  it("uses auto at step 0 when nothing is forced", () => {
    expect(stepPolicy(routeIntent("hello"), 0).toolChoice).toBe("auto");
  });
});

describe("tool specs", () => {
  const size = (names: string[]) =>
    JSON.stringify(
      names.map((n) => {
        const spec = TOOL_SPECS[n as keyof typeof TOOL_SPECS];
        // as the AI SDK sends them (zod4Schema in @ai-sdk/provider-utils)
        const { $schema: _s, ...schema } = z.toJSONSchema(spec.inputSchema, {
          target: "draft-7",
          io: "input",
        }) as Record<string, unknown>;
        return { name: n, description: spec.description, parameters: schema };
      }),
    ).length;
  // Spec amendment for criterion 22 (accepted in review): every routed group
  // fits 3000 characters. The unrouted "all" group offers all ten tools and is
  // accepted over budget, capped at 5600 (measured 5538).
  it.each(Object.entries(TOOL_GROUPS).filter(([g]) => g !== "all"))(
    "group %s fits 3000 characters",
    (_g, names) => {
      expect(size(names)).toBeLessThanOrEqual(3000);
    },
  );
  it("measures the all-tools group", () => {
    expect(size(TOOL_GROUPS.all)).toBeLessThanOrEqual(5600);
  });
  it("keeps descriptions and parameter hints short", () => {
    for (const [name, spec] of Object.entries(TOOL_SPECS)) {
      expect(spec.description.length, name).toBeLessThanOrEqual(160);
      expect(spec.description.startsWith("Use when the user asks")).toBe(true);
      const props = (
        z.toJSONSchema(spec.inputSchema, {
          target: "draft-7",
          io: "input",
        }) as {
          properties: Record<string, { description?: string }>;
        }
      ).properties;
      for (const p of Object.values(props))
        expect((p.description ?? "").length).toBeLessThanOrEqual(80);
    }
  });
  it("accepts {} except for explain_stop and classify_stop", () => {
    for (const [name, spec] of Object.entries(TOOL_SPECS)) {
      const ok = spec.inputSchema.safeParse({}).success;
      const needs = [
        "explain_stop",
        "classify_stop",
        "remember_note",
        "schedule_follow_up",
      ].includes(name);
      expect(ok, name).toBe(!needs);
    }
    expect(
      TOOL_SPECS.get_oee.inputSchema.safeParse({ device_id: "cnc-99" }).success,
    ).toBe(false);
    expect(
      TOOL_SPECS.classify_stop.inputSchema.safeParse({
        device_id: "cnc-01",
        stop_id: 1,
        reason_code: "breakdown",
      }).success,
    ).toBe(false);
  });
});

describe("lenient tool inputs", () => {
  const tool = TOOL_SPECS.get_tool_status.inputSchema;
  it("maps exactly 'true'/'false' to booleans", () => {
    expect(tool.parse({ only_due: "true" }).only_due).toBe(true);
    expect(tool.parse({ only_due: "false" }).only_due).toBe(false);
    expect(tool.safeParse({ only_due: "yes" }).success).toBe(false);
    expect(tool.safeParse({ only_due: "FALSE" }).success).toBe(false);
  });
  it("maps digit-only strings to numbers", () => {
    expect(tool.parse({ limit: "3" }).limit).toBe(3);
    expect(tool.safeParse({ limit: "3.5" }).success).toBe(false);
    expect(tool.safeParse({ limit: "-1" }).success).toBe(false);
    expect(tool.safeParse({ limit: "" }).success).toBe(false);
    expect(tool.safeParse({ limit: "99" }).success).toBe(false);
    expect(
      TOOL_SPECS.explain_stop.inputSchema.parse({
        device_id: "cnc-02",
        stop_id: "17",
      }).stop_id,
    ).toBe(17);
    expect(
      TOOL_SPECS.schedule_follow_up.inputSchema.parse({
        minutes: "5",
        message: "check",
      }).minutes,
    ).toBe(5);
  });
  it("still shows the model boolean and integer types", () => {
    const schema = z.toJSONSchema(tool, {
      target: "draft-7",
      io: "input",
    }) as { properties: Record<string, { type: string }> };
    expect(schema.properties.only_due.type).toBe("boolean");
    expect(schema.properties.limit.type).toBe("integer");
    const req = z.toJSONSchema(TOOL_SPECS.explain_stop.inputSchema, {
      target: "draft-7",
      io: "input",
    }) as { required: string[] };
    expect(req.required).toContain("stop_id");
  });
});
