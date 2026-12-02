import { describe, expect, it } from "vitest";
import { NEVER_EMPTY, armOf } from "./arm.ts";

/** A public id whose hex digit at 0-based index 30 is `d`, every other digit `rest`. */
const idWith = (d: string, rest = "0") => {
  const id = `${rest.repeat(8)}-${rest.repeat(4)}-4${rest.repeat(3)}-8${rest.repeat(3)}-${rest.repeat(12)}`;
  return id.slice(0, 30) + d + id.slice(31);
};

describe("armOf", () => {
  it("ships switched off, on the digit at index 30", () => {
    expect(NEVER_EMPTY).toEqual({ enabled: false, digit: 30 });
  });

  it("is treatment exactly when the hex digit at the index is odd", () => {
    const arms = [..."0123456789abcdef"].map((d) => armOf(idWith(d), 30));
    expect(arms).toEqual(Array.from({ length: 16 }, (_, i) => (i % 2 ? "treatment" : "control")));
    expect(armOf(idWith("B"), 30)).toBe("treatment"); // upper case reads the same
  });

  it("reads only that digit: the seventh of the last group", () => {
    expect(idWith("1")).toBe("00000000-0000-4000-8000-000000100000");
    expect(armOf(idWith("0", "f"), 30)).toBe("control"); // every other digit odd
    expect(armOf(idWith("1", "e"), 30)).toBe("treatment"); // every other digit even
    expect(armOf("00000000-0000-4000-8000-000000100000", 31)).toBe("control");
    expect(armOf("00000000-0000-4000-8000-000000100000", 35)).toBe("control");
  });

  it("is control for an id with no hex digit there", () => {
    expect(armOf("pub-77", 30)).toBe("control");
    expect(armOf("", 30)).toBe("control");
    expect(armOf("00000000-0000-4000-8000-000000100000", 8)).toBe("control"); // a hyphen
    expect(armOf("00000000-0000-4000-8000-000000z00000", 30)).toBe("control");
  });

  it("splits random ids about evenly", () => {
    const ids = Array.from({ length: 4_000 }, () => crypto.randomUUID());
    const treated = ids.filter((id) => armOf(id, NEVER_EMPTY.digit) === "treatment").length;
    expect(treated).toBeGreaterThan(1_800); // 2,000 expected, SD 32
    expect(treated).toBeLessThan(2_200);
  });
});
