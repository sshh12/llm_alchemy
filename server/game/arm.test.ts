import { describe, expect, it } from "vitest";
import { ASK_ARMS } from "../../src/shared/api.ts";
import { ASK, AVOID_DRAW, KEEP_DOOR, NEVER_EMPTY, NIGHT_JAR, SAVE_LAB, armOf, drawArm, variantOf } from "./arm.ts";

/** A public id whose hex digit at 0-based index 30 is `d`, every other digit `rest`. */
const idWith = (d: string, rest = "0") => {
  const id = `${rest.repeat(8)}-${rest.repeat(4)}-4${rest.repeat(3)}-8${rest.repeat(3)}-${rest.repeat(12)}`;
  return id.slice(0, 30) + d + id.slice(31);
};

describe("armOf", () => {
  it("ships switched off, on the digit at index 30 (off for everyone from 2026-12-19)", () => {
    expect(NEVER_EMPTY).toEqual({ enabled: false, digit: 30 });
  });

  it("not saved ships switched on, on the digit at index 28, a different one from never empty-handed's", () => {
    expect(SAVE_LAB).toEqual({ enabled: true, digit: 28 });
    expect(SAVE_LAB.digit).not.toBe(NEVER_EMPTY.digit);
  });

  it("the digit at index 28 is the fifth of the last group, read on its own", () => {
    const fifth = "00000000-0000-4000-8000-000010000000";
    expect(fifth.charAt(SAVE_LAB.digit)).toBe("1");
    expect(armOf(fifth, SAVE_LAB.digit)).toBe("treatment");
    expect(armOf(fifth, NEVER_EMPTY.digit)).toBe("control");
    expect(armOf(idWith("1"), SAVE_LAB.digit)).toBe("control"); // odd at index 30 only
    const arms = [..."0123456789abcdef"].map((d) => armOf(fifth.slice(0, 28) + d + fifth.slice(29), SAVE_LAB.digit));
    expect(arms).toEqual(Array.from({ length: 16 }, (_, i) => (i % 2 ? "treatment" : "control")));
  });

  it("the Night Jar ships switched on, on the digit at index 33, a different one from the other two", () => {
    expect(NIGHT_JAR).toEqual({ enabled: true, digit: 33 });
    expect(new Set([NIGHT_JAR.digit, SAVE_LAB.digit, NEVER_EMPTY.digit]).size).toBe(3);
  });

  it("the digit at index 33 is the tenth of the last group, read on its own", () => {
    const tenth = "00000000-0000-4000-8000-000000000100";
    expect(tenth.charAt(NIGHT_JAR.digit)).toBe("1");
    expect(armOf(tenth, NIGHT_JAR.digit)).toBe("treatment");
    expect(armOf(tenth, SAVE_LAB.digit)).toBe("control");
    expect(armOf(tenth, NEVER_EMPTY.digit)).toBe("control");
    // Odd at the other experiments' digits only: control for the jar.
    expect(armOf("00000000-0000-4000-8000-000010100000", NIGHT_JAR.digit)).toBe("control");
    const arms = [..."0123456789abcdef"].map((d) => armOf(tenth.slice(0, 33) + d + tenth.slice(34), NIGHT_JAR.digit));
    expect(arms).toEqual(Array.from({ length: 16 }, (_, i) => (i % 2 ? "treatment" : "control")));
    // In SQL the same digit is substr(public_id::STRING, 34, 1): SQL counts from 1.
    expect(tenth.substring(33, 34)).toBe(tenth.charAt(NIGHT_JAR.digit));
  });

  it("keep ships switched on, on the digit at index 31, apart from the other three and from the UUID's fixed places", () => {
    expect(KEEP_DOOR).toEqual({ enabled: true, digit: 31 });
    expect(new Set([KEEP_DOOR.digit, NIGHT_JAR.digit, SAVE_LAB.digit, NEVER_EMPTY.digit]).size).toBe(4);
    // Hyphens (8, 13, 18, 23) and the version digit (14) are the same in every id.
    expect([8, 13, 14, 18, 23]).not.toContain(KEEP_DOOR.digit);
  });

  it("the digit at index 31 is the eighth of the last group, read on its own", () => {
    const eighth = "00000000-0000-4000-8000-000000010000";
    expect(eighth.charAt(KEEP_DOOR.digit)).toBe("1");
    expect(armOf(eighth, KEEP_DOOR.digit)).toBe("treatment");
    for (const other of [NIGHT_JAR, SAVE_LAB, NEVER_EMPTY]) expect(armOf(eighth, other.digit)).toBe("control");
    // Odd at the other experiments' digits (28, 30, 33) only: control for keep.
    expect(armOf("00000000-0000-4000-8000-000010100100", KEEP_DOOR.digit)).toBe("control");
    const arms = [..."0123456789abcdef"].map((d) => armOf(eighth.slice(0, 31) + d + eighth.slice(32), KEEP_DOOR.digit));
    expect(arms).toEqual(Array.from({ length: 16 }, (_, i) => (i % 2 ? "treatment" : "control")));
    // In SQL the same digit is substr(public_id::STRING, 32, 1): SQL counts from 1.
    expect(eighth.substring(31, 32)).toBe(eighth.charAt(KEEP_DOOR.digit));
  });

  it("splits keep about evenly too, and apart from the other three", () => {
    const ids = Array.from({ length: 4_000 }, () => crypto.randomUUID());
    const keep = ids.filter((id) => armOf(id, KEEP_DOOR.digit) === "treatment");
    expect(keep.length).toBeGreaterThan(1_800); // 2,000 expected, SD 32
    expect(keep.length).toBeLessThan(2_200);
    for (const other of [NIGHT_JAR, SAVE_LAB, NEVER_EMPTY]) {
      const both = keep.filter((id) => armOf(id, other.digit) === "treatment").length;
      expect(both).toBeGreaterThan(850); // 1,000 expected, SD 27
      expect(both).toBeLessThan(1_150);
    }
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

  it("splits not saved about evenly too, and apart from never empty-handed", () => {
    const ids = Array.from({ length: 4_000 }, () => crypto.randomUUID());
    const saved = ids.filter((id) => armOf(id, SAVE_LAB.digit) === "treatment");
    expect(saved.length).toBeGreaterThan(1_800); // 2,000 expected, SD 32
    expect(saved.length).toBeLessThan(2_200);
    // Half of one experiment's treatment arm is in the other's: neither can pass for the other.
    const both = saved.filter((id) => armOf(id, NEVER_EMPTY.digit) === "treatment").length;
    expect(both).toBeGreaterThan(850); // 1,000 expected, SD 27
    expect(both).toBeLessThan(1_150);
  });

  it("splits the Night Jar about evenly too, and apart from the other two", () => {
    const ids = Array.from({ length: 4_000 }, () => crypto.randomUUID());
    const jar = ids.filter((id) => armOf(id, NIGHT_JAR.digit) === "treatment");
    expect(jar.length).toBeGreaterThan(1_800); // 2,000 expected, SD 32
    expect(jar.length).toBeLessThan(2_200);
    for (const other of [SAVE_LAB, NEVER_EMPTY]) {
      const both = jar.filter((id) => armOf(id, other.digit) === "treatment").length;
      expect(both).toBeGreaterThan(850); // 1,000 expected, SD 27
      expect(both).toBeLessThan(1_150);
    }
  });
});

describe("the Ask (variantOf)", () => {
  /** A public id whose hex digit at index 29 (the sixth of the last group) is `d`, every other digit 0. */
  const sixth = (d: string) => `00000000-0000-4000-8000-00000${d}000000`;

  it("ask ships switched on, with wording d for everyone, its digit 29 kept for a later draw", () => {
    expect(ASK).toEqual({ enabled: true, digit: 29, wording: "d" });
    // The hyphens (8, 13, 18, 23), the version digit (14), the variant digit (19: only 8 to b in
    // gen_random_uuid ids) and the other experiments' digits (28, 30 reserved until 2027-01-16, 31, 33).
    expect([8, 13, 14, 18, 19, 23, 28, 30, 31, 33]).not.toContain(ASK.digit);
    for (const other of [SAVE_LAB, NEVER_EMPTY, NIGHT_JAR, KEEP_DOOR]) expect(other.digit).not.toBe(ASK.digit);
    expect(sixth("1").charAt(ASK.digit)).toBe("1");
    // In SQL the same digit is substr(public_id::STRING, 30, 1): SQL counts from 1.
    expect(sixth("1").substring(29, 30)).toBe("1");
  });

  it("maps the 16 hex values mod 4: 0,4,8,c to a; 1,5,9,d to b; 2,6,a,e to c; 3,7,b,f to d", () => {
    const arms = [..."0123456789abcdef"].map((d) => variantOf(sixth(d), ASK.digit, ASK_ARMS));
    expect(arms).toEqual(["a", "b", "c", "d", "a", "b", "c", "d", "a", "b", "c", "d", "a", "b", "c", "d"]);
    expect(variantOf(sixth("C"), ASK.digit, ASK_ARMS)).toBe("a"); // upper case reads the same
  });

  it("is null for an id with no hex digit there, and reads only its own digit", () => {
    expect(variantOf("00000000-0000-4000-8000-000000000000", 8, ASK_ARMS)).toBeNull(); // a hyphen
    expect(variantOf("pub-77", ASK.digit, ASK_ARMS)).toBeNull();
    expect(variantOf("", ASK.digit, ASK_ARMS)).toBeNull();
    expect(variantOf(sixth("z"), ASK.digit, ASK_ARMS)).toBeNull();
    // Every other digit 7 (or f): only the one at 29 decides.
    expect(variantOf("77777777-7777-4777-8777-77777277777f", ASK.digit, ASK_ARMS)).toBe("c");
    expect(variantOf("ffffffff-ffff-4fff-bfff-fffff0ffffff", ASK.digit, ASK_ARMS)).toBe("a");
    expect(variantOf(sixth("5"), ASK.digit, [] as string[])).toBeNull();
  });

  it("splits random ids about a quarter each, apart from the other experiments", () => {
    const ids = Array.from({ length: 4_000 }, () => crypto.randomUUID());
    for (const arm of ASK_ARMS) {
      const inArm = ids.filter((id) => variantOf(id, ASK.digit, ASK_ARMS) === arm);
      expect(inArm.length).toBeGreaterThan(850); // 1,000 expected, SD 27
      expect(inArm.length).toBeLessThan(1_150);
      for (const other of [SAVE_LAB, KEEP_DOOR, NIGHT_JAR]) {
        const both = inArm.filter((id) => armOf(id, other.digit) === "treatment").length;
        expect(both).toBeGreaterThan(380); // 500 expected, SD 19
        expect(both).toBeLessThan(620);
      }
    }
  });
});

describe("the avoid-list draw", () => {
  it("ships settled off (12-21: retries -43%, but twice the brand-new elements), and takes no digit of the public id", () => {
    expect(AVOID_DRAW).toEqual({ enabled: false, share: 0.5 });
    expect(AVOID_DRAW).not.toHaveProperty("digit");
  });

  it("puts a call in treatment exactly when the draw falls under the share", () => {
    expect(drawArm(0.5, () => 0)).toBe("treatment");
    expect(drawArm(0.5, () => 0.4999)).toBe("treatment");
    expect(drawArm(0.5, () => 0.5)).toBe("control");
    expect(drawArm(0.5, () => 0.9999)).toBe("control");
    expect(drawArm(0, () => 0)).toBe("control");
    expect(drawArm(1, () => 0.9999)).toBe("treatment");
  });

  it("draws afresh for each call, about half and half with Math.random", () => {
    const arms = Array.from({ length: 4_000 }, () => drawArm(AVOID_DRAW.share));
    const treated = arms.filter((a) => a === "treatment").length;
    expect(treated).toBeGreaterThan(1_800); // 2,000 expected; 1,800 is over six standard deviations away
    expect(treated).toBeLessThan(2_200);
  });
});
