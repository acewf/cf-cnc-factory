// Turn guards, quota detection and history pruning. Pure: the agent passes in
// what the bindings said, so each branch is tested without a Worker.

export const MAX_USER_CHARS = 1000;
export const DAILY_CHAT_TURNS_DEFAULT = 25;
export const SESSION_TURN_LIMIT_DEFAULT = 20;
export const CLIENT_DAILY_TURNS_DEFAULT = 6;
export const SESSIONS_PER_DAY_DEFAULT = 10;
export const SESSIONS_GLOBAL_PER_DAY_DEFAULT = 500;
export const COARSE_SESSIONS_PER_DAY_DEFAULT = 30;
export const COARSE_DAILY_TURNS_DEFAULT = 12;
export const FOLLOW_UP_DELAY_DEFAULT_S = 120;

/** Most characters (text plus kept tool results) the model is sent. */
export const MAX_CONTEXT_CHARS = 12_000;
/** A tool part bigger than a tool can legitimately return is not ours. */
const MAX_TOOL_PART_CHARS = 3000;

export const BUDGET_TEXT =
  "The demo's AI allowance for today is used up (it runs on Cloudflare's free plan). It resets at 00:00 UTC.";
export const QUOTA_TEXT = BUDGET_TEXT;
export const CLIENT_BUDGET_TEXT =
  "You have used your share of today's AI allowance for this demo. It resets at 00:00 UTC.";
export const TOO_LONG_TEXT = `That message is over ${MAX_USER_CHARS} characters. Please shorten it.`;
export const SESSION_LIMIT_TEXT =
  "This demo session has reached its message limit. Use Reset demo to start a new one.";
export const CONTEXT_TEXT =
  "This conversation is too long for the demo. Use Reset demo to start a new one.";
export const RATE_TEXT =
  "You are sending messages too fast. Please wait a minute and try again.";

/** `Number(value)`, or `fallback` when that is NaN (a var that is unset or text). */
export function numberVar(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isNaN(n) ? fallback : n;
}

export type GuardResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "too_long"
        | "context_too_large"
        | "session_limit"
        | "rate_limited"
        | "budget"
        | "client_budget";
      reply: string;
    };

export interface GuardInput {
  lastUserText: string;
  /** Turns already answered in the session, NOT counting this one: turn 20
   *  is allowed and turn 21 refused at a limit of 20. The agent keeps this
   *  count server-side, since a client can clear or forge the history. */
  userMessageCount: number;
  sessionLimit: number;
  /** Characters the model would be sent (see `contextChars`). */
  contextChars?: number;
  /** true when CHAT_RATE allows the turn (fail open upstream) */
  rateAllowed: () => Promise<boolean>;
  /** DemoBudget.take(); called last so a refused turn never spends allowance */
  takeBudget: () => Promise<{ ok: boolean; reason?: "global" | "client" }>;
}

export async function guardTurn(input: GuardInput): Promise<GuardResult> {
  if (input.lastUserText.length > MAX_USER_CHARS) {
    return { ok: false, reason: "too_long", reply: TOO_LONG_TEXT };
  }
  if ((input.contextChars ?? 0) > MAX_CONTEXT_CHARS) {
    return { ok: false, reason: "context_too_large", reply: CONTEXT_TEXT };
  }
  if (input.userMessageCount >= input.sessionLimit) {
    return { ok: false, reason: "session_limit", reply: SESSION_LIMIT_TEXT };
  }
  if (!(await input.rateAllowed())) {
    return { ok: false, reason: "rate_limited", reply: RATE_TEXT };
  }
  const budget = await input.takeBudget();
  if (!budget.ok) {
    return budget.reason === "client"
      ? { ok: false, reason: "client_budget", reply: CLIENT_BUDGET_TEXT }
      : { ok: false, reason: "budget", reply: BUDGET_TEXT };
  }
  return { ok: true };
}

export interface Limiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

const warned = new Set<string>();
export function resetWarnings(): void {
  warned.clear();
}

/** Ask a rate-limit binding; a missing or throwing binding allows the request
 *  (fail open) and logs one warning per isolate. */
