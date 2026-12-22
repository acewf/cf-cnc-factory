import { describe, expect, it } from "vitest";
import { FACTORY, FACTORY_NOW } from "../src/data";
import {
  addPlannedTime,
  currentShift,
  occurrences,
  plannedWindows,
  PeriodError,
  previousShift,
  resolvePeriod,
} from "../src/domain/calendar";
import { formatLocal, isoLocal, zonedToUtc } from "../src/domain/time";
import type { Plant } from "../src/domain/types";

const plant = FACTORY.plant;

describe("calendar", () => {
  it("keys occurrences and finds the previous and current shift", () => {
    expect(previousShift(plant, FACTORY_NOW)?.shift_key).toBe(
      "Early|2026-12-16",
    );
    expect(currentShift(plant, FACTORY_NOW)?.shift_key).toBe("Late|2026-12-16");
    expect(
      currentShift(plant, zonedToUtc(2026, 12, 16, 23, 0, plant.timezone)),
    ).toBeNull();
  });
  it("resolves periods in the plant zone", () => {
    const week = resolvePeriod(plant, "last_7_days", FACTORY_NOW);
    expect(isoLocal(week.from, plant.timezone)).toBe(
      "2026-12-10T00:00:00-06:00",
    );
    expect(new Date(week.from * 1000).toISOString()).toBe(
      "2026-12-10T06:00:00.000Z",
    );
    const today = resolvePeriod(plant, "today", FACTORY_NOW);
    expect(formatLocal(today.from, plant.timezone)).toBe("Wed 16 Dec 00:00");
    expect(resolvePeriod(plant, { date: "2026-12-15" }, FACTORY_NOW).to).toBe(
      zonedToUtc(2026, 12, 16, 0, 0, plant.timezone),
    );
  });
  it("clips to the data start and flags it", () => {
    const late = {
      ...plant,
      data_start: zonedToUtc(2026, 12, 12, 0, 0, plant.timezone),
    };
    const r = resolvePeriod(late, "last_7_days", FACTORY_NOW);
    expect(r.from).toBe(late.data_start);
    expect(r.pre_event_stream).toBe(true);
    expect(
      resolvePeriod(plant, "last_7_days", FACTORY_NOW).pre_event_stream,
    ).toBeUndefined();
  });
  it("errors when no shift runs", () => {
    const night = zonedToUtc(2026, 12, 16, 23, 0, plant.timezone);
    expect(() => resolvePeriod(plant, "current_shift", night)).toThrow(
      PeriodError,
    );
  });
  it("removes breaks from the windows", () => {
    const from = zonedToUtc(2026, 12, 16, 6, 0, plant.timezone);
    const wins = plannedWindows(plant, from, from + 8 * 3600).filter(
      (w) => w.shift_key === "Early|2026-12-16",
    );
    expect(wins.map((w) => w.end - w.start)).toEqual([4 * 3600, 3.5 * 3600]);
  });
  it("cuts planned windows at the clock", () => {
    const wins = plannedWindows(plant, FACTORY_NOW - 3600, FACTORY_NOW + 3600);
    expect(wins.at(-1)!.end).toBe(FACTORY_NOW);
  });
  it("adds planned time across the 18:00 break", () => {
    // 15:00 + 4 h of planned time: 15-18, break to 18:30, then 1 h
    const t = addPlannedTime(plant, FACTORY_NOW, 4 * 3600);
    expect(formatLocal(t, plant.timezone)).toBe("Wed 16 Dec 19:30");
    const next = addPlannedTime(plant, FACTORY_NOW, 7 * 3600);
    expect(formatLocal(next, plant.timezone)).toBe("Thu 17 Dec 06:30");
  });
  it("handles the 2027-03-14 clock change in America/Chicago", () => {
    const made: Plant = {
      ...plant,
      shifts: [
        {
          name: "Night",
          days: [0, 1, 2, 3, 4, 5, 6],
          start: "22:00",
          end: "06:00",
          breaks: [],
        },
      ],
    };
    // Sat 13 Mar 22:00 CST to Sun 14 Mar 06:00 CDT is 7 elapsed hours
    const occ = occurrences(
      made,
      zonedToUtc(2027, 3, 13, 12, 0, made.timezone),
      zonedToUtc(2027, 3, 14, 12, 0, made.timezone),
    ).find((o) => o.date === "2027-03-13")!;
    expect(occ.end - occ.start).toBe(7 * 3600);
    expect(zonedToUtc(2027, 3, 15, 0, 0, made.timezone)).toBe(
      Date.UTC(2027, 2, 15, 5) / 1000,
    );
    expect(zonedToUtc(2027, 3, 13, 0, 0, made.timezone)).toBe(
      Date.UTC(2027, 2, 13, 6) / 1000,
    );
  });
});
