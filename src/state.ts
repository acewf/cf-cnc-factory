// The agent's synced state. Kept small because every change is broadcast to the
// session's clients. Classifications and full reports live in SQL tables.

export const MAX_NOTES = 20;
export const MAX_NOTE_CHARS = 200;
export const MAX_FOLLOW_UPS = 5;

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

export interface ActiveReport {
  instanceId: string;
  step: string;
  status: "running" | "complete" | "error";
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
