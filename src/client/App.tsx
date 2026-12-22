import { useCallback, useEffect, useState } from "react";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";
import type { FactoryAgent } from "../agent";
import type { Snapshot } from "../snapshot";
import type { FactoryState } from "../state";
import { AccessGate } from "./components/AccessGate";
import { Chat } from "./components/Chat";
import { FactoryPanel } from "./components/FactoryPanel";
import { Toast } from "./components/Toast";

const SESSION_KEY = "cnc-session";

function loadSession(): string {
  let id = localStorage.getItem(SESSION_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(SESSION_KEY, id);
  }
  return id;
}

function Session({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<FactoryState>();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const closeToast = useCallback(() => setToast(null), []);

  const agent = useAgent<FactoryAgent, FactoryState>({
    agent: "FactoryAgent",
    name: sessionId,
    onOpen: useCallback(() => setConnected(true), []),
    onClose: useCallback(() => setConnected(false), []),
    onStateUpdate: useCallback((s: FactoryState) => setState(s), []),
    onMessage: useCallback((e: MessageEvent) => {
      try {
        const data = JSON.parse(String(e.data));
        if (data.type === "follow-up" && typeof data.message === "string") {
          setToast(data.message);
        }
      } catch {
        // Not one of ours.
      }
    }, []),
  });

  const { messages, sendMessage, status, error, stop } = useAgentChat({
    agent,
  });

  const overlayVersion = state?.overlayVersion;
  // The list stops growing at five, so key on the newest report, not its count.
  const newestReport = state?.reports[0]?.id;
  useEffect(() => {
    if (!connected) return;
    let live = true;
    agent.stub
      .getSnapshot()
      .then((s) => live && setSnapshot(s))
      .catch((e) => console.error("snapshot failed", e));
    return () => {
      live = false;
    };
    // agent is a new object each render; the stub is stable per connection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, overlayVersion, newestReport]);

  return (
    <>
      <div className="grid min-h-0 flex-1 lg:grid-cols-[1fr_22rem]">
        <Chat
          messages={messages}
          status={status}
          error={error}
          onSend={(text) => sendMessage({ text })}
          onStop={stop}
        />
        <FactoryPanel
          snapshot={snapshot}
          state={state}
          onRemoveNote={(id) => void agent.stub.removeNote(id)}
          onLoadReport={(id) => agent.stub.getReport(id)}
        />
      </div>
      {toast && <Toast message={toast} onClose={closeToast} />}
    </>
  );
}

type Access = "loading" | "needed" | "granted";

export function App() {
  const [sessionId, setSessionId] = useState(loadSession);
  const [access, setAccess] = useState<Access>("loading");

  const checkAccess = useCallback(async () => {
    try {
      const res = await fetch("/api/access-status");
      const s = (await res.json()) as { required: boolean; granted: boolean };
      setAccess(s.required && !s.granted ? "needed" : "granted");
    } catch {
      setAccess("granted");
    }
  }, []);
  useEffect(() => {
    void checkAccess();
  }, [checkAccess]);

  function reset() {
    const id = crypto.randomUUID();
    localStorage.setItem(SESSION_KEY, id);
    setSessionId(id);
  }

  return (
    <div className="flex h-full flex-col bg-bg text-text-primary">
      <header className="flex items-center gap-4 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold">
            Undrd Control · CF CNC Factory
          </h1>
          <p className="truncate text-xs text-text-secondary">
            Demo · synthetic data · a recording of 3–16 Dec 2026, now = Wed 16
            Dec 15:00 (America/Chicago)
          </p>
        </div>
        <button
          type="button"
          onClick={reset}
          className="rounded-md border border-border-strong px-3 py-1 text-sm text-text-secondary hover:text-text-primary"
        >
          Reset demo
        </button>
      </header>
      {access === "needed" ? (
        <AccessGate onGranted={() => void checkAccess()} />
      ) : access === "granted" ? (
        <Session key={sessionId} sessionId={sessionId} />
      ) : null}
    </div>
  );
}
