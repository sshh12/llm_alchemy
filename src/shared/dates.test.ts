import { describe, expect, it } from "vitest";
import { isDay } from "./dates.ts";

describe("isDay", () => {
  it("accepts real dates, leap days included", () => {
    expect(isDay("2026-12-07")).toBe(true);
    expect(isDay("2028-02-29")).toBe(true);
  });

  it("rejects dates that do not exist, which the database would refuse", () => {
    for (const s of ["2026-11-31", "2027-02-29", "2028-02-30", "2026-13-01", "2026-00-10"]) expect(isDay(s)).toBe(false);
  });

  it("rejects other shapes", () => {
    for (const s of ["2026-12-7", "12/07/2026", "", null, 20261207]) expect(isDay(s)).toBe(false);
  });
});
