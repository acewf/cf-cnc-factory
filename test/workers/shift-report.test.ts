// The shift report on the real stack: the Agents SDK's AIChatAgent, Durable
// Objects with SQLite, the Workflows runtime and agent <-> workflow RPC, all in
// Miniflare with no Cloudflare login. wrangler.test.jsonc has no `ai` binding,
// so the narrative step really fails and retries, and the template is used.
// The report is started through the agent's own start method over DO RPC (what
// the chat tool calls); no HTTP route or browser-callable method starts one.

import {
  env,
  introspectWorkflow,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import type { FactoryAgent } from "../../src/agent";
import { mintSession } from "../../src/session-token";

describe("shift report on the real Agents SDK and Workflows runtime", () => {
  it("runs the workflow, stores the report with the template narrative, and follows up", async () => {
    const name = await mintSession("workers-secret", "aabbccddeeff");
    const agent = await getAgentByName<Env, FactoryAgent>(
      env.FactoryAgent,
      name,
    );

    await using introspector = await introspectWorkflow(env.SHIFT_REPORT);
    await introspector.modifyAll(async (m) => {
      await m.disableSleeps();
    });

    const started = await agent.startShiftReport("previous_shift");
    expect(started).toMatchObject({ ok: true });
    const again = await agent.startShiftReport("previous_shift");
    expect(again).toMatchObject({ ok: true, already_running: true });

    const [instance] = await introspector.get();
    await instance.waitForStatus("complete");

    await runInDurableObject(agent, async (inst: FactoryAgent, state) => {
      const rows = state.storage.sql
        .exec<{ id: string; shift_key: string; json: string }>(
          "SELECT id, shift_key, json FROM reports",
        )
        .toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0].shift_key).toBe("Early|2026-12-16");
      const report = JSON.parse(rows[0].json);
      expect(report.narrative_source).toBe("template");

      const s = inst.state;
      expect(s.activeReport).toBeNull();
      expect(s.reports).toHaveLength(1);
      expect(s.reports[0].shift_key).toBe("Early|2026-12-16");
      expect(s.reports[0].narrative_source).toBe("template");
      // Criterion 3: plant OEE 0.770 for the previous shift.
      expect(Math.abs(s.reports[0].oee! - 0.77)).toBeLessThanOrEqual(0.005);
      expect(s.reports[0].id).toBe(rows[0].id);

      // The assistant message holding the report markdown (no LLM turn).
      const text = JSON.stringify(inst.messages.at(-1));
      expect(inst.messages.at(-1)?.role).toBe("assistant");
      expect(text).toContain("Shift report");
      expect(text).toContain("77.0%");

      // The follow-up is queued, FOLLOW_UP_DELAY_S after the report.
      expect(s.followUps).toHaveLength(1);
      expect(s.followUps[0].message).toContain("cnc-02");
    });

    // Let the delay pass, run the alarm: a fixed message, no model call.
    await new Promise((r) => setTimeout(r, 1500));
    expect(await runDurableObjectAlarm(agent)).toBe(true);
    await runInDurableObject(agent, async (inst: FactoryAgent) => {
      expect(inst.state.followUps).toHaveLength(0);
      const last = JSON.stringify(inst.messages.at(-1));
      expect(last).toContain("Lathe 2 (cnc-02) T03");
      expect(inst.messages.filter((m) => m.role === "assistant")).toHaveLength(
        2,
      );
    });
  });
});
