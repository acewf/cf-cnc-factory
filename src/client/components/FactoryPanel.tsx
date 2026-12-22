import { useEffect, useState } from "react";
import { pct } from "../../domain/format";
import type { ShiftReport } from "../../domain/types";
import { ReportProgress } from "./ReportProgress";
import type { Snapshot } from "../../snapshot";
import type { FactoryState, ReportSummary } from "../../state";

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-b border-border px-4 py-3">
      <h3 className="mb-2 text-xs uppercase tracking-wide text-text-muted">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The chip on a machine card: accelerating wear, else due (not already prewarn). */
function toolFlag(tool: NonNullable<Snapshot["machines"][number]["tool"]>) {
  if (tool.accelerating) return "accelerating";
  if (tool.due && tool.life_state !== "prewarn") return "due";
  return null;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function NewestReport({
  summary,
  onLoad,
}: {
  summary: ReportSummary;
  onLoad: (id: string) => Promise<ShiftReport | null>;
}) {
  const [report, setReport] = useState<ShiftReport | null>(null);
  return (
    <li className="text-xs text-text-secondary">
      <details
        onToggle={(e) => {
          if (e.currentTarget.open && !report) {
            onLoad(summary.id)
              .then(setReport)
              .catch((err) => console.error("report failed", err));
          }
        }}
      >
        <summary className="cursor-pointer">
          {summary.shift_key} · OEE {pct(summary.oee)}
        </summary>
        <p className="mt-1 text-text-secondary">
          {report ? report.narrative : "Loading…"}
        </p>
        {report && (
          <p className="mt-1 text-text-muted">
            Narrative: {report.narrative_source}
          </p>
        )}
      </details>
    </li>
  );
}

export function FactoryPanel({
  snapshot,
  state,
  onRemoveNote,
  onLoadReport,
}: {
  snapshot: Snapshot | null;
  state: FactoryState | undefined;
  onRemoveNote: (id: string) => void;
  onLoadReport: (id: string) => Promise<ShiftReport | null>;
}) {
  const followUps = state?.followUps ?? [];
  const now = useNow(followUps.length > 0);
  const notes = state?.notes ?? [];
  const reports = state?.reports ?? [];

  return (
    <aside className="flex min-h-0 flex-col overflow-y-auto border-l border-border bg-panel-recessed">
      <Section title="Plant clock">
        <p className="text-sm text-text-primary">
          {snapshot?.clock_local ?? "…"}
        </p>
        <p className="text-xs text-text-secondary">
          {snapshot?.shift ? `Shift ${snapshot.shift}` : "No shift running"}
        </p>
      </Section>

      <Section title="Machines">
        <ul className="flex flex-col gap-2">
          {snapshot?.machines.map((m) => (
            <li
              key={m.id}
              className="rounded-md border border-border bg-panel px-3 py-2"
            >
              <div className="flex items-center gap-2">
                <span
                  data-state={m.state}
                  title={m.state}
                  className="size-2 rounded-full bg-text-muted data-[state=alarm]:bg-bad data-[state=running]:bg-good data-[state=stopped]:bg-qc-amber"
                />
                <span className="text-sm text-text-primary">
                  {m.name}{" "}
                  <span className="text-xs text-text-muted">{m.id}</span>
                </span>
                {m.alert_count > 0 && (
                  <span className="ml-auto rounded-full bg-qc-amber-dim px-2 text-xs text-qc-amber">
                    {m.alert_count}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-text-secondary">
                Program {m.program ?? "none"} · last shift OEE {pct(m.oee)}
              </p>
              {m.tool && (
                <p className="text-xs text-text-secondary">
                  T{String(m.tool.tool_number).padStart(2, "0")}{" "}
                  {m.tool.life_state}
                  {m.tool.eta_local ? ` · limit about ${m.tool.eta_local}` : ""}
                  {toolFlag(m.tool) && (
                    <span
                      data-flag={toolFlag(m.tool)}
                      className="ml-2 hidden rounded-full bg-qc-amber-dim px-2 text-qc-amber data-[flag=accelerating]:inline data-[flag=due]:inline"
                    >
                      {toolFlag(m.tool)}
                    </span>
                  )}
                </p>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Alerts">
        {snapshot?.alerts.length ? (
          <ul className="flex flex-col gap-1">
            {snapshot.alerts.map((a) => (
              <li
                key={a.source}
                data-severity={a.severity}
                className="text-xs text-qc-amber data-[severity=crit]:text-bad"
              >
                <span className="font-mono">{a.source}</span> {a.message}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-text-muted">No active alerts.</p>
        )}
      </Section>

      <Section title="Notes">
        {notes.length ? (
          <ul className="flex flex-col gap-1">
            {notes.map((n) => (
              <li
                key={n.id}
                className="flex items-start gap-2 text-xs text-text-secondary"
              >
                <span className="flex-1">
                  {n.device_id && (
                    <span className="mr-1 font-mono text-text-muted">
                      {n.device_id}
                    </span>
                  )}
                  {n.text}
                </span>
                <button
                  type="button"
                  aria-label="Remove note"
                  onClick={() => onRemoveNote(n.id)}
                  className="cursor-pointer text-text-muted hover:text-bad"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-text-muted">
            Tell the assistant to remember something.
          </p>
        )}
      </Section>

      {(reports.length > 0 || state?.activeReport) && (
        <Section title="Reports">
          {state?.activeReport && (
            <ReportProgress active={state.activeReport} />
          )}
          <ul className="flex flex-col gap-1">
            {reports.map((r, i) =>
              i === 0 ? (
                <NewestReport key={r.id} summary={r} onLoad={onLoadReport} />
              ) : (
                <li key={r.id} className="text-xs text-text-secondary">
                  {r.shift_key} · OEE {pct(r.oee)}
                </li>
              ),
            )}
          </ul>
        </Section>
      )}

      {followUps.length > 0 && (
        <Section title="Reminders">
          <ul className="flex flex-col gap-1">
            {followUps.map((f) => (
              <li key={f.id} className="text-xs text-text-secondary">
                <span className="font-mono text-text-muted">
                  {countdown(f.at - now)}
                </span>{" "}
                {f.message}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </aside>
  );
}
