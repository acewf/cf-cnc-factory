import { describe, expect, it } from "vitest";
import { FACTORY } from "../src/data";
import {
  addNote,
  canAddFollowUp,
  checkClassification,
  removeNote,
  withClassification,
} from "../src/session";
import { MAX_FOLLOW_UPS, MAX_NOTE_CHARS, MAX_NOTES } from "../src/state";

describe("notes", () => {
  it("keeps at most 20 notes, newest last, each at most 200 characters", () => {
    let notes = addNote([], {
      id: "x",
      text: "y".repeat(500),
      device_id: null,
      at: 1,
    });
    expect(notes[0].text).toHaveLength(MAX_NOTE_CHARS);
    notes = [];
    for (let i = 0; i < 25; i++) {
      notes = addNote(notes, {
        id: String(i),
        text: `note ${i}`,
        device_id: null,
        at: i,
      });
    }
    expect(notes).toHaveLength(MAX_NOTES);
    expect(notes[0].id).toBe("5");
    expect(notes[19].id).toBe("24");
  });
  it("removes one note by id", () => {
    const notes = addNote(
      addNote([], { id: "a", text: "one", device_id: null, at: 1 }),
      { id: "b", text: "two", device_id: "cnc-02", at: 2 },
    );
    expect(removeNote(notes, "a").map((n) => n.id)).toEqual(["b"]);
    expect(removeNote(notes, "zzz")).toHaveLength(2);
  });
});

describe("classifications", () => {
  const stop = { device_id: "cnc-03" as const, stop_id: 0 };
  it("rejects an unknown reason and an unknown stop", () => {
    expect(
      checkClassification(FACTORY, [], { ...stop, reason_code: "breakdown" }),
    ).toEqual({ ok: false, error: "unknown_reason" });
    expect(
      checkClassification(FACTORY, [], { ...stop, reason_code: "setup" }),
    ).toEqual({ ok: false, error: "unknown_stop" });
  });
  it("replaces the session's entry for the same stop", () => {
    const row = {
      device_id: "cnc-03" as const,
      start_event_id: 7,
      reason_code: "setup",
      note: null,
    };
    const next = withClassification(withClassification([], row), {
      ...row,
      reason_code: "material",
    });
    expect(next).toHaveLength(1);
    expect(next[0].reason_code).toBe("material");
  });
});

describe("follow-ups", () => {
  it("allows up to the limit", () => {
    const f = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: String(i),
        at: 0,
        message: "m",
      }));
    expect(canAddFollowUp(f(MAX_FOLLOW_UPS - 1))).toBe(true);
    expect(canAddFollowUp(f(MAX_FOLLOW_UPS))).toBe(false);
  });
});
