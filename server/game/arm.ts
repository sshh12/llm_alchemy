// Which arm of a player-randomized experiment a player is in: a pure function of the public id,
// so the server and the check-in's SQL (scripts/analytics/checkin.ts) agree and nothing is stored.

/**
 * "Never empty-handed" (server/game/combine.ts, neverEmpty): a never-tried mix that answers with
 * an element the player already owns is asked once more for a different one. Players are split by
 * the hex digit at `digit` of their public id. Off: nobody is re-asked and no stat is written.
 * Switching it on is two edits: `enabled` here and NEVER_EMPTY_FROM in scripts/analytics/checkin.ts.
 */
export const NEVER_EMPTY = { enabled: false, digit: 30 };

export type Arm = "control" | "treatment";

/**
 * Treatment when the hex digit at 0-based index `digit` of the public id (the UUID string, with
 * its hyphens) is odd. Control otherwise, also for an id with no hex digit there.
 */
export function armOf(publicId: string, digit: number): Arm {
  return Number.parseInt(publicId.charAt(digit), 16) % 2 === 1 ? "treatment" : "control";
}
