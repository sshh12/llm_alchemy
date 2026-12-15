// "Not saved" (SAVE_LAB in ./arm.ts): whether the request's network is one whose computers forget
// the player when the child signs out. There every sitting is a new player with five starters,
// so the game says so and offers the lab key as the way to save the lab.
//
// THE RULE. A network (the keyed hash of the client address, server/http.ts ipHash, kept on every
// player it creates in players.created_ip_hash) forgets when (A) or (B) holds for the players
// created on it in the last FORGETFUL.windowDays days:
//   (A) Its labs do not come back. Of the players created at least FORGETFUL.settleDays days ago,
//       at least minRecords are activated keyless records, created on at least minDays different
//       UTC days, and at most maxReturnPct percent of them combined on a later local day than
//       their first. An activated keyless record is a real new player as the check-in counts one
//       (scripts/analytics/checkin.ts: not a bot, not left empty for another lab, not a legacy
//       player, first day within two days of creation; the check-in also leaves out the team's
//       own players, which the server does not know) that no lab key has ever opened and that
//       combined on its first day. Its days are its player_days rows, so they are local days.
//   (B) Its children come back by key. At least minMoves players created there were left empty
//       for another lab (players.switched_away_at: a fresh browser that moved into a lab by key
//       or link), created on at least minDays different UTC days. Once a school's children type
//       their keys every morning, (A) runs out of keyless records; (B) keeps the network flagged.
//       (B) yields to (A)'s own evidence: it does not hold when the network has at least
//       minRecords activated keyless records and more than maxReturnPct percent of them came
//       back. That is a school that keeps its players, where a few children also type a key
//       (measured 2026-12-14: two such networks, at 67% and 35% returned with 8 and 7 moves).
// Both read player records, not children: a browser that lost its cookie is a new record.
//
// PRIVACY. The hash is never logged or sent to a client. forgetful_nets (migration 0014) holds
// the hash and the UTC day on which the rule held when a player was created, nothing about a
// player: the check-in reads the experiment's cohort from it.
//
// COST. Only a request that creates a player asks, and one statement answers for its network
// for ten minutes per function instance. It reads the network's newest MAX_RECORDS players of
// the window by the partial index players_created_net_idx and each one's player_days rows by
// primary key: a few rows for a home, a few thousand for the largest school. The statement names
// the index, so before migration 0014 it fails at once (answered as "does not forget") and can
// never scan the whole players table.
import { utcDay } from "../../src/shared/dates.ts";
import { q, q1, t } from "../db.ts";
import { bumpStat } from "../ratelimit.ts";
import { SAVE_LAB } from "./arm.ts";

/**
 * The rule's numbers. Measured on production (2026-12, 28 days): the networks known to forget
 * sit at 0 to 13.5% on (A)'s share of records that combined on a later day, and the next network
 * at 31%, so 20% falls in the gap. The floors keep a new or small network (a family, one class
 * on one morning) from being judged on a handful of records.
 */
export const FORGETFUL = {
  /** Players created on the network in the last this many days are read. */
  windowDays: 28,
  /** (A) leaves out players created in the last this many days: they have had no later day yet. */
  settleDays: 2,
  /** (A): the fewest activated keyless records. */
  minRecords: 10,
  /** (A) and (B): the fewest different UTC days the counted players were created on. */
  minDays: 3,
  /** (A): the largest share of those records, in percent, with a combining day after their first. */
  maxReturnPct: 20,
  /** (B): the fewest players left empty for another lab. */
  minMoves: 6,
} as const;

/**
 * Most players one answer reads, newest first. The creation limit of 300 a day per network
 * (server/ratelimit.ts create.ip.day) puts at least ten days in it, so (A) always has settled
 * records to read.
 */
const MAX_RECORDS = 3_000;
const CACHE_MS = 10 * 60_000;
const CACHE_MAX = 2_000;
const DAY_MS = 86_400_000;

/** What the statement counts on one network. */
export interface NetCounts {
  /** (A): activated keyless records created in the window and at least settleDays days ago. */
  records: number;
  /** The different UTC days those records were created on. */
  recordDays: number;
  /** Those records that combined on a later local day than their first. */
  returned: number;
  /** (B): players created in the window and left empty for another lab. */
  moves: number;
  /** The different UTC days those players were created on. */
  moveDays: number;
}

/** The rule on a network's counts (see the header). Exported for tests. */
export function forgets(c: NetCounts): boolean {
  const labsLost = c.records >= FORGETFUL.minRecords && c.recordDays >= FORGETFUL.minDays && c.returned * 100 <= c.records * FORGETFUL.maxReturnPct;
  const backByKey = c.moves >= FORGETFUL.minMoves && c.moveDays >= FORGETFUL.minDays;
  // (B) does not hold against (A)'s own evidence: enough keyless records, most of which came back.
  const labsKept = c.records >= FORGETFUL.minRecords && c.returned * 100 > c.records * FORGETFUL.maxReturnPct;
  return labsLost || (backByKey && !labsKept);
}

