// Intent routing: raise Llama 3.3's tool-call reliability without changing the
// model. The first matching rule wins; the model sees at most three tools and
// its first tool is forced. Pure.

import { TOOL_NAMES, type ToolName } from "./tool-specs";

/** Set to false if Workers AI rejects `tool_choice` for the model (an HTTP 400
 *  naming tool_choice): step 0 then uses "auto" and the restricted tool list
 *  stays. */
export const FORCE_FIRST_TOOL = true;

export interface Route {
  group: string;
  tools: ToolName[];
  /** read-only tools the model may add at step 1; writes are step 0 only */
  followUps: ToolName[];
  force: ToolName | null;
}

interface Rule {
  group: string;
  pattern: RegExp;
  tools: ToolName[];
  followUps: ToolName[];
  force: ToolName;
}

export const RULES: readonly Rule[] = [
  {
    group: "remember",
    pattern: /^\s*remember\b|\bnote that\b|don'?t forget/i,
    tools: ["remember_note"],
    followUps: [],
    force: "remember_note",
  },
  {
    group: "follow_up",
    pattern: /\bremind|follow[- ]?up|\bin \d+ ?min/i,
    tools: ["schedule_follow_up"],
    followUps: [],
    force: "schedule_follow_up",
  },
  {
    group: "report",
    pattern: /\breport\b/i,
    tools: ["start_shift_report"],
    followUps: [],
    force: "start_shift_report",
  },
  {
    group: "classify",
    pattern: /\bclassif/i,
    tools: ["list_stops", "classify_stop"],
    followUps: [],
    force: "classify_stop",
  },
  {
    group: "measurements",
    pattern: /toleran|\boot\b|measure|reading|probe/i,
    tools: ["get_measurements"],
    followUps: [],
    force: "get_measurements",
  },
  {
    group: "losses",
    pattern: /\bloss|pareto|six big/i,
    tools: ["get_losses", "list_stops"],
    followUps: ["list_stops"],
    force: "get_losses",
  },
  {
    group: "tools",
    pattern: /\btool|insert|\bwear|worn|tool change/i,
    tools: ["get_tool_status", "remember_note"],
    followUps: [],
    force: "get_tool_status",
  },
  {
    group: "stops",
    pattern: /\bstop|downtime|alarm|explain|\bdown\b/i,
    tools: ["list_stops", "explain_stop", "classify_stop"],
    followUps: ["explain_stop"],
    force: "list_stops",
  },
  {
    group: "oee",
    pattern: /\boee|availability|performance|target|\bshift\b/i,
    tools: ["get_oee", "list_stops", "get_losses"],
    followUps: ["list_stops", "get_losses"],
    force: "get_oee",
  },
];

export const ALL_GROUP = "all";

/** The tools that change nothing; the unrouted group may follow up with them. */
const READ_ONLY: readonly ToolName[] = [
  "get_oee",
  "get_losses",
  "list_stops",
  "explain_stop",
  "get_tool_status",
  "get_measurements",
];

/** Group name -> the tools offered for it. */
export const TOOL_GROUPS: Record<string, ToolName[]> = {
  ...Object.fromEntries(RULES.map((r) => [r.group, r.tools])),
  [ALL_GROUP]: [...TOOL_NAMES],
};

export function routeIntent(text: string): Route {
  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      return {
        group: rule.group,
        tools: [...rule.tools],
        followUps: [...rule.followUps],
        force: rule.force,
      };
    }
  }
  return {
    group: ALL_GROUP,
    tools: [...TOOL_NAMES],
    followUps: [...READ_ONLY],
    force: null,
  };
}

export type ToolChoice = "auto" | "none" | { type: "tool"; toolName: ToolName };

export interface StepPolicy {
  activeTools?: ToolName[];
  toolChoice: ToolChoice;
}

/** Step 0 forces the first tool (or "auto" for the unrouted group). Step 1
 *  offers only the routed tools not yet called, so the model cannot repeat one
 *  (list_stops then explain_stop still works); with none left it sends no tool
 *  at all. Step 2, the last, sends no tools: the model has to answer in words. */
export function stepPolicy(
  route: Route,
  stepNumber: number,
  called: readonly string[] = [],
): StepPolicy {
  if (stepNumber >= 2) return { activeTools: [], toolChoice: "none" };
  if (stepNumber === 0) {
    if (FORCE_FIRST_TOOL && route.force) {
      return {
        activeTools: route.tools,
        toolChoice: { type: "tool", toolName: route.force },
      };
    }
    return { activeTools: route.tools, toolChoice: "auto" };
  }
  const left = route.followUps.filter((t) => !called.includes(t));
  if (left.length === 0) return { activeTools: [], toolChoice: "none" };
  return { activeTools: left, toolChoice: "auto" };
}
