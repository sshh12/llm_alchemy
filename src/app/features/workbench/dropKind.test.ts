// The drop decision: the Night Jar takes a drop only when the pointer is released over its round
// orb and the release is no merge, and every other release does what it did before the jar existed.
import { describe, expect, it } from "vitest";
import { MERGE_RADIUS } from "../../lib/geometry.ts";
import { dropKind, JAR_REACH, overOrb, targetOverJar, type DropFacts, type DropKind, type Orb } from "./dropKind.ts";

/** The rule drag.ts had before the jar, as it was written there. */
function before(d: Omit<DropFacts, "overJar">): DropKind {
  if (d.overLibrary) return "library";
  if (d.mergeHit || (d.gathered > 0 && d.insideCanvas)) return "merge";
  return "place";
}

const BOOLS = [false, true];
const every = (): DropFacts[] =>
  BOOLS.flatMap((overLibrary) =>
    BOOLS.flatMap((overJar) =>
      BOOLS.flatMap((mergeHit) => BOOLS.flatMap((insideCanvas) => [0, 1, 3].map((gathered) => ({ overLibrary, overJar, gathered, mergeHit, insideCanvas })))),
    ),
  );

const facts = (over: Partial<DropFacts> = {}): DropFacts => ({ overLibrary: false, overJar: false, gathered: 0, mergeHit: false, insideCanvas: true, ...over });

describe("what a released drag does", () => {
  it("is the rule from before the jar whenever the pointer is not over the jar", () => {
    const cases = every().filter((d) => !d.overJar);
    expect(cases).toHaveLength(24);
    for (const d of cases) expect(dropKind(d), JSON.stringify(d)).toBe(before(d));
  });

  it("never answers jar or back unless the pointer is over the jar", () => {
    for (const d of every().filter((x) => !x.overJar)) expect(["library", "merge", "place"]).toContain(dropKind(d));
  });

  it("gives a single tile released over the jar to the jar", () => {
    expect(dropKind(facts({ overJar: true }))).toBe("jar");
    expect(dropKind(facts({ overJar: true, insideCanvas: false }))).toBe("jar");
    // The same release a few pixels off the jar is the merge it always was.
    expect(dropKind(facts({ overJar: false, mergeHit: true }))).toBe("merge");
  });

  it("the merge wins: a tile released on another tile is merged with it, though the pointer is over the jar", () => {
    // The tile's centre is within the merge radius of a neighbour that rests beside the jar.
    expect(dropKind(facts({ overJar: true, mergeHit: true }))).toBe("merge");
    expect(dropKind(facts({ overJar: true, mergeHit: true, gathered: 2 }))).toBe("merge");
    // Whatever else is true of the release, short of the library.
    for (const d of every().filter((x) => x.mergeHit && !x.overLibrary)) expect(dropKind(d), JSON.stringify(d)).toBe("merge");
  });

  it("is the rule from before the jar for every release that is a merge by that rule's merge radius", () => {
    for (const d of every().filter((x) => x.mergeHit)) expect(dropKind(d), JSON.stringify(d)).toBe(before(d));
  });

  it("plants nothing unless a single tile is over the jar and on no other tile", () => {
    const planted = every().filter((d) => dropKind(d) === "jar");
    expect(planted.length).toBeGreaterThan(0);
    for (const d of planted) expect(d).toMatchObject({ overJar: true, overLibrary: false, mergeHit: false, gathered: 0 });
  });

  it("springs a gathered stack back when it is released over the jar", () => {
    expect(dropKind(facts({ overJar: true, gathered: 1 }))).toBe("back");
    expect(dropKind(facts({ overJar: true, gathered: 3 }))).toBe("back");
    // Off the jar it merges where it was released, as before.
    expect(dropKind(facts({ gathered: 2 }))).toBe("merge");
  });

  it("puts a tile away over the library even if the jar's box is under the pointer too", () => {
    for (const d of every().filter((x) => x.overLibrary)) expect(dropKind(d)).toBe("library");
  });

  it("places a single tile that hit nothing", () => {
    expect(dropKind(facts())).toBe("place");
    expect(dropKind(facts({ insideCanvas: false }))).toBe("place");
    expect(dropKind(facts({ gathered: 2, insideCanvas: false }))).toBe("place");
  });
});

