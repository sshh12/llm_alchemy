// How the lab key word boxes read typing, and the Save card's type-back check on top of it.
import { describe, expect, it } from "vitest";
import { LAB_KEY_WORDS } from "../../../shared/labKeyWords.ts";
import { EMPTY_KEY, labKeyReady, MAX_LETTERS, sameLabKey, typedWords } from "./labKeyInput.ts";

const KEY = ["COMET", "OTTER", "LAVA", "MOON"];

describe("typed words", () => {
  it("are capitals, split at anything that is not a letter", () => {
    expect(typedWords("comet")).toEqual(["COMET"]);
    expect(typedWords("  Comet ")).toEqual(["COMET"]);
    expect(typedWords("comet otter, lava\nmoon")).toEqual(KEY);
    expect(typedWords("co-met")).toEqual(["CO", "MET"]);
    expect(typedWords("")).toEqual([]);
    expect(typedWords(" 12 ")).toEqual([]);
  });

  it("are cut to the longest word of the list", () => {
    expect(MAX_LETTERS).toBe(Math.max(...LAB_KEY_WORDS.map((w) => w.length)));
    expect(typedWords("wombatsss")).toEqual(["WOMBAT"]);
  });
});

describe("ready to send", () => {
  it("needs four words of the list once the list is in", () => {
    expect(labKeyReady(KEY, LAB_KEY_WORDS)).toBe(true);
    expect(labKeyReady(["COMET", "OTTER", "LAVA", "XYZZY"], LAB_KEY_WORDS)).toBe(false);
    expect(labKeyReady(["COMET", "OTTER", "LAVA", ""], LAB_KEY_WORDS)).toBe(false);
    expect(labKeyReady(EMPTY_KEY, LAB_KEY_WORDS)).toBe(false);
  });

  it("needs three letters a box while the list is not in", () => {
    expect(labKeyReady(["XYZ", "ABC", "DEF", "GHI"], null)).toBe(true);
    expect(labKeyReady(["XYZ", "ABC", "DEF", "GH"], null)).toBe(false);
    expect(labKeyReady(EMPTY_KEY, null)).toBe(false);
  });
});

describe("the type-back check", () => {
  it("passes for the four words shown, in order", () => {
    expect(sameLabKey(KEY, KEY)).toBe(true);
  });

  it("does not mind small letters or spaces around a word, as the boxes do not", () => {
    expect(sameLabKey(["comet", "Otter", "lAVA", "moon"], KEY)).toBe(true);
    expect(sameLabKey([" comet", "otter ", "  lava  ", "moon\n"], KEY)).toBe(true);
    expect(sameLabKey(KEY, ["comet", "otter", "lava", "moon"])).toBe(true);
  });

  it("fails for a wrong word, a wrong order or a missing word", () => {
    expect(sameLabKey(["COMET", "OTTER", "LAVA", "MOOSE"], KEY)).toBe(false);
    expect(sameLabKey(["OTTER", "COMET", "LAVA", "MOON"], KEY)).toBe(false);
    expect(sameLabKey(["COMET", "OTTER", "LAVA", ""], KEY)).toBe(false);
    expect(sameLabKey(["COMET", "OTTER", "LAVA"], KEY)).toBe(false);
    expect(sameLabKey(EMPTY_KEY, KEY)).toBe(false);
  });

  it("fails for a word with a letter too many, a letter short or split in two", () => {
    expect(sameLabKey(["COMETS", "OTTER", "LAVA", "MOON"], KEY)).toBe(false);
    expect(sameLabKey(["COME", "OTTER", "LAVA", "MOON"], KEY)).toBe(false);
    expect(sameLabKey(["CO MET", "OTTER", "LAVA", "MOON"], KEY)).toBe(false);
    expect(sameLabKey(["COMET OTTER", "OTTER", "LAVA", "MOON"], KEY)).toBe(false);
  });

  it("never passes without words to check against", () => {
    expect(sameLabKey([], [])).toBe(false);
    expect(sameLabKey(EMPTY_KEY, EMPTY_KEY)).toBe(false);
  });

  // The Save card's "Save my lab" button goes by `labKeyReady(boxes, null)`: a child who
  // misspells a word must be able to send it and be told, not sit before a dead button.
  it("can be run on a misspelt word, which the word list would hold back, and fails it", () => {
    for (const typed of [
      ["COMET", "OTER", "LAVA", "MOON"], // a letter short, and no word of the list
      ["COMET", "OTTER", "LAVVA", "MOON"], // a letter too many
      ["KOMET", "OTTER", "LAVA", "MOON"], // a wrong letter
      ["COMET", "OTTER", "LAVA", "MOO"], // the start of a word
    ]) {
      expect(labKeyReady(typed, LAB_KEY_WORDS), typed.join(" ")).toBe(false);
      expect(labKeyReady(typed, null), typed.join(" ")).toBe(true);
      expect(sameLabKey(typed, KEY), typed.join(" ")).toBe(false);
    }
    // The right words are ready by the same rule, and pass.
    expect(labKeyReady(KEY, null)).toBe(true);
    expect(sameLabKey(KEY, KEY)).toBe(true);
  });

  it("cannot be run while a box is empty or holds one or two letters", () => {
    expect(labKeyReady(["COMET", "OTTER", "LAVA", ""], null)).toBe(false);
    expect(labKeyReady(["COMET", "OT", "LAVA", "MOON"], null)).toBe(false);
  });
});
