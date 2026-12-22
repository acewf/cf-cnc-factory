// One FactoryAgent Durable Object per visitor session: chat (Llama 3.3 with
// intent-routed tools), the session's notes and stop classifications, the panel
// snapshot and scheduled reminders. The factory itself is static and shared.

import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import { callable, type Connection } from "agents";
import {
  convertToModelMessages,
  pruneMessages,
  stepCountIs,
  streamText,
  type UIMessage,
} from "ai";
import { createWorkersAI } from "workers-ai-provider";
import { FACTORY, FACTORY_NOW } from "./data";
import type { Classification, DeviceId } from "./domain/types";
import {
  contextChars,
  failOpenLimit,
  guardTurn,
  isQuotaError,
  lastUserText,
  numberVar,
  QUOTA_TEXT,
  recentMessages,
  sanitizeMessages,
  SESSION_TURN_LIMIT_DEFAULT,
} from "./guards";
import { routeIntent, stepPolicy } from "./intent";
import { MODEL } from "./model";
import { systemPrompt } from "./prompt";
import { staticReply } from "./reply";
import {
  addNote,
  canAddFollowUp,
  checkClassification,
  removeNote,
} from "./session";
import { buildSnapshot, type Snapshot } from "./snapshot";
import { initialState, MAX_FOLLOW_UPS, type FactoryState } from "./state";
import { buildTools, type ToolHost } from "./tools";

const IDLE_DAYS = 7;
const HISTORY_MESSAGES = 10;

interface FollowUpPayload {
  id: string;
  message: string;
}

export class FactoryAgent extends AIChatAgent<Env, FactoryState> {
  maxPersistedMessages = 80;
  initialState: FactoryState = initialState(Date.now());

  async onStart() {
    void this.sql`CREATE TABLE IF NOT EXISTS classifications(
      device_id TEXT, stop_id INTEGER, reason_code TEXT NOT NULL, note TEXT, at INTEGER,
      PRIMARY KEY(device_id, stop_id))`;
    void this.sql`CREATE TABLE IF NOT EXISTS reports(
      id TEXT PRIMARY KEY, shift_key TEXT, created_at INTEGER, json TEXT)`;
    await this.scheduleEvery(86400, "sweepIdle");
  }

  /** No sub-agent facets are offered; the Worker rejects /sub/ paths too. */
  async onBeforeSubAgent() {
    return new Response("Not found", { status: 404 });
  }

  /** Only the agent writes state: every client-originated setState is refused. */
  validateStateChange(_next: FactoryState, source: Connection | "server") {
    if (source !== "server") throw new Error("State is read-only for clients");
  }

  // ---- session data -------------------------------------------------------

  overlay(): Classification[] {
    return this.sql<Classification>`
      SELECT device_id, stop_id AS start_event_id, reason_code, note
      FROM classifications`;
  }

  private touch() {
    this.setState({ ...this.state, lastActiveAt: Date.now() });
  }

  private readonly host: ToolHost = {
    overlay: () => this.overlay(),
    classifyStop: (input) => this.classifyStop(input),
    rememberNote: (input) => this.rememberNote(input),
    startShiftReport: (shift) => this.startShiftReport(shift),
    scheduleFollowUp: (input) => this.scheduleFollowUp(input),
  };

  classifyStop(input: {
    device_id: DeviceId;
    stop_id: number;
    reason_code: string;
    note?: string;
  }) {
    const checked = checkClassification(FACTORY, this.overlay(), input);
    if (!checked.ok) return { ok: false, error: checked.error };
    const { row, reason } = checked;
    void this
      .sql`INSERT OR REPLACE INTO classifications(device_id, stop_id, reason_code, note, at)
      VALUES (${row.device_id}, ${row.start_event_id}, ${row.reason_code}, ${row.note}, ${Date.now()})`;
    this.setState({
      ...this.state,
      overlayVersion: this.state.overlayVersion + 1,
    });
    return {
      ok: true,
      device_id: row.device_id,
      stop_id: row.start_event_id,
      reason: reason.code,
      reason_label: reason.label_en,
      scope: "this session only",
    };
  }

  rememberNote(input: { text: string; device_id?: DeviceId }) {
    const id = crypto.randomUUID();
    const notes = addNote(this.state.notes, {
      id,
      text: input.text,
      device_id: input.device_id ?? null,
      at: Date.now(),
    });
    this.setState({ ...this.state, notes });
    return { ok: true, id, notes: notes.length };
  }

  async startShiftReport(_shift: "previous_shift" | "current_shift") {
    // Wired to ShiftReportWorkflow in the next phase.
    return {
      ok: false,
      error: "not_available",
      message: "The shift report is not available yet.",
    };
  }

