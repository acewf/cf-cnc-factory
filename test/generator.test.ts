import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateFactory, serializeFactory } from "../scripts/generate-factory";
import { FACTORY, FACTORY_NOW } from "../src/data";
import { plannedWindows } from "../src/domain/calendar";

const file = new URL("../src/data/factory.json", import.meta.url);

describe("generator", () => {
  it("is deterministic and equals the committed file", () => {
    expect(generateFactory()).toEqual(JSON.parse(readFileSync(file, "utf8")));
    expect(serializeFactory(generateFactory())).toBe(
      readFileSync(file, "utf8"),
    );
  });
  it("keeps the file under 1.5 MB", () => {
    expect(statSync(file).size).toBeLessThan(1.5 * 1024 * 1024);
  });
  it("covers data start to now with sorted, contiguous intervals", () => {
    for (const d of FACTORY.devices) {
      const ivs = FACTORY.intervals[d.id];
      expect(ivs[0].start).toBe(FACTORY.plant.data_start);
      expect(ivs[ivs.length - 1].end).toBe(FACTORY_NOW);
      ivs.forEach((iv, i) => {
        expect(iv.end).toBeGreaterThan(iv.start);
        if (i) expect(iv.start).toBe(ivs[i - 1].end);
      });
    }
  });
  it("never lets a running interval cross a window edge, midnight or now", () => {
    const plant = FACTORY.plant;
    const wins = plannedWindows(plant, plant.data_start, plant.now);
    for (const d of FACTORY.devices) {
      for (const iv of FACTORY.intervals[d.id]) {
        if (iv.state !== "running") continue;
        const w = wins.find((x) => x.start <= iv.start && iv.start < x.end);
        expect(w, `${d.id} ${iv.start}`).toBeDefined();
        expect(iv.end).toBeLessThanOrEqual(w!.end);
        const day = (t: number) =>
          new Date(t * 1000).toLocaleDateString("en-CA", {
            timeZone: plant.timezone,
          });
        expect(day(iv.start)).toBe(day(iv.end - 1));
      }
    }
  });
  it("holds the scripted events", () => {
    const alarms2051 = FACTORY.intervals["cnc-03"].filter((i) =>
      i.alarm_codes.includes(2051),
    );
    expect(alarms2051).toHaveLength(3);
    expect(FACTORY.tools).toHaveLength(11);
    expect(FACTORY.wear_rows.filter((r) => r.band === "fail")).toHaveLength(1);
    const last = FACTORY.intervals["cnc-04"].at(-1)!;
    expect(last.state).toBe("stopped");
    expect(last.start).toBe(FACTORY_NOW - 38 * 60);
  });
});
