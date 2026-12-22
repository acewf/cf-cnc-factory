// The agent's shift report methods (start, the workflow's RPC methods, the
// follow-up and the workflow callbacks) with the Agents SDK base class faked:
// what is checked is FactoryAgent's own logic. test/workers/shift-report.test.ts
// runs the same path on the real SDK.

import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  tools: null as null | ((...a: unknown[]) => unknown),
}));

vi.mock("agents", () => ({ callable: () => () => {} }));
vi.mock("workers-ai-provider", () => ({ createWorkersAI: vi.fn() }));
vi.mock("../src/domain/wear", async (orig) => {
  const real = await orig<typeof import("../src/domain/wear")>();
  return {
    ...real,
    toolStatus: (...a: Parameters<typeof real.toolStatus>) =>
      h.tools ? h.tools(...a) : real.toolStatus(...a),
  };
});
vi.mock("@cloudflare/ai-chat", () => ({
  AIChatAgent: class {
    messages: { id: string; role: string; parts: { text: string }[] }[] = [];
    state: unknown;
    name =
      "0123456789abcdef0123456789abcdef-aabbccddeeff-112233445566-20000-0123456789abcdef0123456789abcdef";
    onConnect = vi.fn(async (..._a: unknown[]) => {});
    conns: { id: string }[] = [];
    getConnections = () => this.conns;
    onMessage = vi.fn(async (..._a: unknown[]) => {});
    env: unknown;
    reports = new Map<
      string,
      { id: string; shift_key: string; json: string }
    >();
    ctx = {
      waitUntil: vi.fn(),
      storage: { kv: { get: vi.fn(), put: vi.fn() } },
    };
    schedule = vi.fn(async () => ({}));
    scheduleEvery = vi.fn(async () => ({}));
    waitUntilStable = vi.fn(async () => true);
    persistMessages = vi.fn(async (m: never[]) => {
      this.messages = m;
    });
    broadcast = vi.fn();
    runWorkflow = vi.fn(async () => "started");
    getWorkflowStatus = vi.fn(async () => ({ status: "running" }));
    // Just enough SQL for the reports table.
    sql = (strings: TemplateStringsArray, ...v: unknown[]) => {
      const q = strings.join("?");
      if (q.includes("INSERT OR REPLACE INTO reports")) {
        this.reports.set(v[0] as string, {
          id: v[0] as string,
          shift_key: v[1] as string,
          json: v[3] as string,
        });
      } else if (q.includes("DELETE FROM reports")) {
        const keep = [...this.reports.values()].slice(-(v[0] as number));
        this.reports = new Map(keep.map((r) => [r.id, r]));
      } else if (q.includes("SELECT json FROM reports")) {
        const r = this.reports.get(v[0] as string);
        return r ? [{ json: r.json }] : [];
      }
      return [];
    };
    constructor(_ctx?: unknown, env?: unknown) {
      this.env = env;
    }
    setState(s: unknown) {
      this.state = s;
    }
  },
}));

import { FactoryAgent } from "../src/agent";
import { FACTORY, FACTORY_NOW } from "../src/data";
import { toolStatus } from "../src/domain/wear";
import type { ShiftReport } from "../src/domain/types";
import {
  reportDowntimePart,
  reportOeePart,
  reportWearPart,
} from "../src/domain/report";

type Fake = {
  persistMessages: ReturnType<typeof vi.fn>;
  broadcast: ReturnType<typeof vi.fn>;
  schedule: ReturnType<typeof vi.fn>;
  runWorkflow: ReturnType<typeof vi.fn>;
  getWorkflowStatus: ReturnType<typeof vi.fn>;
  ctx: { waitUntil: ReturnType<typeof vi.fn> };
  messages: { id: string; parts: { text: string }[] }[];
};

