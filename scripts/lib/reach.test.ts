import { describe, expect, it } from "vitest";
import { REACH_FLOOR } from "./challengeModel.ts";
import { computeReach, MAX_WINDOW_SHARE, reachOf, windowShare, type ReachInputs } from "./reach.ts";

describe("computeReach", () => {
  const base: ReachInputs = {
    asOf: "2026-11-23T00:00:00.000Z",
    cohortN: 100,
    owners: new Map([
      ["a", 50],
      ["b", 10],
      ["c", 300],
      ["d", 0],
    ]),
    // 1,000 cohort discoveries; 250 of them on 2026-11-20 00:00-11:59 UTC.
    hourly: new Map([
      ["2026-11-20T00", 100],
      ["2026-11-20T11", 150],
      ["2026-11-21T12", 50], // 36 h after 11-20 00:00: outside the window
      ["2026-11-18T05", 700],
    ]),
    windows: new Map([["b", ["2026-11-20"]]]),
  };

  it("divides owners by the cohort, floors and caps", () => {
    const r = computeReach(base);
    expect(r.reach.get("a")).toBeCloseTo(0.5, 12);
    expect(r.reach.get("c")).toBe(1); // capped
    expect(r.reach.has("d")).toBe(false); // no owners: floor on lookup
    expect(reachOf(r.reach, "d")).toBe(REACH_FLOOR);
    expect(reachOf(r.reach, "zzz")).toBe(REACH_FLOOR);
    expect([r.asOf, r.cohortN]).toEqual(["2026-11-23T00:00:00.000Z", 100]);
  });

  it("shrinks the denominator by the share of discoveries inside the target windows", () => {
    expect(windowShare(["2026-11-20"], base.hourly, 1000)).toBeCloseTo(0.25, 12);
    expect(windowShare(["2026-11-20", "2026-11-20"], base.hourly, 1000)).toBeCloseTo(0.25, 12); // a day counts once
    const r = computeReach(base);
    expect(r.reach.get("b")).toBeCloseTo(10 / (100 * 0.75), 12);
  });

  it("caps the window share at 0.9", () => {
    const h = new Map([
      ["2026-11-20T03", 1000],
      ["2026-11-01T00", 10],
    ]);
    expect(windowShare(["2026-11-20"], h, 1010)).toBe(MAX_WINDOW_SHARE);
  });

  it("handles an empty cohort", () => {
    const r = computeReach({ ...base, cohortN: 0 });
    expect(r.reach.size).toBe(0);
  });
});
