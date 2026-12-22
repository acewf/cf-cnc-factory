// The shift report as a durable Workflow. A Workflow step on the free plan gets
// 10 ms of CPU, so no step computes: each one asks the agent over RPC (the
// agent holds the session's overlay and notes) and keeps only the result. This
// file imports nothing from src/domain but types (test/workflow.test.ts).

import { AgentWorkflow } from "agents/workflows";
import type { AgentWorkflowEvent, AgentWorkflowStep } from "agents/workflows";
import type { FactoryAgent } from "./agent";
import type { ReportParts } from "./domain/types";
import { isQuotaError } from "./guards";
import { MODEL } from "./model";
import { REPORT_STEPS, type ReportStepId } from "./state";

export type ReportShiftParam = "previous_shift" | "current_shift";

export interface ShiftReportParams {
  shift: ReportShiftParam;
}

export interface ReportProgressMessage {
  step: ReportStepId;
  status: "complete";
  /** 0 to 1. */
  percent: number;
  message: string;
}

/** What the narrative step hands to `saveReport`: text, or why there is none. */
export interface NarrativeResult {
  text: string | null;
  reason?: "budget" | "quota" | "failed";
}

const COMPUTE = {
  retries: { limit: 2, delay: "1 second", backoff: "exponential" },
  timeout: "30 seconds",
} as const;

const NARRATIVE = {
  retries: { limit: 2, delay: "3 seconds", backoff: "exponential" },
  timeout: "45 seconds",
} as const;

const NARRATIVE_SYSTEM =
  "Write 3–5 sentences for a shift supervisor. Use only the figures in the JSON; add no other numbers.";

/** The text of a Workers AI response, whatever shape the binding typed it as.
 *  A result may carry the text twice (`response` and OpenAI-style
 *  `choices[0].message.content`); exactly one is read, never both. */
export function responseText(out: unknown): string {
  if (typeof out === "string") return out.trim();
  if (out && typeof out === "object") {
    const o = out as {
      response?: unknown;
      choices?: { message?: { content?: unknown } }[];
    };
    if (typeof o.response === "string" && o.response.trim())
      return o.response.trim();
    const c = Array.isArray(o.choices) ? o.choices[0]?.message?.content : null;
    if (typeof c === "string") return c.trim();
  }
  return "";
}

/** An RPC result is typed with a Disposable that a step's result type rejects;
 *  the value is plain data. */
type Plain<T> = Omit<T, typeof Symbol.dispose>;
async function plain<T>(call: Promise<T>): Promise<Plain<T>> {
  return (await call) as Plain<T>;
}

export class ShiftReportWorkflow extends AgentWorkflow<
  FactoryAgent,
  ShiftReportParams,
  ReportProgressMessage
> {
  private async done(index: number, message: string) {
    await this.reportProgress({
      step: REPORT_STEPS[index].id,
      status: "complete",
      percent: (index + 1) / REPORT_STEPS.length,
      message,
    });
  }

  /** Ask the model for the text. The allowance was spent once, in the
   *  `budget` step, so this step's retries cost nothing more. Returns no text,
   *  instead of throwing, when the allowance was gone (no retry would help).
   *  An empty answer throws, so the step retries. */
  private async narrate(
    parts: ReportParts,
    budgetOk: boolean,
  ): Promise<NarrativeResult> {
    if (!budgetOk) return { text: null, reason: "budget" };
    const facts = await this.agent.reportFacts(parts);
    try {
      const out = await this.env.AI.run(MODEL, {
        messages: [
          { role: "system", content: NARRATIVE_SYSTEM },
          { role: "user", content: JSON.stringify(facts) },
        ],
        max_tokens: 300,
        temperature: 0.2,
      });
      const text = responseText(out);
      if (!text) throw new Error("empty narrative");
      return { text };
    } catch (e) {
      if (isQuotaError(e)) return { text: null, reason: "quota" };
      throw e;
    }
  }

  async run(
    event: AgentWorkflowEvent<ShiftReportParams>,
    step: AgentWorkflowStep,
  ) {
    const { shift } = event.payload;

    const oee = await step.do("collect-oee", COMPUTE, () =>
      plain(this.agent.reportOee(shift)),
    );
    await this.done(0, "Collected the shift's OEE");

    const wear = await step.do("wear-trends", COMPUTE, () =>
      plain(this.agent.reportWear()),
    );
    await this.done(1, "Checked tool wear");

    const downtime = await step.do("downtime", COMPUTE, () =>
      plain(this.agent.reportDowntime(shift)),
    );
    await this.done(2, "Listed the downtime");

    const parts: ReportParts = { oee, wear, downtime };

    // The step may throw after its retries; the report then uses the template.
    let narrative: NarrativeResult;
    try {
      // One unit of the daily allowance per report, in a step of its own so
      // the narrative step's retries do not spend more.
      const { ok } = await step.do("budget", COMPUTE, async () => {
        const { client, coarse } = await this.agent.sessionClients();
        const { ok } = await this.env.DemoBudget.getByName("global").take(
          client,
          coarse,
        );
        return { ok };
      });
      narrative = await step.do("narrative", NARRATIVE, () =>
        this.narrate(parts, ok),
      );
    } catch (e) {
      console.error("narrative step failed", e);
      narrative = { text: null, reason: "failed" };
    }
    await this.done(3, "Wrote the summary");

    const reportId = await step.do("save-report", COMPUTE, () =>
      this.agent.saveReport(parts, narrative, this.workflowId),
    );
    await this.done(4, "Saved the report");

    await step.do("schedule-follow-up", COMPUTE, () =>
      plain(this.agent.scheduleReportFollowUp(reportId)),
    );
    await this.done(5, "Scheduled the follow-up");

    await step.reportComplete({ reportId });
    return { reportId };
  }
}
