// What releasing a drag does (drag.ts `drop`), as one pure decision so it can be tested in full.
// The order is the order of precedence:
//   library  released over the shelf or rail: a workbench tile is put away, a library drag is cancelled
//   merge    released on the locked target: the dragged tile's centre is within the merge radius
//            of another tile. This comes before the jar: a tile let go on a neighbour that rests
//            beside the jar is merged with it, never planted (a planted element cannot be taken
//            back until the next day)
//   jar      a single tile released with the pointer over the Night Jar's round orb: it springs
//            back and its element is offered to the jar (lib/nightJar.ts). This is the only case
//            the jar changes.
//   back     a gathered stack released over the orb: everything springs back (the jar takes one element)
//   merge    a gathered stack released anywhere else on the workbench
//   place    the tile comes to rest where it was released
// `overJar` is false on every page without a jar (drag.ts asks layout.ts, which knows no jar
// there), and then this is the rule the game had before the jar: library, merge, place.
//
// The jar is its round orb and a few pixels around it (overOrb): not its caption, and not the
// margins of its button. While the pointer is there, drag.ts tracks only a tile the release
// would merge with (targetOverJar), so on screen either that tile is lit or the jar, never both.
import { MERGE_RADIUS } from "../../lib/geometry.ts";

export type DropKind = "library" | "jar" | "back" | "merge" | "place";

export interface DropFacts {
  /** The pointer was released over the library (shelf or rail). */
  overLibrary: boolean;
  /** The pointer was released over the Night Jar's round orb (overOrb). Never true on a page without one. */
  overJar: boolean;
  /** Tiles gathered into the dragged stack on the way (0 for a single tile). */
  gathered: number;
  /** The dragged tile's centre was released within the merge radius of its locked target. */
  mergeHit: boolean;
  /** The pointer was released inside the workbench. */
  insideCanvas: boolean;
}

export function dropKind(d: DropFacts): DropKind {
  if (d.overLibrary) return "library";
  if (d.mergeHit) return "merge";
  if (d.overJar) return d.gathered > 0 ? "back" : "jar";
  if (d.gathered > 0 && d.insideCanvas) return "merge";
  return "place";
}

/** How far outside the jar's round orb a pointer still counts as over it (px): a finger is not a point. */
export const JAR_REACH = 6;

/** The jar's round orb in client (viewport) pixels: its centre and its radius at rest. */
export interface Orb {
  x: number;
  y: number;
  r: number;
}

/**
 * Whether the client point is over the Night Jar: inside its round orb, or within JAR_REACH px
 * of it. The caption under the orb and the margins of the jar's button are not the jar, so a
 * tile let go there is placed or merged like anywhere else on the workbench. No orb (a page
 * without a jar), or one that is not drawn (no size), no hit.
 */
export function overOrb(x: number, y: number, orb: Orb | null | undefined): boolean {
  return !!orb && orb.r > 0 && Math.hypot(x - orb.x, y - orb.y) <= orb.r + JAR_REACH;
}

/**
 * The merge target to keep while the pointer is over the jar's orb: the tracked tile, `d` px
 * from the dragged tile's centre, only when a release now would merge with it (within the merge
 * radius of a tile of size `T`), else none. Away from the jar a tile is tracked from farther off
 * (geometry.ts trackTarget) and a release short of the merge radius places the tile; over the
 * jar that release goes to the jar, so the tile it would not merge with is not lit.
 */
export function targetOverJar<Tracked extends { d: number }>(target: Tracked | null, T: number): Tracked | null {
  return target && target.d < MERGE_RADIUS * T ? target : null;
}
