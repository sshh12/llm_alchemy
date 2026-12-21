// "Others made yours" (server/game/made.ts): the counts of how many other players have since made
// what this player was first in the world to make, and the one line that tells them, at most once
// a local day. Numbers only, never who.
import type { ElementId } from "../../shared/api.ts";
import { formatCount } from "./format.ts";
import { KEYS, readJSON, writeJSON } from "./storage.ts";

export type MadeCounts = Readonly<Record<ElementId, number>>;

interface Told {
  /** The public id of the player it was told to. */
  p: string;
  /** The local day of the last line. */
  day: string;
  /** The counts as they stood then. */
  n: Record<ElementId, number>;
}

/** Under a world first: "14 others have made it since". */
export const madeSince = (n: number): string => (n === 1 ? "1 other has made it since" : `${formatCount(n)} others have made it since`);
/** The gold card's promise. */
export const MADE_PROMISE = "If anyone else ever makes it, we'll tell you.";
export const madeLine = (name: string, n: number): string => `You were first to make ${name}. ${madeSince(n)}.`;

function told(playerId: string): Told | null {
  const raw = readJSON<Partial<Told> | null>(KEYS.made, null);
  return raw && raw.p === playerId && typeof raw.day === "string" && raw.n && typeof raw.n === "object" ? (raw as Told) : null;
}

/**
 * What to tell now: the player's world first that gained the most makers since the last line (the
 * most made one when this browser has told nothing yet), or null: nothing new, or told today.
 */
export function madeNews(playerId: string, counts: MadeCounts, day: string): { id: ElementId; n: number } | null {
  const last = told(playerId);
  if (last?.day === day) return null;
  let best: { id: ElementId; n: number; gain: number } | null = null;
  for (const [id, n] of Object.entries(counts)) {
    const gain = n - (last?.n[id] ?? 0);
    if (gain > 0 && (!best || gain > best.gain || (gain === best.gain && n > best.n))) best = { id, n, gain };
  }
  return best && { id: best.id, n: best.n };
}

/** The line was shown: the next one waits for another day and for newer counts. */
export function markMadeTold(playerId: string, counts: MadeCounts, day: string): void {
  writeJSON(KEYS.made, { p: playerId, day, n: counts } satisfies Told);
}
