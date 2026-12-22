import { describe, expect, it } from "vitest";
import { FACTORY, FACTORY_NOW } from "../src/data";
import { factoryOee } from "../src/domain/oee";
import {
  assembleReport,
  narrativeIsGrounded,
  reportDowntimePart,
  reportFacts,
  reportMarkdown,
  reportOeePart,
  reportWearPart,
  templateNarrative,
} from "../src/domain/report";

const parts = {
  oee: reportOeePart(FACTORY, [], "previous_shift"),
  wear: reportWearPart(FACTORY, FACTORY_NOW),
  downtime: reportDowntimePart(FACTORY, [], "previous_shift"),
};

describe("report", () => {
  it("carries the same figures as factoryOee and survives JSON", () => {
    const r = factoryOee(FACTORY, [], "previous_shift");
    expect(parts.oee.oee).toBe(r.plant!.oee);
    expect(parts.oee.shift_key).toBe("Early|2026-12-16");
    expect(JSON.parse(JSON.stringify(parts))).toEqual(parts);
    expect(parts.wear.due.map((d) => d.device_id)).toEqual([
      "cnc-02",
      "cnc-03",
      "cnc-04",
    ]);
    expect(parts.downtime.stops[0].duration_min).toBe(52);
  });
  it("accepts the template narrative and rejects a made-up figure", () => {
    const text = templateNarrative(parts);
    expect(narrativeIsGrounded(text, parts)).toBe(true);
    expect(JSON.stringify(reportFacts(parts))).not.toContain("83");
    expect(narrativeIsGrounded("OEE was 83% on the shift.", parts)).toBe(false);
    expect(
      narrativeIsGrounded("OEE was 77% against 80%, lowest at Mill 1.", parts),
    ).toBe(true);
  });
  it("reads 1,320 as one thousand three hundred and twenty", () => {
    expect(JSON.stringify(reportFacts(parts))).not.toMatch(/1320|1\.32/);
    expect(narrativeIsGrounded("Stops took 1,320 s.", parts)).toBe(false);
    const withFact = {
      ...parts,
      downtime: {
        ...parts.downtime,
        stops: [{ ...parts.downtime.stops[0], duration_min: 1320 }],
      },
    };
    expect(narrativeIsGrounded("Stops took 1,320 s.", withFact)).toBe(true);
  });
  it("renders the markdown", () => {
    const report = assembleReport(
      parts,
      ["Lathe 2 waits for inserts"],
      templateNarrative(parts),
      "template",
      FACTORY_NOW,
    );
    expect(reportMarkdown(report)).toMatchInlineSnapshot(`
      "# Shift report: Early shift, Wed 16 Dec

      **OEE 77.0%** against a target of 80.0% (below target). Availability 91.2%, performance 84.4%, quality 100.0% (assumed: no inspection camera is linked).

      | Machine | OEE | Availability | Performance |
      |---|---|---|---|
      | Lathe 1 (cnc-01) | 85.9% | 97.3% | 88.2% |
      | Lathe 2 (cnc-02) | 78.4% | 95.1% | 82.4% |
      | Mill 1 (cnc-03) | 63.8% | 82.9% | 76.9% |
      | Mill 2 (cnc-04) | 77.4% | 88.9% | 87.1% |
      | Mill-turn 1 (cnc-05) | 79.3% | 91.6% | 86.7% |

      ## Downtime

      - Unclassified: 115 min
      - Unplanned stops: 22 min
      - Planned stops: 12 min
      - No data: 50 min

      Longest stops:
      - Mill 1 (cnc-03), Wed 16 Dec 06:52, 52 min, alarm: unclassified
      - Mill-turn 1 (cnc-05), Wed 16 Dec 08:10, 38 min, stopped: unclassified
      - Mill 1 (cnc-03), Wed 16 Dec 12:30, 25 min, stopped: unclassified

      ## Tools due

      - Lathe 2 (cnc-02) T03: about 108 parts left, around Wed 16 Dec 20:40 (prewarn)
      - Mill 1 (cnc-03) T05: about 92 parts left, around Thu 17 Dec 06:11 (ok, wearing faster than usual)
      - Mill 2 (cnc-04) T02: about 190 parts left, around Fri 18 Dec 07:42 (prewarn)

      ## Notes

      - Lathe 2 waits for inserts

      ## Summary

      Early shift, Wed 16 Dec: OEE was 77.0% against a target of 80.0%, which is below target (availability 91.2%, performance 84.4%, quality 100.0% assumed). The lowest machine was Mill 1 at 63.8%. The longest stop was Mill 1 from Wed 16 Dec 06:52, 52 min (alarm), still unclassified. Next tool to change: Lathe 2 T03, about 108 parts left, around Wed 16 Dec 20:40.

      _Narrative: template._
      "
    `);
  });
});