function make(vars: object = {}) {
  const budget = { exhaust: vi.fn(async () => {}) };
  const env = {
    FOLLOW_UP_DELAY_S: "120",
    DemoBudget: { getByName: () => budget },
    ...vars,
  };
  const agent = new (
    FactoryAgent as unknown as new (c: unknown, e: unknown) => FactoryAgent
  )({}, env);
  (agent as unknown as { state: unknown }).state = agent.initialState;
  return { agent, fake: agent as unknown as Fake, budget };
}

const shiftParts = () => ({
  oee: reportOeePart(FACTORY, [], "previous_shift"),
  wear: reportWearPart(FACTORY, FACTORY_NOW),
  downtime: reportDowntimePart(FACTORY, [], "previous_shift"),
});

describe("start_shift_report (criterion 14)", () => {
  it("starts SHIFT_REPORT under the id the state already holds", async () => {
    const { agent, fake } = make();
    const r = (await agent.startShiftReport("previous_shift")) as {
      ok: boolean;
      instance_id: string;
    };
    expect(r.ok).toBe(true);
    expect(fake.runWorkflow).toHaveBeenCalledWith(
      "SHIFT_REPORT",
      { shift: "previous_shift" },
      { id: r.instance_id },
    );
    expect(agent.state.activeReport).toMatchObject({
      instanceId: r.instance_id,
      step: "queued",
      status: "running",
      percent: 0,
    });
  });

  it("returns the running report instead of starting another", async () => {
    const { agent, fake } = make();
    const first = (await agent.startShiftReport("previous_shift")) as {
      instance_id: string;
    };
    const again = await agent.startShiftReport("previous_shift");
    expect(again).toMatchObject({
      ok: true,
      already_running: true,
      instance_id: first.instance_id,
    });
    expect(fake.runWorkflow).toHaveBeenCalledTimes(1);
  });

  it("starts a new one when the tracked workflow is already finished", async () => {
    const { agent, fake } = make();
    await agent.startShiftReport("previous_shift");
    fake.getWorkflowStatus.mockResolvedValueOnce({ status: "errored" });
    const again = (await agent.startShiftReport("previous_shift")) as {
      already_running?: boolean;
    };
    expect(again.already_running).toBeUndefined();
    expect(fake.runWorkflow).toHaveBeenCalledTimes(2);
  });

  it("two parallel calls start exactly one workflow and share its id", async () => {
    const { agent, fake } = make();
    const [a, b] = (await Promise.all([
      agent.startShiftReport("previous_shift"),
      agent.startShiftReport("previous_shift"),
    ])) as { instance_id: string; already_running?: boolean }[];
    expect(fake.runWorkflow).toHaveBeenCalledTimes(1);
    expect(a.instance_id).toBe(b.instance_id);
    expect([a.already_running, b.already_running].filter(Boolean)).toHaveLength(
      1,
    );
  });

  it("parallel calls over a stuck state still start only one", async () => {
    const { agent, fake } = make();
    await agent.startShiftReport("previous_shift");
    fake.getWorkflowStatus.mockRejectedValue(new Error("not found"));
    const rs = (await Promise.all([
      agent.startShiftReport("previous_shift"),
      agent.startShiftReport("previous_shift"),
    ])) as { instance_id: string }[];
    expect(fake.runWorkflow).toHaveBeenCalledTimes(2);
    expect(rs[0].instance_id).toBe(rs[1].instance_id);
  });

  it("clears the state and says so when the workflow cannot start", async () => {
    const { agent, fake } = make();
    fake.runWorkflow.mockRejectedValueOnce(new Error("no binding"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await agent.startShiftReport("previous_shift")).toMatchObject({
      ok: false,
      error: "start_failed",
    });
    expect(agent.state.activeReport).toBeNull();
  });
});

describe("saveReport and the narrative fallback (criteria 14, 15)", () => {
  const llm = "OEE was 77.0%, below the 80.0% target. Stay on cnc-03.";

  it("stores the report: row, state summary, criterion 3's OEE", async () => {
    const { agent } = make();
    const id = await agent.saveReport(shiftParts(), { text: llm }, "wf-1");
    expect(id).toBe("wf-1");
    const stored = agent.getReport("wf-1") as ShiftReport;
    expect(stored.shift_key).toBe("Early|2026-12-16");
    expect(stored.oee).toBeCloseTo(0.77, 2);
    const s = agent.state.reports[0];
    expect(s).toMatchObject({
      id: "wf-1",
      shift_key: "Early|2026-12-16",
      narrative_source: "llm",
    });
    expect(Math.abs(s.oee! - 0.77)).toBeLessThanOrEqual(0.005);
  });

  it.each([
    ["the step threw", { text: null, reason: "failed" as const }],
    ["the text is null", { text: null }],
    ["the budget is gone", { text: null, reason: "budget" as const }],
    ["a number is not in the facts", { text: "OEE was 83%, great." }],
  ])("uses the template when %s", async (_n, narrative) => {
    const { agent, budget } = make();
    await agent.saveReport(shiftParts(), narrative, "wf-2");
    expect(agent.state.reports[0].narrative_source).toBe("template");
    const stored = agent.getReport("wf-2") as ShiftReport;
    expect(stored.narrative_source).toBe("template");
    expect(stored.narrative).toContain("OEE was 77.0%");
    expect(budget.exhaust).not.toHaveBeenCalled();
  });

  it("a quota result marks the day's allowance used up", async () => {
    const { agent, fake, budget } = make();
    await agent.saveReport(shiftParts(), { text: null, reason: "quota" }, "q");
    expect(fake.ctx.waitUntil).toHaveBeenCalled();
    expect(budget.exhaust).toHaveBeenCalledTimes(1);
  });

  it("a retried save replaces its own row; state keeps five, newest first", async () => {
    const { agent } = make();
    for (let i = 0; i < 7; i++) {
      await agent.saveReport(shiftParts(), { text: null }, `wf-${i}`);
    }
    await agent.saveReport(shiftParts(), { text: null }, "wf-6");
    expect(agent.state.reports.map((r) => r.id)).toEqual([
      "wf-6",
      "wf-5",
      "wf-4",
      "wf-3",
      "wf-2",
    ]);
  });

  it("includes the session's notes", async () => {
    const { agent } = make();
    agent.rememberNote({ text: "Lathe 2 waits for inserts" });
    await agent.saveReport(shiftParts(), { text: null }, "wf-n");
    expect((agent.getReport("wf-n") as ShiftReport).notes).toEqual([
      "Lathe 2 waits for inserts",
    ]);
  });
});

describe("report follow-up (criterion 14)", () => {
  it("schedules FOLLOW_UP_DELAY_S later when the soonest due tool is within 8 h", async () => {
    const { agent, fake } = make();
    const r = await agent.scheduleReportFollowUp("wf-1");
    expect(r.scheduled).toBe(true);
    expect(fake.schedule).toHaveBeenCalledWith(120, "reportFollowUp", {
      id: "report:wf-1",
      message: expect.stringContaining("Lathe 2 (cnc-02) T03"),
    });
    expect(agent.state.followUps).toHaveLength(1);
    expect(agent.state.followUps[0].id).toBe("report:wf-1");
    // A retried step does not queue a second one.
    await agent.scheduleReportFollowUp("wf-1");
    expect(fake.schedule).toHaveBeenCalledTimes(1);
  });

  it("uses the configured delay", async () => {
    const { agent, fake } = make({ FOLLOW_UP_DELAY_S: "5" });
    await agent.scheduleReportFollowUp("wf-1");
    expect(fake.schedule.mock.calls[0][0]).toBe(5);
  });

  it("schedules nothing when the soonest due tool is more than 8 h away", async () => {
    const { agent, fake } = make();
    h.tools = (...a) => {
      h.tools = null;
      return toolStatus(...(a as [typeof FACTORY, number])).map((t) => ({
        ...t,
        eta_run_h: 8.5,
      }));
    };
    expect(await agent.scheduleReportFollowUp("wf-1")).toEqual({
      scheduled: false,
      reason: "no_tool_due_soon",
    });
    h.tools = null;
    expect(fake.schedule).not.toHaveBeenCalled();
  });

  it("schedules nothing when no tool is due", async () => {
    const { agent } = make();
    h.tools = (...a) => {
      h.tools = null;
      return toolStatus(...(a as [typeof FACTORY, number])).map((t) => ({
        ...t,
        due: false,
      }));
    };
    expect((await agent.scheduleReportFollowUp("x")).scheduled).toBe(false);
    h.tools = null;
  });

  it("the callback persists the fixed message, broadcasts it and frees its slot", async () => {
    const { agent, fake } = make();
    await agent.scheduleReportFollowUp("wf-1");
    await agent.reportFollowUp(fake.schedule.mock.calls[0][2]);
    const saved = fake.persistMessages.mock.calls[0][0].at(-1);
    expect(saved.role).toBe("assistant");
    expect(saved.parts[0].text).toContain("Lathe 2 (cnc-02) T03");
    expect(JSON.parse(fake.broadcast.mock.calls[0][0])).toMatchObject({
      type: "follow-up",
    });
    expect(agent.state.followUps).toHaveLength(0);
  });

  it("frees its slot when the message cannot be saved (finally)", async () => {
    const { agent, fake } = make();
    await agent.scheduleReportFollowUp("wf-1");
    fake.persistMessages.mockRejectedValueOnce(new Error("storage"));
    await expect(
      agent.reportFollowUp(fake.schedule.mock.calls[0][2]),
    ).rejects.toThrow();
    expect(agent.state.followUps).toHaveLength(0);
  });
});

describe("workflow callbacks", () => {
  it("progress maps a finished step to the state, and never goes back", async () => {
    const { agent } = make();
    await agent.onWorkflowProgress("SHIFT_REPORT", "i1", {
      step: "wear-trends",
      status: "complete",
      percent: 2 / 6,
      message: "Checked tool wear",
    });
    expect(agent.state.activeReport).toEqual({
      instanceId: "i1",
      step: "wear-trends",
      status: "running",
      percent: 33,
      message: "Checked tool wear",
    });
    await agent.onWorkflowProgress("SHIFT_REPORT", "i1", {
      step: "collect-oee",
      status: "complete",
      percent: 1 / 6,
      message: "again",
    });
    expect(agent.state.activeReport?.step).toBe("wear-trends");
    await agent.onWorkflowProgress("SHIFT_REPORT", "i1", { step: "bogus" });
    expect(agent.state.activeReport?.step).toBe("wear-trends");
  });

  it("complete clears the state and persists the report markdown, once", async () => {
    const { agent, fake } = make();
    await agent.startShiftReport("previous_shift");
    const id = agent.state.activeReport!.instanceId;
    await agent.saveReport(shiftParts(), { text: null }, id);
    await agent.onWorkflowComplete("SHIFT_REPORT", id, { reportId: id });
    expect(agent.state.activeReport).toBeNull();
    const msg = fake.messages.at(-1)!;
    expect(msg.id).toBe(`report-${id}`);
    expect(msg.parts[0].text).toContain("# Shift report");
    expect(msg.parts[0].text).toContain("**OEE 77.0%**");
    await agent.onWorkflowComplete("SHIFT_REPORT", id, { reportId: id });
    expect(fake.messages.filter((m) => m.id === msg.id)).toHaveLength(1);
  });

  it("error marks the state and persists one line", async () => {
    const { agent, fake } = make();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await agent.startShiftReport("previous_shift");
    const id = agent.state.activeReport!.instanceId;
    await agent.onWorkflowError("SHIFT_REPORT", id, "boom");
    expect(agent.state.activeReport?.status).toBe("error");
    expect(fake.messages.at(-1)!.parts[0].text).toMatch(
      /could not be completed/,
    );
  });
});