  async scheduleFollowUp(input: { minutes: number; message: string }) {
    if (!canAddFollowUp(this.state.followUps)) {
      return {
        ok: false,
        error: "too_many_follow_ups",
        message: `At most ${MAX_FOLLOW_UPS} reminders can be pending.`,
      };
    }
    const id = crypto.randomUUID();
    const delayS = input.minutes * 60;
    await this.schedule<FollowUpPayload>(delayS, "userFollowUp", {
      id,
      message: input.message,
    });
    this.setState({
      ...this.state,
      followUps: [
        ...this.state.followUps,
        { id, at: Date.now() + delayS * 1000, message: input.message },
      ],
    });
    return { ok: true, id, in_minutes: input.minutes };
  }

  // ---- chat ---------------------------------------------------------------

  /** Turns that passed the guards. Kept in storage, not in the history, which
   *  a client can clear or forge. */
  private turns(): number {
    return this.ctx.storage.kv.get<number>("turns") ?? 0;
  }

  async onChatMessage(_onFinish: unknown, options?: OnChatMessageOptions) {
    // The history is client-writable: only text and tool parts of user and
    // assistant messages are trusted to be sent on, and only a short slice.
    const history = sanitizeMessages(this.messages);
    const recent = recentMessages(history, HISTORY_MESSAGES);
    const text = lastUserText(history);
    const guard = await guardTurn({
      lastUserText: text,
      userMessageCount: this.turns(),
      sessionLimit: numberVar(
        this.env.SESSION_TURN_LIMIT,
        SESSION_TURN_LIMIT_DEFAULT,
      ),
      contextChars: contextChars(recent),
      rateAllowed: () =>
        failOpenLimit("CHAT_RATE", this.env.CHAT_RATE, this.name),
      takeBudget: () => this.env.DemoBudget.getByName("global").take(),
    });
    if (!guard.ok) return staticReply(guard.reply);
    this.ctx.storage.kv.put("turns", this.turns() + 1);

    this.touch();
    const route = routeIntent(text);
    const workersai = createWorkersAI({ binding: this.env.AI });
    const result = streamText({
      model: workersai(MODEL, { sessionAffinity: this.sessionAffinity }),
      system: systemPrompt({
        factory: FACTORY,
        overlay: this.overlay(),
        notes: this.state.notes,
        now: FACTORY_NOW,
      }),
      messages: pruneMessages({
        messages: await convertToModelMessages(recent),
        toolCalls: "before-last-2-messages",
      }),
      tools: buildTools(this.host),
      stopWhen: stepCountIs(3),
      maxOutputTokens: 400,
      temperature: 0,
      abortSignal: options?.abortSignal,
      prepareStep: ({ stepNumber }) => stepPolicy(route, stepNumber),
    });
    return result.toUIMessageStreamResponse({
      onError: (e) => {
        if (isQuotaError(e)) {
          this.ctx.waitUntil(this.env.DemoBudget.getByName("global").exhaust());
          return QUOTA_TEXT;
        }
        console.error("chat turn failed", e);
        return "The model call failed; please try again.";
      },
    });
  }

  // ---- callable from the client ------------------------------------------

  @callable()
  getSnapshot(): Snapshot {
    return buildSnapshot(FACTORY, this.overlay(), FACTORY_NOW);
  }

  @callable()
  removeNote(id: string) {
    this.setState({
      ...this.state,
      notes: removeNote(this.state.notes, id),
    });
  }

  @callable()
  listReports() {
    return this.sql<{ id: string; shift_key: string; created_at: number }>`
      SELECT id, shift_key, created_at FROM reports ORDER BY created_at DESC LIMIT 5`;
  }

  @callable()
  getReport(id: string): unknown {
    const rows = this.sql<{ json: string }>`
      SELECT json FROM reports WHERE id = ${id}`;
    return rows.length ? JSON.parse(rows[0].json) : null;
  }

  // ---- scheduled callbacks ------------------------------------------------

  /** Persist a fixed assistant message (no model call) and tell the clients. */
  private async say(text: string, type: string) {
    await this.waitUntilStable();
    const message: UIMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      parts: [{ type: "text", text }],
    };
    await this.persistMessages([...this.messages, message]);
    this.broadcast(JSON.stringify({ type, message: text }));
  }

  async userFollowUp(payload: FollowUpPayload) {
    try {
      await this.say(`Reminder: ${payload.message}`, "follow-up");
    } finally {
      this.setState({
        ...this.state,
        followUps: this.state.followUps.filter((f) => f.id !== payload.id),
      });
    }
  }

  async sweepIdle() {
    const idleMs = IDLE_DAYS * 86_400_000;
    if (Date.now() - this.state.lastActiveAt > idleMs) await this.destroy();
  }
}
