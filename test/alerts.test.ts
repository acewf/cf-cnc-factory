import { describe, expect, it } from "vitest";
import { FACTORY, FACTORY_NOW } from "../src/data";
import { activeAlerts } from "../src/domain/alerts";
import { listStops } from "../src/domain/stops";

describe("alerts", () => {
  it("raises exactly the four warn alerts", () => {
    const a = activeAlerts(FACTORY, [], FACTORY_NOW);
    expect(a.map((x) => x.severity)).toEqual(["warn", "warn", "warn", "warn"]);
    expect(a.map((x) => x.source).sort()).toEqual([
      "cnc-02/tool_life/3",
      "cnc-04/tool_life/2",
      "cnc-04/unclassified_stop",
      "cnc-05/oot/5002/1",
    ]);
    expect(
      a.find((x) => x.source === "cnc-04/unclassified_stop")!.message,
    ).toContain("38 min");
  });
  it("clears the open-stop alert when the session classifies it", () => {
    const open = listStops(FACTORY, [], "current_shift", { deviceId: "cnc-04" })
      .stops[0];
    expect(open.ended_at).toBeNull();
    const a = activeAlerts(
      FACTORY,
      [
        {
          device_id: "cnc-04",
          start_event_id: open.start_event_id,
          reason_code: "no_operator",
          note: null,
        },
      ],
      FACTORY_NOW,
    );
    expect(a.map((x) => x.source)).not.toContain("cnc-04/unclassified_stop");
  });
});
