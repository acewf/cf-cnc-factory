import { useCallback, useEffect, useRef, useState } from "react";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";
import type { FactoryAgent } from "../agent";
import type { Snapshot } from "../snapshot";
import type { FactoryState } from "../state";
import { AccessGate } from "./components/AccessGate";
import { Chat } from "./components/Chat";
import { FactoryPanel } from "./components/FactoryPanel";
import { Toast } from "./components/Toast";
import { obtainSession } from "./session";
import { wasReplaced } from "./socket";

function Session({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<FactoryState>();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [replaced, setReplaced] = useState(false);
  const socketRef = useRef<{ close(): void; reconnect(): void } | null>(null);

  const closeToast = useCallback(() => setToast(null), []);

  const agent = useAgent<FactoryAgent, FactoryState>({
    agent: "FactoryAgent",
    name: sessionId,
    onOpen: useCallback(() => setConnected(true), []),
    onClose: useCallback((e: CloseEvent) => {
      setConnected(false);
      if (wasReplaced(e.code, e.reason)) {
        // Another tab took this session's place: stay closed until asked.
        setReplaced(true);
        socketRef.current?.close();
      }
    }, []),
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

  socketRef.current = agent;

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
      {replaced && (
        <div
          role="alert"
          className="flex items-center gap-3 border-b border-border bg-panel px-4 py-2 text-sm text-text-secondary"
        >
          <span className="flex-1">This session is open in another tab.</span>
          <button
            type="button"
            onClick={() => {
              setReplaced(false);
              socketRef.current?.reconnect();
            }}
            className="rounded-md border border-border-strong px-3 py-1 text-text-primary"
          >
            Reconnect here
          </button>
        </div>
      )}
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
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [access, setAccess] = useState<Access>("loading");

  const startSession = useCallback(async (fresh: boolean) => {
    setSessionError(null);
    try {
      setSessionId(await obtainSession(fetch, localStorage, fresh));
    } catch (e) {
      setSessionId(null);
      setSessionError(e instanceof Error ? e.message : String(e));
    }
  }, []);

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
  useEffect(() => {
    if (access === "granted") void startSession(false);
  }, [access, startSession]);

  function reset() {
    setSessionId(null);
    void startSession(true);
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
      ) : sessionId ? (
        <Session key={sessionId} sessionId={sessionId} />
      ) : sessionError ? (
        <p role="alert" className="m-6 text-sm text-bad">
          {sessionError}
        </p>
      ) : null}
    </div>
  );
}
