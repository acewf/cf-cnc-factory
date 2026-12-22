import { describe, expect, it } from "vitest";
import { FACTORY } from "../src/data";
import { factoryLosses } from "../src/domain/losses";
import { explainStop, listStops, suggestReason } from "../src/domain/stops";
import type { Overlay } from "../src/domain/types";

describe("stops", () => {
  const list = listStops(FACTORY, [], "previous_shift");
  const first = list.stops[0];
  it("sorts by planned seconds and finds the alarm stop first", () => {
    const all = listStops(FACTORY, [], "previous_shift", { limit: 10 }).stops;
    expect(all.map((s) => s.planned_s)).toEqual(
      [...all.map((s) => s.planned_s)].sort((a, b) => b - a),
    );
    expect(first.device_id).toBe("cnc-03");
    expect(first.started_local).toBe("Wed 16 Dec 06:52");
    expect(first.ended_local).toBe("Wed 16 Dec 07:44");
    expect(first.duration_s).toBe(52 * 60);
    expect(first.states).toEqual({ alarm: 3120 });
    expect(first.alarms[0].code).toBe(2051);
    expect(first.reason).toBeNull();
  });
  it("reports cnc-04's no-data span apart from the stops", () => {
    expect(list.stops.some((s) => s.device_id === "cnc-04")).toBe(false);
    const span = list.no_data_spans.find((s) => s.device_id === "cnc-04")!;
    expect(span.start_local).toBe("Wed 16 Dec 12:15");
    expect(span.end_local).toBe("Wed 16 Dec 13:05");
    expect(span.planned_s).toBe(3000);
  });
  it("explains the stop from its history", () => {
    const e = explainStop(FACTORY, [], "cnc-03", first.start_event_id)!;
    expect(
      e.same_alarm_history.map((h) => [h.started_local, h.duration_min]),
    ).toEqual([
      ["Wed 9 Dec 16:10", 14],
      ["Mon 14 Dec 09:05", 18],
    ]);
    expect(e.total_min_with_this_alarm).toBe(84);
    expect(e.suggested_reason).toBe("breakdown.cnc_alarm");
  });
  it("suggests setup before a program change", () => {
    const c5 = listStops(FACTORY, [], "previous_shift", { deviceId: "cnc-05" })
      .stops[0];
    expect(suggestReason(c5, [])).toBe("setup");
  });
  it("classifies in one session only", () => {
    const overlay: Overlay = [
      {
        device_id: "cnc-03",
        start_event_id: first.start_event_id,
        reason_code: "breakdown.cnc_alarm",
        note: null,
      },
    ];
    const a = factoryLosses(FACTORY, overlay, "previous_shift");
    expect(Math.round(a.unclassified_s)).toBe(3780);
    expect(Math.round(a.unplanned_stops_s)).toBe(4440);
    const b = factoryLosses(FACTORY, [], "previous_shift");
    expect(Math.round(b.unclassified_s)).toBe(6900);
    expect(Math.round(b.unplanned_stops_s)).toBe(1320);
  });
});