/**
 * One read-only statement. Parameters: $1 the network, $2 the start of the window, $3 the
 * moment before which a player counts for (A).
 *
 *   born   the network's newest players of the window: only players_created_net_idx is scanned
 *          (`created_ip_hash IS NOT NULL` is that index's predicate, spelled out so the planner
 *          always sees it), then each row's primary key for the other columns.
 *   lab    one row per settled keyless real player: the UTC day it was created, its first local
 *          day, and its first and last combining days (player_days by primary key).
 *   kept   (A): the activated ones (they combined on their first day, which came within two days
 *          of creation) and how many combined again on a later day.
 *   moved  (B): the players left empty for another lab.
 */
export const forgetfulSql = (): string =>
  `WITH born AS (
     SELECT p.id, p.created_at, p.acq_ua_class, p.switched_away_at, p.legacy_user_id, p.lab_key_used_at
       FROM ${t("players")}@players_created_net_idx AS p
      WHERE p.created_ip_hash = $1 AND p.created_ip_hash IS NOT NULL AND p.created_at >= $2::TIMESTAMPTZ
      ORDER BY p.created_at DESC LIMIT ${MAX_RECORDS}
   ), lab AS (
     SELECT (b.created_at AT TIME ZONE 'UTC')::DATE AS born_day,
            min(d.day) AS day0,
            min(d.day) FILTER (WHERE d.combines > 0) AS first_combine,
            max(d.day) FILTER (WHERE d.combines > 0) AS last_combine
       FROM born b INNER LOOKUP JOIN ${t("player_days")} d ON d.player_id = b.id
      WHERE b.created_at < $3::TIMESTAMPTZ
        AND b.acq_ua_class IS DISTINCT FROM 'bot' AND b.switched_away_at IS NULL AND b.legacy_user_id IS NULL
        AND b.lab_key_used_at IS NULL
      GROUP BY b.id, b.created_at
   ), kept AS (
     SELECT count(*) AS records, count(DISTINCT born_day) AS record_days,
            count(*) FILTER (WHERE last_combine > day0) AS returned
       FROM lab
      WHERE first_combine = day0 AND day0 <= born_day + 2
   ), moved AS (
     SELECT count(*) AS moves, count(DISTINCT (created_at AT TIME ZONE 'UTC')::DATE) AS move_days
       FROM born
      WHERE switched_away_at IS NOT NULL
   )
   SELECT kept.records, kept.record_days, kept.returned, moved.moves, moved.move_days FROM kept, moved`;

async function loadCounts(net: string, nowMs: number): Promise<NetCounts> {
  const row = await q1<{ records: string; record_days: string; returned: string; moves: string; move_days: string }>(forgetfulSql(), [
    net,
    new Date(nowMs - FORGETFUL.windowDays * DAY_MS).toISOString(),
    new Date(nowMs - FORGETFUL.settleDays * DAY_MS).toISOString(),
  ]);
  return {
    records: Number(row?.records ?? 0),
    recordDays: Number(row?.record_days ?? 0),
    returned: Number(row?.returned ?? 0),
    moves: Number(row?.moves ?? 0),
    moveDays: Number(row?.move_days ?? 0),
  };
}

// ---------------------------------------------------------------- per-instance cache

const answers = new Map<string, { value: Promise<boolean>; until: number }>();

/** Forget every cached answer. Exported for tests. */
export function clearForgetfulCache(): void {
  answers.clear();
}

/**
 * Whether the network forgets its players: what bootstrap sends as `saveLab.forgets` on the
 * request that created a player. One statement per network per CACHE_MS, shared by concurrent
 * callers (a class opening the game together asks once). Never throws: a failed read is logged
 * once, answers false ("does not forget", so the game looks as it always has) and is not kept,
 * so the next player created there asks again. No query while the experiment is off.
 */
export async function forgetsFor(net: string, nowMs = Date.now()): Promise<boolean> {
  if (!SAVE_LAB.enabled) return false;
  const hit = answers.get(net);
  if (hit && hit.until > nowMs) return hit.value;
  if (answers.size >= CACHE_MAX) answers.clear();
  const value: Promise<boolean> = loadCounts(net, nowMs)
    .then(forgets)
    .catch((e: unknown) => {
      if (answers.get(net)?.value === value) answers.delete(net);
      console.warn("[forgetful] rule not read", e instanceof Error ? e.message : e);
      return false;
    });
  answers.set(net, { value, until: nowMs + CACHE_MS });
  return value;
}

// ---------------------------------------------------------------- the record of a flagged day

/** The network-day in forgetful_nets. A missing table (before migration 0014) or any other failure is only logged. */
async function noteDay(net: string, nowMs: number): Promise<void> {
  try {
    await q(`INSERT INTO ${t("forgetful_nets")} (net, day) VALUES ($1, $2::DATE) ON CONFLICT (net, day) DO NOTHING`, [
      net,
      utcDay(new Date(nowMs)),
    ]);
  } catch (e) {
    console.warn("[forgetful] network-day not noted", e instanceof Error ? e.message : e);
  }
}

/**
 * Note that a player was just told its network forgets: the network and the UTC day in
 * forgetful_nets (once per day, whatever the number of players) and the daily stat
 * "save:flagged" (once per player, both arms). Best-effort and never throws: bootstrap runs it
 * after the response is sent.
 */
export async function noteForgetful(net: string, nowMs = Date.now()): Promise<void> {
  await Promise.all([noteDay(net, nowMs), bumpStat("save:flagged", 1, nowMs)]);
}
