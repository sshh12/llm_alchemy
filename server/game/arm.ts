// Which arm of a player-randomized experiment a player is in: a pure function of the public id,
// so the server and the check-in's SQL (scripts/analytics/checkin.ts) agree and nothing is stored.

/**
 * "Never empty-handed" (server/game/combine.ts, neverEmpty): a never-tried mix that answers with
 * an element the player already owns is asked once more for a different one. Players are split by
 * the hex digit at `digit` of their public id. Off: nobody is re-asked and no stat is written.
 *
 * Switching it on is three edits, made together:
 *   1. `enabled: true` here;
 *   2. NEVER_EMPTY_FROM in scripts/analytics/checkin.ts: the first local day that begins with it
 *      on (the check-in reads the arms from that day);
 *   3. the one test that pins the shipped state ("ships switched on" or "off", on the digit at
 *      index 30) in ./arm.test.ts.
 * Every other test sets the flag itself or follows these two values, and
 * scripts/analytics/checkin.test.ts fails when the flag is on with no start day. Switching it off
 * again is edits 1 and 3: the start day stays, so the check-in keeps its reads.
 * Once on, a used second answer can be a brand-new element (the daily stat "neh:new"): those are
 * extra world-firsts against the same daily art cap, and its second asks come out of the OpenAI
 * budget that sets that cap (server/ratelimit.ts imageCapToday).
 */
export const NEVER_EMPTY = { enabled: true, digit: 30 };

/**
 * "Not saved" (server/game/forgetful.ts): on a network whose computers forget the player when the
 * child signs out, the treatment arm is told so and offered the lab key as a way to save the lab
 * (the door on the welcome sheet, the pill, the goal tip and the Save card, all in the client).
 * The server sends the arm with every bootstrap response and `forgets` to both arms on the
 * request that creates a player on such a network (BootstrapResponse.saveLab); a wiped browser
 * gets a new id at each sitting, so the split is by sitting. Off: no rule query, nothing sent.
 *
 * Switching it on or off is this flag, SAVE_LAB_FROM in scripts/analytics/checkin.ts (the first
 * local day that begins with it on) and the test that pins the shipped state in ./arm.test.ts.
 * Removing it means this flag, server/game/forgetful.ts, the client's save surfaces, the table
 * forgetful_nets and the check-in block, in one change.
 */
export const SAVE_LAB = { enabled: true, digit: 28 };

export type Arm = "control" | "treatment";

/**
 * Treatment when the hex digit at 0-based index `digit` of the public id (the UUID string, with
 * its hyphens) is odd. Control otherwise, also for an id with no hex digit there.
 */
export function armOf(publicId: string, digit: number): Arm {
  return Number.parseInt(publicId.charAt(digit), 16) % 2 === 1 ? "treatment" : "control";
}
