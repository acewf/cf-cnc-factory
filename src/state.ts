// The agent's synced state. Kept small because every change is broadcast to the
// session's clients. Classifications and full reports live in SQL tables.

export const MAX_NOTES = 20;
export const MAX_NOTE_CHARS = 200;
export const MAX_FOLLOW_UPS = 5;

/** The shift report workflow's six steps, in order (shared with the panel). */
export const REPORT_STEPS = [
  { id: "collect-oee", label: "Collect OEE" },
  { id: "wear-trends", label: "Wear trends" },
  { id: "downtime", label: "Downtime" },
  { id: "narrative", label: "Narrative" },
  { id: "save-report", label: "Save report" },
  { id: "schedule-follow-up", label: "Schedule follow-up" },
] as const;

export type ReportStepId = (typeof REPORT_STEPS)[number]["id"];

export interface Note {
  id: string;
  text: string;
  device_id: string | null;
  at: number;
}

export interface ReportSummary {
  id: string;
  shift_key: string;
  created_at: number;
  oee: number | null;
  narrative_source: "llm" | "template";
}

/** `step` is the last step that finished ("queued" before the first one);
 *  the panel shows the one after it as running, or as failed on "error". */
export interface ActiveReport {
  instanceId: string;
  step: ReportStepId | "queued";
  status: "running" | "complete" | "error";
  /** 0 to 100. */
  percent: number;
  message: string;
}

export interface FollowUp {
  id: string;
  /** Wall-clock milliseconds at which the reminder fires. */
  at: number;
  message: string;
}

export interface FactoryState {
  notes: Note[];
  /** Bumped when a classification changes, so clients refetch the snapshot. */
  overlayVersion: number;
  reports: ReportSummary[];
  activeReport: ActiveReport | null;
  followUps: FollowUp[];
  lastActiveAt: number;
}

export function initialState(now: number): FactoryState {
  return {
    notes: [],
    overlayVersion: 0,
    reports: [],
    activeReport: null,
    followUps: [],
    lastActiveAt: now,
  };
}

export type StepStatus = "pending" | "running" | "complete" | "error";

/** The six steps with their status for the panel: those up to `step` are
 *  done, the next is running (or failed when the report errored). */
export function stepStatuses(
  active: ActiveReport | null,
): { id: ReportStepId; label: string; status: StepStatus }[] {
  const done = active
    ? REPORT_STEPS.findIndex((s) => s.id === active.step) + 1
    : 0;
  return REPORT_STEPS.map((s, i) => ({
    id: s.id,
    label: s.label,
    status:
      i < done
        ? "complete"
        : i === done && active
          ? active.status === "error"
            ? "error"
            : "running"
          : "pending",
  }));
}
