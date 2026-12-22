// ShiftReportWorkflow with the Agents SDK's base class replaced by a minimal
// fake: what is checked is the workflow's own wiring (step order, what each
// step asks the agent, the narrative step's budget, quota and retry rules).
// The real Workflow runtime is covered by test/workers/shift-report.test.ts.

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("agents/workflows", () => ({
  AgentWorkflow: class {
    env: unknown;
    agent: unknown;
    workflowId = "wf-1";
    reportProgress = vi.fn(async () => {});
    constructor(_ctx: unknown, env: unknown) {
      this.env = env;
    }
  },
}));

import { REPORT_STEPS } from "../src/state";
import { responseText, ShiftReportWorkflow } from "../src/workflow";

const PARTS = {
  oee: { shift_key: "Early|2026-12-16" },
  wear: { due: [] },
  downtime: { planned_s: 1 },
};

interface Opts {
  budgetOk?: boolean;
  ai?: () => unknown;
  noAi?: boolean;
}

function make(opts: Opts = {}) {
  const agent = {
    reportOee: vi.fn(async () => PARTS.oee),
    reportWear: vi.fn(async () => PARTS.wear),
    reportDowntime: vi.fn(async () => PARTS.downtime),
    reportFacts: vi.fn(async () => ({ facts: true })),
    sessionClients: vi.fn(async () => ({
      client: "aabbccddeeff",
      coarse: "112233445566",
    })),
    saveReport: vi.fn(async () => "report-1"),
    scheduleReportFollowUp: vi.fn(async () => ({ scheduled: true })),
  };
  const take = vi.fn(async () => ({ ok: opts.budgetOk ?? true }));
  const run = vi.fn(async () =>
    opts.ai ? opts.ai() : { response: "OEE was 77.0 percent." },
  );
  const env = {
    DemoBudget: { getByName: () => ({ take }) },
    AI: opts.noAi ? undefined : { run },
  };
  const wf = new (
    ShiftReportWorkflow as unknown as new (
      c: unknown,
      e: unknown,
    ) => ShiftReportWorkflow
  )({}, env);
  (wf as unknown as { agent: unknown }).agent = agent;
  const names: string[] = [];
  const attempts: Record<string, number> = {};
  const step = {
    do: vi.fn(async (name: string, a: unknown, b?: () => Promise<unknown>) => {
      const fn = (b ?? a) as () => Promise<unknown>;
      const opt = (b ? a : {}) as { retries?: { limit: number } };
      names.push(name);
      let last: unknown;
      for (let i = 0; i <= (opt.retries?.limit ?? 5); i++) {
        attempts[name] = i + 1;
        try {
          return await fn();
        } catch (e) {
          last = e;
        }
      }
      throw last;
    }),
    reportComplete: vi.fn(async () => {}),
  };
  const go = () =>
    wf.run({ payload: { shift: "previous_shift" } } as never, step as never);
  return { wf, agent, take, run, step, names, attempts, go };
}

const progress = (wf: unknown) =>
  (wf as { reportProgress: ReturnType<typeof vi.fn> }).reportProgress;

