// Turn guards, quota detection and history pruning. Pure: the agent passes in
// what the bindings said, so each branch is tested without a Worker.

export const MAX_USER_CHARS = 1000;
export const DAILY_CHAT_TURNS_DEFAULT = 25;
export const SESSION_TURN_LIMIT_DEFAULT = 20;
export const FOLLOW_UP_DELAY_DEFAULT_S = 120;

export const BUDGET_TEXT =
  "The demo's AI allowance for today is used up (it runs on Cloudflare's free plan). It resets at 00:00 UTC.";
export const QUOTA_TEXT = BUDGET_TEXT;
export const TOO_LONG_TEXT = `That message is over ${MAX_USER_CHARS} characters. Please shorten it.`;
export const SESSION_LIMIT_TEXT =
  "This demo session has reached its message limit. Use Reset demo to start a new one.";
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
      reason: "too_long" | "session_limit" | "rate_limited" | "budget";
      reply: string;
    };

export interface GuardInput {
  lastUserText: string;
  /** User messages already in the session, NOT counting the one being
   *  answered (AIChatAgent has appended it already, so P2 passes count - 1):
   *  turn 20 is allowed and turn 21 refused at a limit of 20. */
  userMessageCount: number;
  sessionLimit: number;
  /** true when CHAT_RATE allows the turn (fail open upstream) */
  rateAllowed: () => Promise<boolean>;
  /** DemoBudget.take(); called last so a refused turn never spends allowance */
  takeBudget: () => Promise<{ ok: boolean }>;
}

export async function guardTurn(input: GuardInput): Promise<GuardResult> {
  if (input.lastUserText.length > MAX_USER_CHARS) {
    return { ok: false, reason: "too_long", reply: TOO_LONG_TEXT };
  }
  if (input.userMessageCount >= input.sessionLimit) {
    return { ok: false, reason: "session_limit", reply: SESSION_LIMIT_TEXT };
  }
  if (!(await input.rateAllowed())) {
    return { ok: false, reason: "rate_limited", reply: RATE_TEXT };
  }
  if (!(await input.takeBudget()).ok) {
    return { ok: false, reason: "budget", reply: BUDGET_TEXT };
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

/** A Workers AI daily-allocation error (code 4006 and friends). */
export function isQuotaError(e: unknown): boolean {
  const message =
    e instanceof Error
      ? e.message
      : typeof e === "string"
        ? e
        : e && typeof e === "object" && "message" in e
          ? String((e as { message: unknown }).message)
          : "";
  return /4006|neurons|daily free allocation/i.test(message);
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
