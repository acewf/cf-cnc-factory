// What a client may send over the agent WebSocket. @cloudflare/ai-chat
// persists whatever history a client sends before any guard runs, so frames
// are screened first (FactoryAgent wraps onMessage with this). Pure.
//
// Frame shapes, from @cloudflare/ai-chat 0.9.3 / agents/chat parseProtocolMessage:
//   cf_agent_use_chat_request  {id, init:{method:"POST", body: JSON {messages, ...}}}
//   cf_agent_chat_messages     {messages}      persists client history: dropped
//   cf_agent_tool_result       {toolCallId, ...}  the UI has no client tools: dropped
//   cf_agent_tool_approval     {toolCallId, ...}  dropped
//   cf_agent_chat_clear / _request_cancel / _stream_resume_* and rpc: passed on

import { MAX_USER_CHARS } from "./guards";

export const MAX_FRAME_CHARS = 64 * 1024;
/** Per session, not per connection: 30 frames a minute, 15 at once. */
export const FRAME_BURST = 15;
export const FRAME_WINDOW_MS = 30_000;
/** A chat request closer than this to the last accepted one is dropped. */
export const CHAT_GAP_MS = 3000;

const DROPPED_TYPES = new Set([
  "cf_agent_chat_messages",
  "cf_agent_tool_result",
  "cf_agent_tool_approval",
]);
const CHAT_REQUEST = "cf_agent_use_chat_request";
const CHAT_CLEAR = "cf_agent_chat_clear";
const REQUEST_ID = /^[\w-]{1,64}$/;

export interface Bucket {
  tokens: number;
  at: number;
}

/** Token bucket: `capacity` frames per `windowMs`, refilled continuously. */
export function takeToken(
  bucket: Bucket | undefined,
  now: number,
  capacity = FRAME_BURST,
  windowMs = FRAME_WINDOW_MS,
): { ok: boolean; bucket: Bucket } {
  const b = bucket ?? { tokens: capacity, at: now };
  const tokens = Math.min(
    capacity,
    b.tokens + (Math.max(0, now - b.at) * capacity) / windowMs,
  );
  if (tokens < 1) return { ok: false, bucket: { tokens, at: now } };
  return { ok: true, bucket: { tokens: tokens - 1, at: now } };
}

export type FrameDecision =
  | { action: "pass"; message?: string; chat?: { id: string } }
  | { action: "drop" }
  | { action: "close"; code: number; reason: string };

interface PartLike {
  type?: unknown;
  text?: unknown;
}

function userText(message: unknown): string {
  const parts = (message as { parts?: unknown } | null)?.parts;
  if (!Array.isArray(parts)) return "";
  return (parts as PartLike[])
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => p.text as string)
    .join("");
}

/** The chat request with its history replaced by the server's own plus the
 *  one new user message, rebuilt as plain text (one character over the
 *  per-message limit is kept, so the guard still answers "too long"). A
 *  client can neither forge nor bloat the history. null when nothing is left. */
export function rewriteChatRequest(
  frame: { id?: unknown; init?: unknown },
  serverMessages: readonly unknown[],
  newId: () => string = () => crypto.randomUUID(),
): string | null {
  if (typeof frame.id !== "string" || !REQUEST_ID.test(frame.id)) return null;
  const init = frame.init as { method?: unknown; body?: unknown } | undefined;
  if (init?.method !== "POST" || typeof init.body !== "string") return null;
  let body: { messages?: unknown };
  try {
    body = JSON.parse(init.body) as { messages?: unknown };
  } catch {
    return null;
  }
  const sent = Array.isArray(body.messages) ? (body.messages as unknown[]) : [];
  const last = [...sent]
    .reverse()
    .find((m) => (m as { role?: unknown } | null)?.role === "user");
  const text = userText(last).slice(0, MAX_USER_CHARS + 1);
  if (!text.trim()) return null;
  const sentId = (last as { id?: unknown }).id;
  const taken = new Set(
    serverMessages.map((m) => (m as { id?: unknown } | null)?.id),
  );
  const id =
    typeof sentId === "string" && REQUEST_ID.test(sentId) && !taken.has(sentId)
      ? sentId
      : newId();
  return JSON.stringify({
    type: CHAT_REQUEST,
    id: frame.id,
    init: {
      method: "POST",
      body: JSON.stringify({
        messages: [
          ...serverMessages,
          { id, role: "user", parts: [{ type: "text", text }] },
        ],
        trigger: "submit-message",
      }),
    },
  });
}

/** Decide what happens to one frame (the rate limit is the caller's). */
export function screenFrame(
  message: unknown,
  serverMessages: readonly unknown[],
  newId?: () => string,
): FrameDecision {
  if (typeof message !== "string") return { action: "drop" };
  if (message.length > MAX_FRAME_CHARS) {
    return { action: "close", code: 1009, reason: "Message too big" };
  }
  let parsed: { type?: unknown; id?: unknown; init?: unknown };
  try {
    parsed = JSON.parse(message) as typeof parsed;
  } catch {
    return { action: "pass" };
  }
  if (typeof parsed?.type !== "string") return { action: "pass" };
  if (DROPPED_TYPES.has(parsed.type)) return { action: "drop" };
  // Clearing an empty chat would still write a row.
  if (parsed.type === CHAT_CLEAR && serverMessages.length === 0) {
    return { action: "drop" };
  }
  if (parsed.type === CHAT_REQUEST) {
    const rewritten = rewriteChatRequest(parsed, serverMessages, newId);
    return rewritten
      ? {
          action: "pass",
          message: rewritten,
          chat: { id: parsed.id as string },
        }
      : { action: "drop" };
  }
  return { action: "pass" };
}

/** The messages of a chat request frame that `rewriteChatRequest` built. */
export function chatMessagesOf(frame: string): unknown[] {
  const parsed = JSON.parse(frame) as { init: { body: string } };
  return (JSON.parse(parsed.init.body) as { messages: unknown[] }).messages;
}

/** A fixed assistant reply as the frames ai-chat streams for a turn (shape
 *  from agents/chat react.js: each `body` is one UI message chunk, the last
 *  frame is empty with `done`). Nothing is stored; the client shows it. */
export function replyFrames(requestId: string, text: string): string[] {
  const part = crypto.randomUUID();
  const chunks = [
    { type: "start", messageId: crypto.randomUUID() },
    { type: "start-step" },
    { type: "text-start", id: part },
    { type: "text-delta", id: part, delta: text },
    { type: "text-end", id: part },
    { type: "finish-step" },
    { type: "finish" },
  ];
  const frame = (body: string, done: boolean) =>
    JSON.stringify({
      type: "cf_agent_use_chat_response",
      id: requestId,
      body,
      done,
    });
  return [
    ...chunks.map((c) => frame(JSON.stringify(c), false)),
    frame("", true),
  ];
}
