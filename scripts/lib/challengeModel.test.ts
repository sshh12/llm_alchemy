import { describe, expect, it } from "vitest";
import { BAND_FLOOR, BANDS, dayType, logit, namedHoliday, REACH_FLOOR, sigmoid, tierScore } from "./challengeModel.ts";

describe("tierScore (frozen coefficients)", () => {
  it("keeps its spot values to 4 decimals", () => {
    expect(tierScore("easy", 1, 1)).toBeCloseTo(0.574, 4);
    expect(tierScore("easy", 0.553, 2)).toBeCloseTo(0.4454, 4); // Fog
    expect(tierScore("hard", 0.1, 3)).toBeCloseTo(0.1064, 4);
    expect(tierScore("expert", REACH_FLOOR, 6)).toBeCloseTo(0.01609, 5);
  });

  it("floors reach, clips steps and treats unknown steps as the clip", () => {
    expect(tierScore("hard", 0, 3)).toBe(tierScore("hard", REACH_FLOOR, 3));
    expect(tierScore("hard", 2, 3)).toBe(tierScore("hard", 1, 3));
    expect(tierScore("expert", 0.01, 99)).toBe(tierScore("expert", 0.01, 40));
    expect(tierScore("expert", 0.01, Number.POSITIVE_INFINITY)).toBe(tierScore("expert", 0.01, 40));
    expect(tierScore("easy", 0.5, 0)).toBe(tierScore("easy", 0.5, 1));
  });

  it("gives the reach needed to enter the school bands", () => {
    // hard at 0.07: 3.2% reach at 3 steps; expert at 0.03: 1.3% reach at 6 steps.
    expect(tierScore("hard", 0.032, 3)).toBeGreaterThan(0.069);
    expect(tierScore("hard", 0.032, 3)).toBeLessThan(0.071);
    expect(tierScore("expert", 0.013, 6)).toBeCloseTo(0.03, 3);
    expect(sigmoid(logit(0.3))).toBeCloseTo(0.3, 12);
  });

  it("bands are disjoint in tier order, so score-order holds by construction", () => {
    for (const dt of ["school", "mon", "off"] as const) {
      const b = BANDS[dt];
      expect(BAND_FLOOR[dt].easy).toBeGreaterThan(b.hard.hi);
      expect(b.hard.lo).toBeGreaterThanOrEqual(b.expert.hi);
      expect(BAND_FLOOR[dt].easy).toBeLessThanOrEqual(b.easy.lo);
    }
  });
});

describe("dayType (US classroom calendar)", () => {
  it("matches the calendar table", () => {
    const table: [string, string][] = [
      ["2026-11-26", "off"], // Thanksgiving
      ["2026-11-25", "off"], // Thanksgiving Wednesday
      ["2026-11-27", "off"],
      ["2026-11-30", "mon"],
      ["2026-12-01", "school"],
      ["2026-12-22", "school"],
      ["2026-12-23", "off"],
      ["2027-01-01", "off"],
      ["2027-01-04", "mon"],
      ["2027-01-18", "off"], // MLK
      ["2027-02-15", "off"], // Presidents' Day
      ["2027-05-31", "off"], // Memorial Day
      ["2027-06-18", "school"],
      ["2027-06-21", "off"],
      ["2027-08-13", "off"],
      ["2027-08-16", "mon"],
      ["2027-09-06", "off"], // Labor Day
      ["2027-11-24", "off"], // Thanksgiving 2027 is 11-25
      ["2027-11-23", "school"],
      ["2026-11-28", "off"], // Saturday
      ["2026-11-29", "off"], // Sunday
    ];
    for (const [d, t] of table) expect(dayType(d), d).toBe(t);
  });

  it("namedHoliday: Thanksgiving (4th Thursday), Dec 24-25, Jan 1, Jul 4", () => {
    expect(namedHoliday("2026-11-26")).toBe("thanksgiving");
    expect(namedHoliday("2027-11-25")).toBe("thanksgiving");
    expect(namedHoliday("2027-11-26")).toBeNull();
    expect(namedHoliday("2027-12-24")).toBe("christmas");
    expect(namedHoliday("2027-12-25")).toBe("christmas");
    expect(namedHoliday("2028-01-01")).toBe("new-year");
    expect(namedHoliday("2027-07-04")).toBe("july-4");
    expect(namedHoliday("2027-07-05")).toBeNull();
  });
});