describe("workflow shape (criterion 14)", () => {
  it("imports nothing from src/domain except types", () => {
    const src = readFileSync("src/workflow.ts", "utf8");
    const imports = [...src.matchAll(/^import[^;]*?from\s+"([^"]+)";/gms)];
    const domain = imports.filter((m) => m[1].includes("domain"));
    expect(domain.length).toBeGreaterThan(0);
    for (const m of domain) expect(m[0]).toMatch(/^import type\b/);
    expect(src).not.toMatch(/\bexport \* from "\.\/domain/);
  });

  it("runs the six steps in order, each asking the agent, and reports each", async () => {
    const t = make();
    const out = await t.go();
    // The internal `budget` step sits before `narrative` and has no progress.
    expect(t.names).toEqual([
      "collect-oee",
      "wear-trends",
      "downtime",
      "budget",
      "narrative",
      "save-report",
      "schedule-follow-up",
    ]);
    expect(t.names.filter((n) => n !== "budget")).toEqual(
      REPORT_STEPS.map((s) => s.id),
    );
    expect(t.agent.reportOee).toHaveBeenCalledWith("previous_shift");
    expect(t.agent.reportWear).toHaveBeenCalledWith();
    expect(t.agent.reportDowntime).toHaveBeenCalledWith("previous_shift");
    expect(t.agent.reportFacts).toHaveBeenCalledWith(PARTS);
    expect(t.agent.saveReport).toHaveBeenCalledWith(
      PARTS,
      { text: "OEE was 77.0 percent." },
      "wf-1",
    );
    expect(t.agent.scheduleReportFollowUp).toHaveBeenCalledWith("report-1");
    expect(progress(t.wf).mock.calls.map((c: unknown[][]) => c[0])).toEqual(
      REPORT_STEPS.map((s, i) => ({
        step: s.id,
        status: "complete",
        percent: (i + 1) / 6,
        message: expect.any(String),
      })),
    );
    expect(t.step.reportComplete).toHaveBeenCalledWith({
      reportId: "report-1",
    });
    expect(out).toEqual({ reportId: "report-1" });
  });

  it("gives the narrative step its retries and timeout", async () => {
    const t = make();
    await t.go();
    const call = t.step.do.mock.calls.find((c) => c[0] === "narrative")!;
    expect(call[1]).toEqual({
      retries: { limit: 2, delay: "3 seconds", backoff: "exponential" },
      timeout: "45 seconds",
    });
  });
});

describe("narrative step (criterion 15)", () => {
  it("asks Llama 3.3 for a short grounded text from the facts", async () => {
    const t = make();
    await t.go();
    expect(t.take).toHaveBeenCalledTimes(1);
    expect(t.run).toHaveBeenCalledWith(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      {
        messages: [
          { role: "system", content: expect.stringContaining("3–5 sentences") },
          { role: "user", content: JSON.stringify({ facts: true }) },
        ],
        max_tokens: 300,
        temperature: 0.2,
      },
    );
  });

  it("a refused budget returns no text, without an AI call or a retry", async () => {
    const t = make({ budgetOk: false });
    await t.go();
    expect(t.run).not.toHaveBeenCalled();
    expect(t.attempts.narrative).toBe(1);
    expect(t.agent.saveReport).toHaveBeenCalledWith(
      PARTS,
      { text: null, reason: "budget" },
      "wf-1",
    );
  });

  it("a quota error returns no text and is not retried", async () => {
    const t = make({
      ai: () => {
        throw new Error(
          "4006: you have used up your daily free allocation of 10,000 neurons",
        );
      },
    });
    await t.go();
    expect(t.attempts.narrative).toBe(1);
    expect(t.agent.saveReport).toHaveBeenCalledWith(
      PARTS,
      { text: null, reason: "quota" },
      "wf-1",
    );
  });

  it("retries of the narrative step do not take more budget", async () => {
    const t = make({
      ai: () => {
        throw new Error("model down");
      },
    });
    await t.go();
    expect(t.attempts.narrative).toBe(3);
    expect(t.run).toHaveBeenCalledTimes(3);
    expect(t.take).toHaveBeenCalledTimes(1);
  });

  it("a step that throws after its retries still completes the report", async () => {
    const t = make({
      ai: () => {
        throw new Error("model down");
      },
    });
    const out = await t.go();
    expect(t.attempts.narrative).toBe(3);
    expect(t.agent.saveReport).toHaveBeenCalledWith(
      PARTS,
      { text: null, reason: "failed" },
      "wf-1",
    );
    expect(t.step.reportComplete).toHaveBeenCalled();
    expect(out).toEqual({ reportId: "report-1" });
  });

  it("an empty answer throws, so the step retries", async () => {
    const t = make({ ai: () => ({ response: "  " }) });
    await t.go();
    expect(t.attempts.narrative).toBe(3);
    expect((t.agent.saveReport.mock.calls as unknown[][])[0][1]).toMatchObject({
      text: null,
    });
  });

  it("a missing AI binding falls back like any other failure", async () => {
    const t = make({ noAi: true });
    await t.go();
    expect((t.agent.saveReport.mock.calls as unknown[][])[0][1]).toEqual({
      text: null,
      reason: "failed",
    });
  });

  it("responseText reads the binding's shapes", () => {
    expect(responseText({ response: " hi " })).toBe("hi");
    expect(responseText("x")).toBe("x");
    expect(responseText({ response: { a: 1 } })).toBe("");
    expect(responseText(null)).toBe("");
  });
});

describe("responseText with both shapes", () => {
  it("reads exactly one of response and choices[0].message.content", () => {
    const both = {
      response: "Plant OEE was 71%.",
      choices: [{ message: { content: "Plant OEE was 71%." } }],
    };
    expect(responseText(both)).toBe("Plant OEE was 71%.");
    expect(
      responseText({ choices: [{ message: { content: " only choices " } }] }),
    ).toBe("only choices");
    expect(responseText({ response: "", choices: [] })).toBe("");
  });
});
