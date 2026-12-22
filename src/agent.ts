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
import { normalizeAiBinding } from "./ai-binding";
import {
  CHAT_GAP_MS,
  chatMessagesOf,
  replyFrames,
  screenFrame,
  takeToken,
  type Bucket,
} from "./frames";
import { clientsOfName } from "./session-token";
import { deviceContext } from "./device-filter";
import { FACTORY, FACTORY_NOW } from "./data";
import { resolvePeriod, PeriodError } from "./domain/calendar";
import {
  assembleReport,
  narrativeIsGrounded,
  reportDowntimePart,
  reportFacts,
  reportMarkdown,
  reportOeePart,
  reportWearPart,
  templateNarrative,
  type ReportShift,
} from "./domain/report";
import type {
  Classification,
  DeviceId,
  ReportDowntimePart,
  ReportOeePart,
  ReportParts,
  ReportWearPart,
  ShiftReport,
} from "./domain/types";
import { toolStatus } from "./domain/wear";
import {
  contextChars,
  failOpenLimit,
  FOLLOW_UP_DELAY_DEFAULT_S,
  guardTurn,
  isQuotaError,
  lastUserText,
  previousUserText,
  numberVar,
  QUOTA_TEXT,
  recentMessages,
  sanitizeMessages,
  SESSION_TURN_LIMIT_DEFAULT,
  slidingWindow,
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
import {
  initialState,
  MAX_FOLLOW_UPS,
  REPORT_STEPS,
  type ActiveReport,
  type FactoryState,
} from "./state";
import { buildTools, type ToolHost } from "./tools";
import type { NarrativeResult, ReportProgressMessage } from "./workflow";

const IDLE_DAYS = 2;
/** A session that has not answered one turn by then is deleted. */
const EMPTY_SESSION_TTL_S = 3600;
const MAX_SOCKETS = 3;
/** A turn that has not ended after this long no longer blocks the next. */
const TURN_TIMEOUT_MS = 120_000;
/** CHAT_RATE's own limit (wrangler.jsonc), checked here without spending it. */
const CHAT_RATE_LIMIT = 6;
const CHAT_RATE_WINDOW_MS = 60_000;
const HISTORY_MESSAGES = 10;

interface FollowUpPayload {
  id: string;
  message: string;
}

const MAX_REPORTS = 5;
/** A follow-up is scheduled only when the soonest due tool is within this. */
const FOLLOW_UP_ETA_H = 8;
const TERMINAL_STATUSES = ["complete", "errored", "terminated"];

function toolLabel(n: number): string {
  return `T${String(n).padStart(2, "0")}`;
}

export class FactoryAgent extends AIChatAgent<Env, FactoryState> {
  maxPersistedMessages = 80;
  initialState: FactoryState = initialState(Date.now());

  /** One frame bucket for the whole session, however many sockets it has. */
  private frameBucket: Bucket | undefined;
  /** When the running turn began; null when none runs. */
  private turnSince: number | null = null;
  private lastChatAt = 0;
  private acceptedAt: number[] = [];
  private socketOrder: string[] = [];
  private snapshotCache: { version: number; snapshot: Snapshot } | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // At most MAX_SOCKETS open sockets per session: the oldest makes room.
    const connect = this.onConnect.bind(this);
    this.onConnect = async (connection, connectCtx) => {
      try {
        this.makeRoomFor(connection);
        return await connect(connection, connectCtx);
      } catch (e) {
        // partyserver would send the stack trace to the client; say nothing.
        console.error("connect failed", e);
        connection.close(1011, "Internal error");
      }
    };
    // Outside ai-chat's own onMessage (which persists a client's history
    // before any guard runs): every frame is screened before it gets there.
    const inner = this.onMessage.bind(this);
    this.onMessage = (connection, message) =>
      this.screenMessage(inner, connection, message);
  }

  /** Close the oldest sockets so that, with `connection`, at most
   *  MAX_SOCKETS stay open. */
  private makeRoomFor(connection: Connection) {
    const live = [...this.getConnections()];
    const ids = live.map((c) => c.id);
    const known = this.socketOrder.filter((id) => ids.includes(id));
    const order = [
      ...known,
      ...ids.filter((id) => id !== connection.id && !known.includes(id)),
      connection.id,
    ];
    const excess = Math.max(0, order.length - MAX_SOCKETS);
    for (const id of order.slice(0, excess)) {
      live.find((c) => c.id === id)?.close(1008, "Replaced by a newer socket");
    }
    this.socketOrder = order.slice(excess);
  }

  private async screenMessage(
    inner: FactoryAgent["onMessage"],
    connection: Connection,
    message: Parameters<FactoryAgent["onMessage"]>[1],
  ) {
    const now = Date.now();
    const taken = takeToken(this.frameBucket, now);
    this.frameBucket = taken.bucket;
    if (!taken.ok) {
      connection.close(1008, "Too many messages");
      return;
    }
    const decision = screenFrame(message, this.messages);
    if (decision.action === "close") {
      connection.close(decision.code, decision.reason);
      return;
    }
    if (decision.action === "drop") return;
    const frame = decision.message ?? message;
    if (!decision.chat) return inner(connection, frame);

    // One turn at a time, and not twice within CHAT_GAP_MS. A dropped
    // request is settled with ai-chat's own "skipped request" frame, then
    // the client's history is reset to the stored one so its message does
    // not stay behind (as ai-chat's _rollbackDroppedSubmit does).
    const busy =
      this.turnSince !== null && now - this.turnSince < TURN_TIMEOUT_MS;
    if (busy || now - this.lastChatAt < CHAT_GAP_MS) {
      connection.send(
        JSON.stringify({
          type: "cf_agent_use_chat_response",
          id: decision.chat.id,
          body: "",
          done: true,
        }),
      );
      connection.send(
        JSON.stringify({
          type: "cf_agent_chat_messages",
          messages: this.messages,
        }),
      );
      return;
    }
    this.turnSince = now;
    this.lastChatAt = now;
    try {
      // The cheap guards, before ai-chat stores the request: a refused turn
      // is answered here, writes nothing, and spends nothing.
      // A chat request was rewritten to a string by screenFrame.
      const reply = await this.preflight(frame as string, now);
      if (reply) {
        for (const f of replyFrames(decision.chat.id, reply))
          connection.send(f);
        return;
      }
      return await inner(connection, frame);
    } finally {
      // A later turn may have taken over after the timeout: leave its mark.
      if (this.turnSince === now) this.turnSince = null;
    }
  }

  /** The turn guards that need no spending: the same `guardTurn` that
   *  onChatMessage runs, with a local rate window and a budget peek. The
   *  reply text of the first one that refuses, else null. */
  private async preflight(frame: string, now: number): Promise<string | null> {
    const history = sanitizeMessages(chatMessagesOf(frame) as UIMessage[]);
    const recent = recentMessages(history, HISTORY_MESSAGES);
    const rate = slidingWindow(
      this.acceptedAt,
      now,
      CHAT_RATE_LIMIT,
      CHAT_RATE_WINDOW_MS,
    );
    const { client, coarse } = this.sessionClients();
    const guard = await guardTurn({
      lastUserText: lastUserText(history),
      userMessageCount: this.turns(),
      sessionLimit: numberVar(
        this.env.SESSION_TURN_LIMIT,
        SESSION_TURN_LIMIT_DEFAULT,
      ),
      contextChars: contextChars(recent),
      rateAllowed: async () => rate.ok,
      takeBudget: async () => {
        try {
          return await this.env.DemoBudget.getByName("global").peek(
            client,
            coarse,
          );
        } catch (e) {
          // onChatMessage still takes the unit, and decides.
          console.error("budget peek failed", e);
          return { ok: true };
        }
      },
    });
    if (!guard.ok) return guard.reply;
    this.acceptedAt = rate.times;
    return null;
  }

  async onStart() {
    void this.sql`CREATE TABLE IF NOT EXISTS classifications(
      device_id TEXT, stop_id INTEGER, reason_code TEXT NOT NULL, note TEXT, at INTEGER,
      PRIMARY KEY(device_id, stop_id))`;
    void this.sql`CREATE TABLE IF NOT EXISTS reports(
      id TEXT PRIMARY KEY, shift_key TEXT, created_at INTEGER, json TEXT)`;
    await this.scheduleEvery(86400, "sweepIdle");
    // Once: a session that never answers a turn is not kept.
    const kv = this.ctx.storage.kv;
    if (kv.get("empty-check") === undefined) {
      kv.put("empty-check", Date.now());
      await this.schedule(EMPTY_SESSION_TTL_S, "destroyIfEmpty");
    }
  }

  async destroyIfEmpty() {
    if (this.turns() > 0) return;
    // Someone is looking at it: look again later.
    if ([...this.getConnections()].length > 0) {
      await this.schedule(EMPTY_SESSION_TTL_S, "destroyIfEmpty");
      return;
    }
    await this.destroy();
  }

  /** The keyed hash of the network this session was issued to: the key of
   *  its per-client share of the AI budget and of its chat rate limit. */
  sessionClients(): { client: string; coarse: string } {
    return clientsOfName(this.name) ?? { client: "unknown", coarse: "unknown" };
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

  private report(id: string): ShiftReport | null {
    const rows = this.sql<{ json: string }>`
      SELECT json FROM reports WHERE id = ${id}`;
    return rows.length ? (JSON.parse(rows[0].json) as ShiftReport) : null;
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

  async startShiftReport(shift: ReportShift) {
    try {
      resolvePeriod(FACTORY.plant, shift, FACTORY_NOW);
    } catch (e) {
      if (e instanceof PeriodError) {
        return { ok: false, error: e.code, message: e.message };
      }
      throw e;
    }
    // Decide and claim without an await in between: tool calls of one model
    // step run in parallel, and two of them must not both start a workflow.
    const before = this.state.activeReport?.instanceId;
    const running = await this.runningReport();
    const current = this.state.activeReport;
    const claimed =
      running ??
      (current?.status === "running" && current.instanceId !== before
        ? current
        : null);
    if (claimed) {
      return {
        ok: true,
        already_running: true,
        instance_id: claimed.instanceId,
        message:
          "A shift report is already running; its progress shows in the panel.",
      };
    }
    // The state is set first, under the id the workflow will use, so a
    // progress callback that races this method finds it there.
    const instanceId = crypto.randomUUID();
    this.setState({
      ...this.state,
      activeReport: {
        instanceId,
        step: "queued",
        status: "running",
        percent: 0,
        message: "Starting the shift report",
      },
    });
    this.starting.add(instanceId);
    try {
      await this.runWorkflow("SHIFT_REPORT", { shift }, { id: instanceId });
    } catch (e) {
      console.error("shift report did not start", e);
      this.setState({ ...this.state, activeReport: null });
      return {
        ok: false,
        error: "start_failed",
        message: "The shift report could not be started; please try again.",
      };
    } finally {
      this.starting.delete(instanceId);
    }
    return {
      ok: true,
      instance_id: instanceId,
      message: "Shift report started; its progress shows in the panel.",
    };
  }

  /** Instance ids whose workflow is being created right now. */
  private readonly starting = new Set<string>();

  /** The report in flight, if its workflow still is. A state left "running"
   *  by a workflow that is gone does not block the next report. */
  private async runningReport(): Promise<ActiveReport | null> {
    const active = this.state.activeReport;
    if (active?.status !== "running") return null;
    // Claimed a moment ago: its workflow is being created, not stuck.
    if (this.starting.has(active.instanceId)) return active;
    try {
      const s = await this.getWorkflowStatus("SHIFT_REPORT", active.instanceId);
      if (!TERMINAL_STATUSES.includes(s.status)) return active;
    } catch {
      // Not found: nothing is running under that id.
    }
    return null;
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
    // The slot is claimed before the first await: calls of one model step
    // run in parallel and would otherwise all pass the check above.
    this.setState({
      ...this.state,
      followUps: [
        ...this.state.followUps,
        { id, at: Date.now() + delayS * 1000, message: input.message },
      ],
    });
    try {
      await this.schedule<FollowUpPayload>(delayS, "userFollowUp", {
        id,
        message: input.message,
      });
    } catch (e) {
      console.error("reminder was not scheduled", e);
      this.setState({
        ...this.state,
        followUps: this.state.followUps.filter((f) => f.id !== id),
      });
      return {
        ok: false,
        error: "schedule_failed",
        message: "The reminder could not be set; please try again.",
      };
    }
    return { ok: true, id, in_minutes: input.minutes };
  }

  // ---- RPC for the shift report workflow ---------------------------------
  // Public methods of the Durable Object, reached over RPC by the workflow
  // only: a browser can call just the @callable ones below.

  reportOee(shift: ReportShift): ReportOeePart {
    return reportOeePart(FACTORY, this.overlay(), shift);
  }

  reportWear(): ReportWearPart {
    return reportWearPart(FACTORY, FACTORY_NOW);
  }

  reportDowntime(shift: ReportShift): ReportDowntimePart {
    return reportDowntimePart(FACTORY, this.overlay(), shift);
  }

  /** The figures the narrative may quote (the workflow does no formatting). */
  reportFacts(parts: ReportParts): Record<string, unknown> {
    return reportFacts(parts);
  }

  /** Store the report; the id is the workflow instance's, so a retried step
   *  replaces its own row. The text is the model's only when it is grounded
   *  in the figures, otherwise the template's. */
  async saveReport(
    parts: ReportParts,
    narrative: NarrativeResult,
    id: string,
  ): Promise<string> {
    if (narrative.reason === "quota") {
      this.ctx.waitUntil(this.env.DemoBudget.getByName("global").exhaust());
    }
    const llm =
      narrative.text !== null && narrativeIsGrounded(narrative.text, parts);
    const report = assembleReport(
      parts,
      this.state.notes.map((n) => n.text),
      llm ? narrative.text! : templateNarrative(parts),
      llm ? "llm" : "template",
      FACTORY_NOW,
    );
    const createdAt = Date.now();
    void this
      .sql`INSERT OR REPLACE INTO reports(id, shift_key, created_at, json)
      VALUES (${id}, ${report.shift_key}, ${createdAt}, ${JSON.stringify(report)})`;
    void this.sql`DELETE FROM reports WHERE id NOT IN
      (SELECT id FROM reports ORDER BY created_at DESC LIMIT ${MAX_REPORTS})`;
    this.setState({
      ...this.state,
      reports: [
        {
          id,
          shift_key: report.shift_key,
          created_at: createdAt,
          oee: report.oee,
          narrative_source: report.narrative_source,
        },
        ...this.state.reports.filter((r) => r.id !== id),
      ].slice(0, MAX_REPORTS),
    });
    return id;
  }

  /** Queue the fixed follow-up about the soonest due tool, but only when it
   *  is within FOLLOW_UP_ETA_H hours of running time. */
  async scheduleReportFollowUp(
    reportId: string,
  ): Promise<{ scheduled: boolean; id?: string; reason?: string }> {
    const tool = toolStatus(FACTORY, FACTORY_NOW).find((t) => t.due);
    if (!tool || tool.eta_run_h === null || tool.eta_run_h > FOLLOW_UP_ETA_H) {
      return { scheduled: false, reason: "no_tool_due_soon" };
    }
    const id = `report:${reportId}`;
    if (this.state.followUps.some((f) => f.id === id)) {
      return { scheduled: true, id };
    }
    if (!canAddFollowUp(this.state.followUps)) {
      return { scheduled: false, reason: "too_many_follow_ups" };
    }
    const delayS = numberVar(
      this.env.FOLLOW_UP_DELAY_S,
      FOLLOW_UP_DELAY_DEFAULT_S,
    );
    const message =
      `Follow-up on the shift report: ${tool.device_name} (${tool.device_id}) ` +
      `${toolLabel(tool.tool_number)} is ${tool.life_state}` +
      `${tool.est_parts_to_limit !== null ? `, about ${tool.est_parts_to_limit} parts from its wear limit` : ""}` +
      `${tool.eta_local ? `, around ${tool.eta_local}` : ""}. Plan the tool change.`;
    await this.schedule<FollowUpPayload>(delayS, "reportFollowUp", {
      id,
      message,
    });
    this.setState({
      ...this.state,
      followUps: [
        ...this.state.followUps,
        { id, at: Date.now() + delayS * 1000, message },
      ],
    });
    return { scheduled: true, id };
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
        failOpenLimit(
          "CHAT_RATE",
          this.env.CHAT_RATE,
          this.sessionClients().client,
        ),
      takeBudget: () =>
        this.env.DemoBudget.getByName("global").take(
          this.sessionClients().client,
          this.sessionClients().coarse,
        ),
    });
    if (!guard.ok) return staticReply(guard.reply);
    this.ctx.storage.kv.put("turns", this.turns() + 1);

    this.touch();
    const route = routeIntent(text);
    const workersai = createWorkersAI({
      binding: normalizeAiBinding(this.env.AI),
    });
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
      tools: buildTools(
        this.host,
        deviceContext(previousUserText(history), text, FACTORY.devices),
      ),
      stopWhen: stepCountIs(3),
      maxOutputTokens: 400,
      temperature: 0,
      abortSignal: options?.abortSignal,
      prepareStep: ({ stepNumber, steps }) =>
        stepPolicy(
          route,
          stepNumber,
          steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)),
        ),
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
    // Costs ~30 ms of CPU and depends only on the overlay, whose version
    // moves with every classification.
    const version = this.state.overlayVersion;
    if (this.snapshotCache?.version !== version) {
      this.snapshotCache = {
        version,
        snapshot: buildSnapshot(FACTORY, this.overlay(), FACTORY_NOW),
      };
    }
    return this.snapshotCache.snapshot;
  }

  @callable()
  removeNote(id: string) {
    if (!this.state.notes.some((n) => n.id === id)) return;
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
  getReport(id: string): ShiftReport | null {
    return this.report(id);
  }

  // ---- scheduled callbacks ------------------------------------------------

  /** Persist a fixed assistant message (no model call) and tell the clients. */
  private async say(text: string, type?: string, id?: string) {
    await this.waitUntilStable();
    if (id && this.messages.some((m) => m.id === id)) return;
    const message: UIMessage = {
      id: id ?? crypto.randomUUID(),
      role: "assistant",
      parts: [{ type: "text", text }],
    };
    await this.persistMessages([...this.messages, message]);
    if (type) this.broadcast(JSON.stringify({ type, message: text }));
  }

  private async followUp(payload: FollowUpPayload, text: string) {
    try {
      await this.say(text, "follow-up");
    } finally {
      this.setState({
        ...this.state,
        followUps: this.state.followUps.filter((f) => f.id !== payload.id),
      });
    }
  }

  async userFollowUp(payload: FollowUpPayload) {
    await this.followUp(payload, `Reminder: ${payload.message}`);
  }

  /** The report's own follow-up: a fixed message, no model call. */
  async reportFollowUp(payload: FollowUpPayload) {
    await this.followUp(payload, payload.message);
  }

  // ---- workflow callbacks -------------------------------------------------

  async onWorkflowProgress(
    _workflowName: string,
    instanceId: string,
    progress: unknown,
  ) {
    const p = progress as Partial<ReportProgressMessage>;
    const step = REPORT_STEPS.find((s) => s.id === p.step);
    if (!step) return;
    const cur = this.state.activeReport;
    const percent = Math.round(Math.min(1, Math.max(0, p.percent ?? 0)) * 100);
    // A replayed workflow re-sends its earlier steps; never go backwards.
    if (cur?.instanceId === instanceId && percent < cur.percent) return;
    this.setState({
      ...this.state,
      activeReport: {
        instanceId,
        step: step.id,
        status: "running",
        percent,
        message: typeof p.message === "string" ? p.message.slice(0, 100) : "",
      },
    });
  }

  async onWorkflowComplete(
    _workflowName: string,
    instanceId: string,
    result?: unknown,
  ) {
    const reportId = (result as { reportId?: unknown } | undefined)?.reportId;
    if (this.state.activeReport?.instanceId === instanceId) {
      this.setState({ ...this.state, activeReport: null });
    }
    if (typeof reportId !== "string") return;
    const report = this.report(reportId);
    if (!report) return;
    await this.say(reportMarkdown(report), undefined, `report-${reportId}`);
  }

  async onWorkflowError(
    _workflowName: string,
    instanceId: string,
    error: string,
  ) {
    console.error("shift report failed", error);
    const cur = this.state.activeReport;
    if (cur?.instanceId === instanceId) {
      this.setState({
        ...this.state,
        activeReport: { ...cur, status: "error", message: "The report failed" },
      });
    }
    await this.say(
      "The shift report could not be completed. Please try again.",
      undefined,
      `report-error-${instanceId}`,
    );
  }

  async sweepIdle() {
    const idleMs = IDLE_DAYS * 86_400_000;
    if (Date.now() - this.state.lastActiveAt > idleMs) await this.destroy();
  }
}
