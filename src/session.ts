// Session writes as pure functions: notes, classifications and the follow-up
// limit. The agent persists what they return; tests run them without a Worker.

import { explainStop } from "./domain/stops";
import type {
  Classification,
  DeviceId,
  Factory,
  Overlay,
  ReasonRef,
} from "./domain/types";
import { reasonByCode } from "./data/reasons";
import { LEAF_REASON_CODES } from "./data";
import {
  MAX_FOLLOW_UPS,
  MAX_NOTE_CHARS,
  MAX_NOTES,
  type FollowUp,
  type Note,
} from "./state";

export function addNote(
  notes: readonly Note[],
  input: { id: string; text: string; device_id: string | null; at: number },
): Note[] {
  const text = input.text.trim().slice(0, MAX_NOTE_CHARS);
  return [...notes, { ...input, text }].slice(-MAX_NOTES);
}

export function removeNote(notes: readonly Note[], id: string): Note[] {
  return notes.filter((n) => n.id !== id);
}

export type ClassifyResult =
  | { ok: true; row: Classification; reason: ReasonRef }
  | { ok: false; error: "unknown_stop" | "unknown_reason" };

/** Check a classification against the factory's stops and the leaf reasons. */
export function checkClassification(
  factory: Factory,
  overlay: Overlay,
  input: {
    device_id: DeviceId;
    stop_id: number;
    reason_code: string;
    note?: string | null;
  },
): ClassifyResult {
  if (!LEAF_REASON_CODES.includes(input.reason_code)) {
    return { ok: false, error: "unknown_reason" };
  }
  if (!explainStop(factory, overlay, input.device_id, input.stop_id)) {
    return { ok: false, error: "unknown_stop" };
  }
  const reason = reasonByCode(input.reason_code)!;
  return {
    ok: true,
    row: {
      device_id: input.device_id,
      start_event_id: input.stop_id,
      reason_code: input.reason_code,
      note: input.note ? input.note.slice(0, MAX_NOTE_CHARS) : null,
    },
    reason: {
      code: reason.code,
      label_en: reason.label_en,
      category: reason.category,
    },
  };
}

/** Replace the session's entry for a stop, or add one. */
export function withClassification(
  overlay: Overlay,
  row: Classification,
): Classification[] {
  return [
    ...overlay.filter(
      (c) =>
        !(
          c.device_id === row.device_id &&
          c.start_event_id === row.start_event_id
        ),
    ),
    row,
  ];
}

export function canAddFollowUp(followUps: readonly FollowUp[]): boolean {
  return followUps.length < MAX_FOLLOW_UPS;
}