describe("the jar's hit area", () => {
  /** The 64 px orb of a 124 px wide jar button whose box starts at (1200, 16): the orb sits at the top, centred. */
  const BUTTON = { left: 1200, top: 16, right: 1324, bottom: 120 };
  const ORB: Orb = { x: 1262, y: 48, r: 32 };

  it("is the round orb", () => {
    expect(overOrb(ORB.x, ORB.y, ORB)).toBe(true);
    for (const [dx, dy] of [[-32, 0], [32, 0], [0, -32], [0, 32], [22, 22], [-22, -22]] as const) expect(overOrb(ORB.x + dx, ORB.y + dy, ORB)).toBe(true);
  });

  it("reaches a few pixels past the rim, and no farther", () => {
    expect(JAR_REACH).toBeGreaterThanOrEqual(4);
    expect(JAR_REACH).toBeLessThanOrEqual(8);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      expect(overOrb(ORB.x + dx * (ORB.r + JAR_REACH), ORB.y + dy * (ORB.r + JAR_REACH), ORB)).toBe(true);
      expect(overOrb(ORB.x + dx * (ORB.r + JAR_REACH + 1), ORB.y + dy * (ORB.r + JAR_REACH + 1), ORB)).toBe(false);
    }
  });

  it("is round: the corners of the orb's own box are not the jar", () => {
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) expect(overOrb(ORB.x + dx * ORB.r, ORB.y + dy * ORB.r, ORB)).toBe(false);
  });

  it("leaves out the caption under the orb and the margins of the button", () => {
    // The caption: 36 px tall, 4 px under the orb, as wide as the button.
    for (const x of [BUTTON.left + 2, ORB.x, BUTTON.right - 2]) {
      for (const y of [ORB.y + ORB.r + 4 + 4, ORB.y + ORB.r + 4 + 18, BUTTON.bottom - 2]) expect(overOrb(x, y, ORB), `${x},${y}`).toBe(false);
    }
    // The margins: the 30 px of the button's box on either side of the orb, bar the reach.
    for (const x of [BUTTON.left, BUTTON.left + 20, BUTTON.right - 20, BUTTON.right]) expect(overOrb(x, ORB.y, ORB), String(x)).toBe(false);
    // And just outside the button's box, where a neighbouring tile rests.
    expect(overOrb(BUTTON.left - 14, ORB.y, ORB)).toBe(false);
  });

  it("is nothing on a page without a jar, or where the jar is not drawn", () => {
    expect(overOrb(100, 100, null)).toBe(false);
    expect(overOrb(100, 100, undefined)).toBe(false);
    // A phone on its side: the style sheet does not draw the jar, and its box is empty at the origin.
    expect(overOrb(0, 0, { x: 0, y: 0, r: 0 })).toBe(false);
    expect(overOrb(3, 3, { x: 0, y: 0, r: 0 })).toBe(false);
  });
});

describe("the merge target while the pointer is over the jar", () => {
  const T = 76;
  const at = (d: number) => ({ uid: "t1", d });

  it("is the tracked tile when a release now would merge with it", () => {
    expect(targetOverJar(at(0), T)).toEqual(at(0));
    expect(targetOverJar(at(MERGE_RADIUS * T - 0.1), T)).toEqual(at(MERGE_RADIUS * T - 0.1));
  });

  it("is none for a tile tracked from farther off: that release goes to the jar", () => {
    // Away from the jar a tile is locked from 0.9 T; only within the merge radius does a release merge.
    expect(targetOverJar(at(MERGE_RADIUS * T), T)).toBeNull();
    expect(targetOverJar(at(0.8 * T), T)).toBeNull();
    expect(targetOverJar(null, T)).toBeNull();
  });

  it("agrees with the drop: a kept target is a merge, no target is the jar", () => {
    for (const d of [0, 10, 41, 42, 60, 68]) {
      const kept = targetOverJar(at(d), T);
      const mergeHit = !!kept && kept.d < MERGE_RADIUS * T;
      expect(dropKind(facts({ overJar: true, mergeHit })), String(d)).toBe(kept ? "merge" : "jar");
    }
  });

  it("follows the tile size", () => {
    expect(targetOverJar(at(45), 76)).toBeNull();
    expect(targetOverJar(at(45), 88)).toEqual(at(45));
  });
});
