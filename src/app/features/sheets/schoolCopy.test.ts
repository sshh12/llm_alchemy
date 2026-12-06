import { describe, expect, it } from "vitest";
import type { SchoolElement } from "../../../shared/api.ts";
import { schoolChipLabel, schoolSummary, wallTiles, whoIsMixing } from "./schoolCopy.ts";

const el = (id: string, name: string, owned = false): SchoolElement => ({
  id,
  name,
  emoji: "✨",
  img: null,
  art: "missing",
  description: null,
  notable: false,
  depth: 2,
  rarity: "common",
  starter: false,
  owned,
});

describe("the school chip's accessible name and tooltip", () => {
  it("holds the chip's visible text, the count and \"at school\" (WCAG 2.5.3)", () => {
    expect(schoolChipLabel(14)).toBe("14 at school today");
    expect(schoolChipLabel(1)).toBe("1 at school today");
    expect(schoolChipLabel(1_204)).toBe("1,204 at school today");
  });

  it("says who is mixing in the tooltip", () => {
    expect(whoIsMixing(14)).toBe("14 alchemists are mixing at your school today");
    expect(whoIsMixing(1)).toBe("1 alchemist is mixing at your school today");
    expect(whoIsMixing(1_204)).toBe("1,204 alchemists are mixing at your school today");
  });
});

describe("the school sheet's count line", () => {
  it("says who is mixing and what they found", () => {
    expect(schoolSummary({ players: 14, discoveries: 212, firsts: 9 })).toBe(
      "14 alchemists are mixing at your school today. 212 discoveries, 9 world firsts.",
    );
    expect(schoolSummary({ players: 60, discoveries: 5_614, firsts: 1_020 })).toBe(
      "60 alchemists are mixing at your school today. 5,614 discoveries, 1,020 world firsts.",
    );
  });

  it("handles one of each, and none", () => {
    expect(schoolSummary({ players: 1, discoveries: 1, firsts: 1 })).toBe("1 alchemist is mixing at your school today. 1 discovery, 1 world first.");
    expect(schoolSummary({ players: 5, discoveries: 3, firsts: 0 })).toBe("5 alchemists are mixing at your school today. 3 discoveries, 0 world firsts.");
    expect(schoolSummary({ players: 5, discoveries: 0, firsts: 0 })).toBe("5 alchemists are mixing at your school today. No discoveries yet.");
  });

  it("has no dashes or shouting", () => {
    const text = schoolSummary({ players: 14, discoveries: 212, firsts: 9 }) + schoolChipLabel(14) + whoIsMixing(14);
    expect(text).not.toMatch(/[—–!]/);
  });
});

describe("the wall's order", () => {
  const sent = [el("5", "Geyser"), el("4", "Cloud", true), el("3", "Steam"), el("2", "Mud", true), el("1", "Lava")];

  it("puts elements the player does not have first, newest first inside each group", () => {
    const tiles = wallTiles(sent, () => false);
    expect(tiles.map((t) => [t.element.name, t.owned])).toEqual([
      ["Geyser", false],
      ["Steam", false],
      ["Lava", false],
      ["Cloud", true],
      ["Mud", true],
    ]);
  });

  it("also marks what the player has found since the wall was loaded", () => {
    const tiles = wallTiles(sent, (id) => id === "5");
    expect(tiles.map((t) => t.element.name)).toEqual(["Steam", "Lava", "Geyser", "Cloud", "Mud"]);
    expect(tiles.find((t) => t.element.name === "Geyser")!.owned).toBe(true);
  });

  it("is empty for an empty wall", () => {
    expect(wallTiles([], () => true)).toEqual([]);
  });
});