export async function failOpenLimit(
  name: string,
  limiter: Limiter | undefined,
  key: string,
  warn: (message: string) => void = console.warn,
): Promise<boolean> {
  try {
    if (!limiter) throw new Error("binding missing");
    return (await limiter.limit({ key })).success;
  } catch (e) {
    if (!warned.has(name)) {
      warned.add(name);
      warn(
        `${name} unavailable, allowing requests: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return true;
  }
}

/** Allow one more event if fewer than `limit` happened in the last
 *  `windowMs`; returns the times to keep (with `now` when allowed). */
export function slidingWindow(
  times: readonly number[],
  now: number,
  limit: number,
  windowMs: number,
): { ok: boolean; times: number[] } {
  const kept = times.filter((t) => now - t < windowMs);
  return kept.length < limit
    ? { ok: true, times: [...kept, now] }
    : { ok: false, times: kept };
}

/** A Workers AI daily-allocation error: code 4006, read from the error's
 *  own `code`/`status` or from the start of its message (`4006: ...`, as the
 *  binding words it). Text a user typed that merely mentions it is not one. */
export function isQuotaError(e: unknown, depth = 0): boolean {
  if (e && typeof e === "object") {
    const o = e as {
      code?: unknown;
      status?: unknown;
      cause?: unknown;
      lastError?: unknown;
    };
    if (Number(o.code) === 4006 || Number(o.status) === 4006) return true;
    // The AI SDK wraps what the provider threw (RetryError, cause).
    if (depth < 3 && (o.cause || o.lastError)) {
      if (isQuotaError(o.cause, depth + 1)) return true;
      if (isQuotaError(o.lastError, depth + 1)) return true;
    }
  }
  const message =
    e instanceof Error
      ? e.message
      : typeof e === "string"
        ? e
        : e && typeof e === "object" && "message" in e
          ? String((e as { message: unknown }).message)
          : "";
  // "4006: ...", or one short prefix then "4006:" ("AiError: 4006: ...",
  // "Workers AI API error: 4006: ..."); "4006" elsewhere in a message is not it.
  return /^\s*(?:(?:[A-Za-z][\w ]{0,40}:\s*)?4006:|4006\b)/.test(message);
}

interface PartLike {
  type: string;
  text?: string;
}
interface MessageLike {
  role: string;
  parts?: PartLike[];
}

export function messageText(m: MessageLike): string {
  return (m.parts ?? [])
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("");
}

export function lastUserText(messages: readonly MessageLike[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return messageText(messages[i]);
  }
  return "";
}

/** The user message before the last one ("" when there is none). */
export function previousUserText(messages: readonly MessageLike[]): string {
  let seen = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "user") continue;
    if (seen) return messageText(messages[i]);
    seen = true;
  }
  return "";
}

export function countUserMessages(messages: readonly MessageLike[]): number {
  return messages.filter((m) => m.role === "user").length;
}

/** The last `n` messages, starting at a user message. */
export function recentMessages<T extends { role: string }>(
  messages: readonly T[],
  n: number,
): T[] {
  const tail = messages.slice(-n);
  const first = tail.findIndex((m) => m.role === "user");
  return first < 0 ? [] : tail.slice(first);
}

interface AnyPart {
  type: string;
  text?: string;
  input?: unknown;
  output?: unknown;
}
interface AnyMessage {
  role: string;
  parts?: AnyPart[];
}

const isToolPart = (p: AnyPart) =>
  p.type.startsWith("tool-") || p.type === "dynamic-tool";

const jsonLength = (v: unknown) =>
  v === undefined ? 0 : JSON.stringify(v).length;

/** What of the stored history may reach the model: user and assistant
 *  messages, with text and tool parts only (a client can send any part), text
 *  rebuilt as `{type, text}` (no provider metadata) and tool parts without
 *  their provider metadata, and no tool part bigger than a tool result can be. */
export function sanitizeMessages<T extends AnyMessage>(
  messages: readonly T[],
): T[] {
  const out: T[] = [];
  for (const m of messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const parts: AnyPart[] = [];
    for (const p of m.parts ?? []) {
      if (p.type === "text") {
        parts.push({
          type: "text",
          text: typeof p.text === "string" ? p.text : "",
        });
      } else if (isToolPart(p) && jsonLength(p) <= MAX_TOOL_PART_CHARS) {
        const {
          providerMetadata: _a,
          callProviderMetadata: _b,
          ...rest
        } = p as AnyPart & Record<string, unknown>;
        parts.push(rest as AnyPart);
      }
    }
    if (parts.length) out.push({ ...m, parts });
  }
  return out;
}

/** Characters in a slice: every text part, and the tool parts of its last two
 *  messages (older ones are pruned before the model call). */
export function contextChars(messages: readonly AnyMessage[]): number {
  let n = 0;
  messages.forEach((m, i) => {
    const recent = i >= messages.length - 2;
    for (const p of m.parts ?? []) {
      if (p.type === "text") n += (p.text ?? "").length;
      else if (recent && isToolPart(p)) n += jsonLength(p);
    }
  });
  return n;
}
