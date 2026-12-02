import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { schoolSafety } from "../../scripts/lib/schoolSafety.ts";
import { LAB_KEY_LENGTH, LAB_KEY_WORDS, labKeyToWords, wordsToLabKey } from "./labKeyWords.ts";

describe("lab key word list", () => {
  it("has exactly 1,024 different words", () => {
    expect(LAB_KEY_WORDS).toHaveLength(1024);
    expect(new Set(LAB_KEY_WORDS).size).toBe(1024);
  });

  it("uses only A-Z, 3 to 6 letters", () => {
    expect(LAB_KEY_WORDS.filter((w) => !/^[A-Z]{3,6}$/.test(w))).toEqual([]);
  });

  it("never shares the first four letters between two words", () => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const w of LAB_KEY_WORDS) {
      const prefix = w.slice(0, 4);
      const other = seen.get(prefix);
      if (other) clashes.push(`${other}/${w}`);
      seen.set(prefix, w);
    }
    expect(clashes).toEqual([]);
  });

  it("has no word next to its plural", () => {
    const words = new Set(LAB_KEY_WORDS);
    expect(LAB_KEY_WORDS.filter((w) => words.has(`${w}S`) || words.has(`${w}ES`))).toEqual([]);
  });

  it("passes the school safety filter", () => {
    const denied = LAB_KEY_WORDS.map((w) => ({ w, verdict: schoolSafety(w) }))
      .filter((x) => !x.verdict.ok)
      .map((x) => `${x.w} (${x.verdict.category})`);
    expect(denied).toEqual([]);
  });

  it("never starts with, and never contains, the rude words a classroom would spot", () => {
    const starts = ["ASS", "BUTT", "BUM", "TIT", "COCK", "POO", "PEE", "WEE", "HELL", "DAM", "SEX", "STRIP", "CRAP", "FART", "DICK", "HOE"];
    const inside = ["ASS", "TIT", "BUM", "POO", "RAPE", "ANAL", "COON", "SPIC", "KILL", "DEAD", "BOMB", "DRUG", "GUN", "DIE", "JEW"];
    expect(LAB_KEY_WORDS.filter((w) => starts.some((s) => w.startsWith(s)) || inside.some((s) => w.includes(s)))).toEqual([]);
  });

  it("is sorted, and frozen: a key is four positions in this list, so a changed list changes issued keys", () => {
    expect([...LAB_KEY_WORDS].sort()).toEqual(LAB_KEY_WORDS);
    // If this fails, the list was edited. Do not update the hash unless no key has been issued
    // yet, or the change keeps every position's word (see the header of labKeyWords.ts).
    expect(createHash("sha256").update(LAB_KEY_WORDS.join(" ")).digest("hex")).toBe(
      "3824d39ac05dcdbfef17f969c70477d987de1c3d5a56f1ae4cdc302fac346a8e",
    );
  });
});

describe("lab key encoding", () => {
  const first = LAB_KEY_WORDS[0]!;
  const last = LAB_KEY_WORDS[1023]!;

  it("spells a key as four words, most significant first", () => {
    expect(labKeyToWords(0)).toEqual([first, first, first, first]);
    expect(labKeyToWords(1)).toEqual([first, first, first, LAB_KEY_WORDS[1]]);
    expect(labKeyToWords(1024)).toEqual([first, first, LAB_KEY_WORDS[1], first]);
    expect(labKeyToWords(2 ** 30)).toEqual([LAB_KEY_WORDS[1], first, first, first]);
    expect(labKeyToWords(2 ** 40 - 1)).toEqual([last, last, last, last]);
    expect(labKeyToWords(123_456_789_012)).toHaveLength(LAB_KEY_LENGTH);
  });

  it("round-trips every bit of the 40", () => {
    const keys = [0, 1, 1023, 1024, 2 ** 20 + 7, 2 ** 31, 2 ** 32 + 1, 2 ** 39, 987_654_321_098, 2 ** 40 - 1];
    for (let bit = 0; bit < 40; bit++) keys.push(2 ** bit);
    for (const key of keys) expect(wordsToLabKey(labKeyToWords(key))).toBe(key);
  });

  it("refuses numbers that are not a 40-bit key", () => {
    for (const bad of [-1, 2 ** 40, 1.5, Number.NaN]) expect(() => labKeyToWords(bad)).toThrow(RangeError);
  });

  it("reads messy typing: any case, extra spaces, commas, one string or four", () => {
    const words = labKeyToWords(424_242_424_242);
    const key = wordsToLabKey(words);
    expect(wordsToLabKey(words.map((w) => w.toLowerCase()))).toBe(key);
    expect(wordsToLabKey(`  ${words.join("   ").toLowerCase()} \n`)).toBe(key);
    expect(wordsToLabKey(words.join(", "))).toBe(key);
    expect(wordsToLabKey([` ${words[0]} `, `${words[1]} ${words[2]}`, words[3]!.toLowerCase()])).toBe(key);
    // The example the game shows is a real key.
    expect(wordsToLabKey("Comet Otter Lava Moon")).not.toBeNull();
  });

  it("gives null for anything that is not four list words", () => {
    const [a, b, c, d] = labKeyToWords(5_000_000) as [string, string, string, string];
    expect(wordsToLabKey([a, b, c])).toBeNull();
    expect(wordsToLabKey([a, b, c, d, a])).toBeNull();
    expect(wordsToLabKey([a, b, c, "XYZZY"])).toBeNull();
    expect(wordsToLabKey([a, b, c, `${d}S`])).toBeNull();
    expect(wordsToLabKey([a, b, c, d.slice(0, -1)])).toBeNull();
    expect(wordsToLabKey("")).toBeNull();
    expect(wordsToLabKey([])).toBeNull();
    expect(wordsToLabKey("1 2 3 4")).toBeNull();
  });
});
