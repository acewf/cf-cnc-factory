import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { getToolName, isToolUIPart, type UIMessage } from "ai";
import { Streamdown } from "streamdown";
import { code } from "@streamdown/code";
import { MAX_USER_CHARS } from "../../guards";
import { ExamplePrompts } from "./ExamplePrompts";
import { NO_IMAGES } from "../markdown";
import { isToolCallText, TOOL_CALL_NOTE } from "../toolCallText";

function Message({
  message,
  animating,
}: {
  message: UIMessage;
  animating: boolean;
}) {
  const user = message.role === "user";
  return (
    <div
      data-role={message.role}
      className="flex flex-col gap-1 data-[role=user]:items-end"
    >
      {message.parts.map((part, i) => {
        if (part.type === "text") {
          return user ? (
            <div
              key={i}
              className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-accent-dim px-3 py-2 text-text-primary"
            >
              {part.text}
            </div>
          ) : isToolCallText(part.text) ? (
            <div
              key={i}
              data-testid="tool-call-note"
              className="max-w-[95%] text-sm italic text-text-muted"
            >
              {TOOL_CALL_NOTE}
            </div>
          ) : (
            <Streamdown
              key={i}
              className="max-w-[95%] text-text-primary"
              plugins={{ code }}
              controls={false}
              components={NO_IMAGES}
              isAnimating={animating}
            >
              {part.text}
            </Streamdown>
          );
        }
        if (isToolUIPart(part)) {
          const out = part.state === "output-available" ? part.output : null;
          const summary =
            out && typeof out === "object" && "summary" in out
              ? (out as { summary: unknown }).summary
              : null;
          return (
            <div key={i} className="flex max-w-[95%] flex-col gap-0.5">
              <span
                data-state={part.state}
                className="w-fit rounded-md border border-border bg-panel2 px-2 py-0.5 font-mono text-xs text-text-secondary data-[state=output-available]:text-good data-[state=output-error]:text-bad"
              >
                {getToolName(part)}
              </span>
              {typeof summary === "string" && (
                <span className="text-xs text-text-muted">{summary}</span>
              )}
            </div>
          );
        }
        return null;
      })}
    </div>
  );
}

export function Chat({
  messages,
  status,
  error,
  onSend,
  onStop,
}: {
  messages: UIMessage[];
  status: string;
  error: Error | undefined;
  onSend: (text: string) => void;
  onStop: () => void;
}) {
  const [input, setInput] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const busy = status === "streaming" || status === "submitted";

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  function send(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    onSend(trimmed);
    setInput("");
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send(input);
    }
  }

  const last = messages[messages.length - 1];
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
        {messages.length === 0 && (
          <p className="text-sm text-text-muted">
            Ask about OEE, stops, losses, tool wear or probe readings, or pick
            an example below.
          </p>
        )}
        {messages.map((m) => (
          <Message
            key={m.id}
            message={m}
            animating={busy && m === last && m.role === "assistant"}
          />
        ))}
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error.message}
          </p>
        )}
        <div ref={endRef} />
      </div>
      <ExamplePrompts onPick={send} disabled={busy} />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
        className="flex gap-2 border-t border-border p-3"
      >
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          maxLength={MAX_USER_CHARS}
          rows={2}
          placeholder="Ask about the factory…"
          aria-label="Message"
          className="flex-1 resize-none rounded-md border border-border bg-input-bg px-3 py-2 text-text-primary outline-none focus:border-accent"
        />
        {busy ? (
          <button
            type="button"
            onClick={onStop}
            className="rounded-md border border-border-strong px-4 text-text-secondary"
          >
            Stop
          </button>
        ) : (
          <button
            type="submit"
            disabled={input.trim().length === 0}
            className="rounded-md bg-accent px-4 font-medium text-bg disabled:opacity-50"
          >
            Send
          </button>
        )}
      </form>
    </section>
  );
}
