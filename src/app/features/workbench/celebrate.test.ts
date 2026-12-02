import { describe, expect, it } from "vitest";
import { chooseCelebration } from "./celebrate.ts";

describe("chooseCelebration", () => {
  it("shows the card for the session's first, notable, epic and legendary firsts", () => {
    expect(chooseCelebration({ sessionFirst: true, notable: false, rarity: "common" })).toBe("card");
    expect(chooseCelebration({ sessionFirst: false, notable: true, rarity: "common" })).toBe("card");
    expect(chooseCelebration({ sessionFirst: false, notable: false, rarity: "epic" })).toBe("card");
    expect(chooseCelebration({ sessionFirst: false, notable: false, rarity: "legendary" })).toBe("card");
  });

  it("shows the toast for every other first", () => {
    for (const rarity of ["common", "uncommon", "rare"] as const) {
      expect(chooseCelebration({ sessionFirst: false, notable: false, rarity })).toBe("toast");
    }
  });
});
