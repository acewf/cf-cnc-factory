// The ten tools' names, descriptions and input schemas. Pure (zod only), so the
// intent routing and its size budget are tested without the agent; src/tools.ts
// adds each tool's `execute`.

import { z } from "zod";
import { REASONS } from "./data/reasons";
import { DEVICE_ID_TUPLE } from "./data/scenario";

// Llama sometimes sends "true"/"false" and numeric strings. Map exactly those
// (never z.coerce.boolean, which turns "false" into true); the JSON Schema the
// model sees keeps the inner boolean/integer type.
const lenientBool = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (v) => (v === "true" ? true : v === "false" ? false : v),
    schema,
  );
const lenientInt = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (v) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v),
    schema,
  );

const deviceId = z.enum(DEVICE_ID_TUPLE).describe("Machine id, e.g. cnc-02");
const leafReasons = REASONS.filter(
  (r) => !REASONS.some((x) => x.parent === r.code),
).map((r) => r.code) as [string, ...string[]];

const period = z
  .enum(["previous_shift", "current_shift", "today", "last_7_days"])
  .default("previous_shift")
  .describe("Time range; default previous_shift");
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .describe("Local date YYYY-MM-DD; overrides period");

export const TOOL_SPECS = {
  get_oee: {
    description:
      "Use when the user asks for OEE, availability, performance or quality, per machine or for the plant, over a shift or period.",
    inputSchema: z.object({
      period,
      date,
      device_id: deviceId.optional(),
    }),
  },
  get_losses: {
    description:
      "Use when the user asks for the six big losses, the downtime Pareto or where planned time went.",
    inputSchema: z.object({ period, date, device_id: deviceId.optional() }),
  },
  list_stops: {
    description:
      "Use when the user asks which stops happened, the longest stops, or which stops have no reason yet.",
    inputSchema: z.object({
      period,
      date,
      device_id: deviceId.optional(),
      only_unclassified: lenientBool(
        z.boolean().default(false).describe("Only stops with no reason"),
      ),
      limit: lenientInt(
        z
          .number()
          .int()
          .min(1)
          .max(10)
          .default(5)
          .describe("Most stops to return"),
      ),
    }),
  },
  explain_stop: {
    description:
      "Use when the user asks why a stop happened or whether it happened before; needs device_id and stop_id from list_stops.",
    inputSchema: z.object({
      device_id: deviceId,
      stop_id: lenientInt(
        z.number().int().describe("start_event_id from list_stops"),
      ),
    }),
  },
  classify_stop: {
    description:
      "Use when the user asks to give a stop a downtime reason (this session only); needs device_id and stop_id from list_stops.",
    inputSchema: z.object({
      device_id: deviceId,
      stop_id: lenientInt(
        z.number().int().describe("start_event_id from list_stops"),
      ),
      reason_code: z.enum(leafReasons).describe("Downtime reason code"),
      note: z.string().max(200).optional().describe("Optional note"),
    }),
  },
  get_tool_status: {
    description:
      "Use when the user asks which tool or machine needs a tool change, how worn a tool is, or whether a tool wears faster than usual.",
    inputSchema: z.object({
      device_id: deviceId.optional(),
      only_due: lenientBool(
        z.boolean().default(false).describe("Only tools due for a change"),
      ),
      limit: lenientInt(
        z
          .number()
          .int()
          .min(1)
          .max(10)
          .default(5)
          .describe("Most tools to return"),
      ),
    }),
  },
  get_measurements: {
    description:
      "Use when the user asks about probe readings or out-of-tolerance measurements and the correction applied.",
    inputSchema: z.object({
      period: z
        .enum(["today", "previous_shift", "last_7_days"])
        .default("today")
        .describe("Time range; default today"),
      only_out_of_tolerance: lenientBool(
        z.boolean().default(true).describe("Only readings out of tolerance"),
      ),
      device_id: deviceId.optional(),
    }),
  },
  start_shift_report: {
    description:
      "Use when the user asks to run or create the shift report; it runs in the background and progress shows in the panel.",
    inputSchema: z.object({
      shift: z
        .enum(["previous_shift", "current_shift"])
        .default("previous_shift")
        .describe("Which shift to report"),
    }),
  },
  remember_note: {
    description:
      "Use when the user asks to remember or note a fact for later in this session.",
    inputSchema: z.object({
      text: z.string().min(3).max(200).describe("The note to keep"),
      device_id: deviceId.optional(),
    }),
  },
  schedule_follow_up: {
    description:
      "Use when the user asks to be reminded or followed up on something in 1 to 60 minutes.",
    inputSchema: z.object({
      minutes: lenientInt(
        z.number().int().min(1).max(60).describe("Minutes from now"),
      ),
      message: z.string().min(3).max(200).describe("What to remind about"),
    }),
  },
} as const;

export type ToolName = keyof typeof TOOL_SPECS;
export const TOOL_NAMES = Object.keys(TOOL_SPECS) as ToolName[];
