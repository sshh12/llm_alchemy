// Which arm of a player-randomized experiment a player is in: a pure function of the public id,
// so the server and the check-in's SQL (scripts/analytics/checkin.ts) agree and nothing is stored.
// Also the switch of the one per-call draw (AVOID_DRAW), whose arm is drawn for each model call.

import type { AskArm } from "../../src/shared/api.ts";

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
 *
 * Switched off for everyone from the deploy of 2026-12-19 UTC (the register's 12-18 read): no
 * gain in day-0 depth, play or return, a possible harm to reaching 20 discoveries on day 0, and
 * 190-310 images a school day back. NEVER_EMPTY_TO in scripts/analytics/checkin.ts is the last
 * local day it was on, so the page reads 12-07..12-18 as its final read and, from 12-19 through
 * 2027-01-16, a reversal read on the same digit that should come out near zero. Do not give
 * digit 30 to another experiment before that read. The code path stays until a later change
 * deletes it with the flag, the counters and the check-in block.
 */
export const NEVER_EMPTY = { enabled: false, digit: 30 };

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
 * forgetful_nets and the check-in block, in one change. Before the reads of 2027-02-27 only the
 * save surfaces: the Night Jar's and Keep's reads leave the flagged network-days out by that
 * table, and this flag stops the notes that fill it.
 */
export const SAVE_LAB = { enabled: true, digit: 28 };

/**
 * The Night Jar (server/game/jar.ts; the client's jar on the workbench): from 25 elements a
 * treatment player can leave one of their own elements in a jar, gets one new element at once
 * and three more on a later day, all taken from recipes other players already made (no model or
 * image call). The server sends the jar's state to the treatment arm only (BootstrapResponse.jar)
 * and answers the two jar actions of POST /api/player for it.
 *
 * Switching it on or off in code is this flag, NIGHT_JAR_FROM in scripts/analytics/checkin.ts
 * (the first local day that begins with it on) and the test that pins the shipped state in
 * ./arm.test.ts. It can also be switched off at once without a deploy: a row with key 'jar:off'
 * in the meta table (any value) makes the server send no jar and refuse the jar actions, and
 * deleting the row brings it back (jars that were growing are kept). Removing it means this
 * flag, server/game/jar.ts, the two actions, the client's jar, the table jars and the check-in
 * block, in one change; but before the reads of 2027-02-27 keep the digit and the check-in's
 * split by it, on which "Not saved" and "Keep" are decided, and give the digit to no other test.
 */
export const NIGHT_JAR = { enabled: true, digit: 33 };

/**
 * The avoid-list draw (server/game/combine.ts invent; server/ai/llm.ts combine's `avoidFirst`):
 * does naming the avoid list in the first model question cut the corrective retries? Drawn
 * afresh for each model call of a new mix whose avoid list is not empty (what smaller mixes of
 * its ingredients already make), never by player, so it takes no digit of the public id: with
 * probability `share` the call is in treatment and its first question names those results
 * (buildCombineInput in server/ai/prompts.ts), otherwise in control and it does not. Calls with
 * an empty list are in neither arm and count nothing. Off: no first question names them and no
 * stat is written.
 *
 * Daily stats, per arm (control | treatment): "llm:avoid:first:<arm>" (a first question was
 * asked in that arm), "llm:avoid:corrected:<arm>" (its answer got a corrective retry) and
 * "llm:avoid:fizzle:<arm>" (the combine fizzled), plus one "[combine] avoid-draw arm=<arm>" log
 * line per new recipe with the ingredient and result names, for the 200-name read. It changes
 * both arms of every player experiment alike. The read and the decision are in
 * .analytics/CHECKIN.md; removing it means this flag, the `avoidFirst` path, the stats and the
 * check-in line, in one change.
 *
 * It ships switched off. Its registered gate (the premise test of 2026-12-18) is that answers on
 * the avoid list (the correction kind subset_collision) are 20% or more of llm:corrected on one
 * break day, and those counters start with the same deploy. The check-in's avoid line says
 * whether the gate is met; only then is it switched on, and it is settled (off, or on for every
 * call) by 2027-01-03, before the Night Jar's decision cohort starts on 01-04 (AVOID_PLAN in
 * scripts/analytics/checkin.ts).
 *
 * Switched on by the daily check-in of 2026-12-19 (Pacific): the gate was met on UTC 12-19, with
 * subset_collision 1,791 of 3,255 corrections (55.0%). Read on break days by 12-30; settled by
 * 01-03 (share 1 for every call, or enabled false).
 *
 * Settled 2026-12-21 (Pacific): off for every call. Retries fell 43% (bar 20%), but 12.3% of its
 * new recipes made a brand-new element against 6.3% without it: about 2,500 more elements a
 * school day, for which the art budget has no pictures. The names read was not clearly worse
 * (22.0% with a fault against 16.0%, p 0.16). Not before 2027-02-12 again.
 */
export const AVOID_DRAW = { enabled: false, share: 0.5 };

/**
 * "Keep" (server/game/keep.ts; the client's lib/keep.ts): a standing door back to the game.
 * The treatment arm gets one offer, by device: on a Chromebook a docked card at the 15th
 * discovery of the player's first day ("Press Ctrl + D to bookmark it"), and on Android, Windows
 * and Mac the browser's own install dialog behind an "Add" button at 30 elements, when the
 * browser offers one. Control: nothing. Players created on a network-day flagged by "Not saved"
 * (forgetful_nets) get neither, in either arm. The server sends `keep` to the treatment arm only
 * (BootstrapResponse.keep). It is tested alone on its own digit: 31, the eighth of the last
 * group, not 30 (never empty-handed's).
 *
 * Switching it off is this flag and the test that pins the shipped state in ./arm.test.ts: the
 * server sends no `keep` and refuses the "keep" counter action, so the client offers nothing.
 * The check-in's keep line (KEEP_DOOR_FROM in scripts/analytics/checkin.ts) reads the first
 * read: the Chromebook players of each arm who reach the card's moment, and the daily stats
 * "keep:*"; then the 'kept' share of return days and its outcome (a later combining day within
 * 7 days) with the harm stop.
 * Removing it means this flag, server/game/keep.ts, the "keep" action, the client's lib/keep.ts,
 * features/shell/KeepDock.tsx and styles/keep.css, in one change. The entry value 'kept' stays:
 * old rows of player_days carry it.
 */
export const KEEP_DOOR = { enabled: true, digit: 31 };

/**
 * The Ask (server/game/feedback.ts; client src/app/lib/ask.ts, state/ask.ts): one question,
 * once per player, "what would make this game better?", in one of four wordings by the hex
 * digit at `digit` of the public id, mod 4 (ASK_ARMS in src/shared/api.ts: 0,4,8,c → a;
 * 1,5,9,d → b; 2,6,a,e → c; 3,7,b,f → d). Every arm is shown the question; only the wording
 * differs. Since 2026-12-21 `wording` gives everyone one of them (d, the friend question): at
 * about 15% answering, four arms could never be told apart. null brings the draw by digit back.
 * Only proven repeat players are asked (ASK_MIN in ./feedback.ts). Digit 29, the
 * sixth of the last group: apart from the other experiments (28, 30, 31, 33), the hyphens, the
 * version digit (14) and the variant digit (19, only 8 to b in gen_random_uuid ids).
 *
 * Off: bootstrap sends no `ask` and the ask-* actions answer 404; a row with key 'ask:off' in
 * the meta table does the same without a deploy (rows already written are kept). Changed
 * together: this flag, ASK_FROM in scripts/analytics/checkin.ts, and the test "ask ships
 * switched on, on digit 29" in ./arm.test.ts. Removing it means this flag, ./feedback.ts, the
 * three ask-* actions, the client's ask files, the table feedback and the check-in block, in
 * one change.
 */
export const ASK: { enabled: boolean; digit: number; wording: AskArm | null } = { enabled: true, digit: 29, wording: "d" };

export type Arm = "control" | "treatment";

/** One call's arm in a per-call draw: treatment with probability `share` (`random` in [0, 1)). */
export function drawArm(share: number, random: () => number = Math.random): Arm {
  return random() < share ? "treatment" : "control";
}

/**
 * Treatment when the hex digit at 0-based index `digit` of the public id (the UUID string, with
 * its hyphens) is odd. Control otherwise, also for an id with no hex digit there.
 */
export function armOf(publicId: string, digit: number): Arm {
  return Number.parseInt(publicId.charAt(digit), 16) % 2 === 1 ? "treatment" : "control";
}

/**
 * One of `arms` by the hex digit at 0-based index `digit` of the public id: its value mod
 * arms.length (so 4 arms take 4 of the 16 values each). Null for an id with no hex digit there.
 */
export function variantOf<T>(publicId: string, digit: number, arms: readonly T[]): T | null {
  const v = Number.parseInt(publicId.charAt(digit), 16);
  return Number.isNaN(v) || arms.length === 0 ? null : arms[v % arms.length]!;
}
