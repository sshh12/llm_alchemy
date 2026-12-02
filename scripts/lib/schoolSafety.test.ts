// The name check and the emoji check are tested in src/shared/schoolSafety.test.ts; this covers
// what only challenge targets use, and that scripts get the shared checks.
import { describe, expect, it } from "vitest";
import * as shared from "../../src/shared/schoolSafety.ts";
import { ALLOWED, CHALLENGE_DENY, compoundHits, DENYLIST, EMOJI_DENY, EMOJI_REVIEW, emojiKey, emojiSafety, isChallengeDenied, isSchoolSafe, schoolSafety } from "./schoolSafety.ts";

describe("schoolSafety (challenge targets)", () => {
  it("re-exports the shared name and emoji checks, so scripts and the server judge an element alike", () => {
    expect(schoolSafety).toBe(shared.schoolSafety);
    expect(isSchoolSafe).toBe(shared.isSchoolSafe);
    expect(DENYLIST).toBe(shared.DENYLIST);
    expect(ALLOWED).toBe(shared.ALLOWED);
    expect(emojiSafety).toBe(shared.emojiSafety);
    expect(emojiKey).toBe(shared.emojiKey);
    expect(EMOJI_DENY).toBe(shared.EMOJI_DENY);
    expect(schoolSafety("Machine Gun")).toEqual({ ok: false, category: "violence", match: "Machine Gun" });
    expect(isSchoolSafe("Volcano")).toBe(true);
  });

  it("compoundHits lists the harmless compounds a stem rule would have caught, for a human (generator review printout)", () => {
    for (const name of ["Warehouse", "Swordfish Tank"]) expect(isSchoolSafe(name), name).toBe(true);
    expect(compoundHits("Warehouse")).toEqual(["warehouse"]);
    expect(compoundHits("Swordfish Tank")).toEqual(["swordfish"]);
    expect(compoundHits("War")).toEqual([]);
    expect(compoundHits("Warm Front")).toEqual([]); // "warm" is only 1 letter longer than "war"
    expect(compoundHits("Volcano")).toEqual([]);
  });

  it("CHALLENGE_DENY matches exact names only", () => {
    expect(CHALLENGE_DENY.size).toBeGreaterThanOrEqual(0);
    expect(isChallengeDenied("Volcano")).toBe(false);
  });

  it("CHALLENGE_DENY: the teacher list, drinks, memorials and franchise names (exact names)", () => {
    for (const name of ["Bar", "Cider", "Mocktail", "Memorial Park", "Marriage", "Date", "Cover-Up", "Cover Up", "social media", "Nirvana", "Bunker", "Amazon", "Jedi", "Sith", "Jacuzzi", "Bureaucracy", "Genesis"]) {
      expect(isChallengeDenied(name), name).toBe(true);
    }
    for (const name of ["Chocolate Bar", "Apple Cider", "Amazon Rainforest", "Date Palm", "Army", "Witch", "Ghost", "Skeleton", "Park", "Media"]) expect(isChallengeDenied(name), name).toBe(false);
  });

  it("emojiSafety: the strict emoji set denies, with or without the variation selector; the review set does not", () => {
    expect(emojiSafety("🍺")).toMatchObject({ ok: false, category: "alcohol" });
    expect(emojiSafety("🚬")).toMatchObject({ ok: false, category: "tobacco" });
    expect(emojiSafety("⚰️")).toMatchObject({ ok: false, category: "death" });
    expect(emojiSafety("⚰")).toMatchObject({ ok: false, category: "death" });
    expect(emojiSafety("🪦").ok).toBe(false);
    for (const e of ["☠️", "💊", "🔫", "🌋", null, undefined, ""]) expect(emojiSafety(e).ok, String(e)).toBe(true);
    expect(EMOJI_REVIEW.has(emojiKey("☠️"))).toBe(true);
    expect(EMOJI_REVIEW.has(emojiKey("🍺"))).toBe(false);
    expect(Object.keys(EMOJI_DENY)).toHaveLength(8);
  });
});
