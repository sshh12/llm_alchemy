// "Your school today": whether the request's network is a school today, how many alchemists
// are mixing on it, and the wall of what they discovered. No player is ever named or ranked.
//
// THE RULE. A network (the keyed hash of the client address, server/http.ts ipHash, kept for the
// day in player_days.net) counts as a school on a player's local day when all of these hold:
//   - the day is Monday to Friday;
//   - at least SCHOOL_TODAY.minFleet players who combined on it that day are on Chromebooks
//     (players.acq_ua_class = 'chromeos'), or at least that many are on Apple devices ('mac',
//     which is how school iPads appear). A mixed 3 + 3 is not a school;
//   - SCHOOL_TODAY.enabled.
// The floor counts player records, not children or devices: a browser that has lost its cookie
// (a Chromebook that wipes it at sign-out, a guest or private window) is a new player, so one
// device can add several in a day.
// Seen in three weeks of production data (2026-11): network-days with five or more combining
// players are 0-2% weekend days and 96% Chromebook or Apple devices, 83 of 85 have five on one
// device type, and no home or phone network qualified. That is an observation, not a guarantee:
// five player records of one device type on a home network on a weekday pass the rule.
//
// PRIVACY. The hash is written only on days that can be a school day (netForDay), is cleared
// from rows more than two days old (sweepOldNets), and is never logged or sent to a client.
// Before it is cleared, the place ledger (places.ts) keeps counts per network and day.
// Nothing is shown below five player records (the rule itself), and the wall never says who
// found what; it covers every player on the network, whatever their device.
//
// COST. Bootstrap: one small indexed count per (day, network) per minute per function instance.
// The wall: two more statements per (day, network) per minute, and one primary-key lookup per
// request for the requester's "owned" marks. A wall request that meets a cached count below the
// floor counts once more (schoolWall).
import type { ElementDTO } from "../../src/shared/api.ts";
import { addDays, utcDay } from "../../src/shared/dates.ts";
import { emojiSafety, isSchoolSafe } from "../../src/shared/schoolSafety.ts";
import { q, q1, t } from "../db.ts";
import { env } from "../env.ts";
import { ELEMENT_COLS, toElementDTO, type ElementRow } from "./dto.ts";
import { capturePlaces } from "./places.ts";

/** The one switch, and how many players on one device type make a network a school. */
export const SCHOOL_TODAY: { enabled: boolean; minFleet: number } = { enabled: true, minFleet: 5 };

/** Most tiles on the wall. */
export const WALL_TILES = 36;
/** Newest elements read for a wall, so the name and emoji filter can drop some and still fill it. */
const WALL_CANDIDATES = WALL_TILES * 2;
/** Most players one wall reads the libraries of (a district gateway can hold several schools). */
const WALL_MAX_PLAYERS = 200;
/** Most players one count reads. */
const FLEET_MAX_PLAYERS = 2_000;
const CACHE_MS = 60_000;
const CACHE_MAX = 500;

/** Postgres undefined_column: migration 0012 is not applied yet. */
const isUndefinedColumn = (e: unknown): boolean => (e as { code?: string } | null)?.code === "42703";

/** Whether `day` ('YYYY-MM-DD') can be a school day at all: Monday to Friday. */
export function isSchoolDay(day: string): boolean {
  if (env.schoolTestFleet != null) return true; // e2e runs on any day
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return dow >= 1 && dow <= 5;
}

/** The network to keep on the day's player_days row, or null when nothing could ever read it. */
export function netForDay(day: string, net: string | undefined): string | null {
  return net && SCHOOL_TODAY.enabled && isSchoolDay(day) ? net : null;
}

/** A network's players who combined on a day, and how many were created on each school device type. */
interface Fleet {
  players: number;
  chromeos: number;
  mac: number;
}

/** The rule on a day's counts (see the header). Exported for tests. */
export function isSchool(day: string, fleet: Fleet): boolean {
  if (!SCHOOL_TODAY.enabled || !isSchoolDay(day)) return false;
  const testFleet = env.schoolTestFleet;
  if (testFleet != null) return fleet.players >= testFleet; // e2e: one address, assorted devices
  return fleet.chromeos >= SCHOOL_TODAY.minFleet || fleet.mac >= SCHOOL_TODAY.minFleet;
}

// ---------------------------------------------------------------- per-instance cache

interface Cached<T> {
  value: Promise<T>;
  until: number;
}

/**
 * One load per key per CACHE_MS, shared by concurrent callers (a classroom loading together asks
 * once); a failed load is not kept. Nothing is cached under the e2e knob, where a test's own
 * combine has to show at once.
 */
function cached<T>(cache: Map<string, Cached<T>>, key: string, nowMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.until > nowMs) return hit.value;
  if (cache.size >= CACHE_MAX) cache.clear();
  const value = load();
  cache.set(key, { value, until: nowMs + (env.schoolTestFleet != null ? 0 : CACHE_MS) });
  value.catch(() => {
    if (cache.get(key)?.value === value) cache.delete(key);
  });
  return value;
}

const fleets = new Map<string, Cached<Fleet>>();
const walls = new Map<string, Cached<WallBody>>();

/** Forget every cached count and wall. Exported for tests. */
export function clearSchoolCache(): void {
  fleets.clear();
  walls.clear();
}

// ---------------------------------------------------------------- the count and the rule

/**
 * The day's players on the network: the partial index player_days_day_net_idx (day, net), then
 * each row's primary key for `combines`. `net IS NOT NULL` is that index's predicate, spelled
 * out so the planner always sees it. Parameters: $1 day, $2 network.
 */
const networkPlayers = (columns: string, limit: number): string =>
  `SELECT ${columns} FROM ${t("player_days")}
    WHERE day = $1::DATE AND net = $2 AND net IS NOT NULL AND combines > 0
    ORDER BY player_id LIMIT ${limit}`;

async function loadFleet(day: string, net: string): Promise<Fleet> {
  try {
    // Bots and throwaway players (a browser that switched to another player) are not alchemists.
    const row = await q1<{ players: string; chromeos: string; mac: string }>(
      `SELECT count(*) AS players,
              count(*) FILTER (WHERE p.acq_ua_class = 'chromeos') AS chromeos,
              count(*) FILTER (WHERE p.acq_ua_class = 'mac') AS mac
         FROM (${networkPlayers("player_id", FLEET_MAX_PLAYERS)}) pd
         INNER LOOKUP JOIN ${t("players")} p ON p.id = pd.player_id
        WHERE p.acq_ua_class IS DISTINCT FROM 'bot' AND p.switched_away_at IS NULL`,
      [day, net],
    );
    return { players: Number(row?.players ?? 0), chromeos: Number(row?.chromeos ?? 0), mac: Number(row?.mac ?? 0) };
  } catch (e) {
    if (isUndefinedColumn(e)) return { players: 0, chromeos: 0, mac: 0 }; // no column yet: nobody is a school
    throw e;
  }
}

/**
 * What bootstrap sends as `school`: the number of alchemists when the request's network is a
 * school on `day`, else null. The requester need not have combined yet. Never throws: a failed
 * lookup only hides the chip.
 */
export async function schoolFor(day: string, net: string, nowMs = Date.now()): Promise<{ players: number } | null> {
  if (!SCHOOL_TODAY.enabled || !isSchoolDay(day)) return null;
  try {
    const fleet = await cached(fleets, `${day}:${net}`, nowMs, () => loadFleet(day, net));
    return isSchool(day, fleet) ? { players: fleet.players } : null;
  } catch (e) {
    console.error("[school] lookup failed", e instanceof Error ? e.message : e);
    return null;
  }
}

// ---------------------------------------------------------------- the wall

/** The wall without the requester's marks: the part every player on the network shares. */
interface WallBody {
  discoveries: number;
  firsts: number;
  elements: ElementDTO[];
}

interface Wall extends WallBody {
  players: number;
}

/**
 * A discovery is "today's" when the player made it by combining since their day began: the
 * day's first counted event (player_days.first_at). A day's first combine writes its discovery
 * just before that event is counted, hence the minute.
 */
const TODAY = `d.source = 'combine' AND d.discovered_at >= pd.first_at - INTERVAL '1 minute'`;

/**
 * Two statements, in parallel. Both start from the day's players on the network (at most
 * WALL_MAX_PLAYERS, by the (day, net) index) and read each one's library by the discoveries
 * primary key (player_id is its prefix; there is no index by time), keeping today's rows. The
 * lookup-join hints pin that shape whatever the statistics say. Measured on the largest
 * network-day so far (54 players, 18,800 library rows, 13,600 of them today): about 65 ms each.
 *
 *  1. The wall: today's rows grouped by element, the newest by when the school first found
 *     them, and only those 72 are looked up in elements. `discoveries` is every today row.
 *  2. World firsts: today's rows whose element this player created today. Only rows whose
 *     element id is at or above the first element made since the day could have begun anywhere
 *     (ids from unique_rowid() rise with time; $3) are looked up in elements, about 1 in 15.
 *
 * Only elements whose name and emoji both pass the school-safety filter are shown: the emoji
 * is the tile's picture until its art is painted.
 */
async function loadWall(day: string, net: string): Promise<WallBody> {
  const players = networkPlayers("player_id, first_at", WALL_MAX_PLAYERS);
  // The earliest moment `day` can be anyone's local date (UTC+14), less TODAY's minute.
  const dayCanBegin = new Date(Date.parse(`${day}T00:00:00Z`) - 14 * 3_600_000 - 60_000).toISOString();
  const [found, firsts] = await Promise.all([
    q<ElementRow & { discoveries: string }>(
      `WITH pd AS (${players}),
       today AS (
         SELECT d.element_id, d.discovered_at
           FROM pd INNER LOOKUP JOIN ${t("discoveries")} d ON d.player_id = pd.player_id
          WHERE ${TODAY}
       ), found AS (
         SELECT element_id, min(discovered_at) AS at, count(*) AS n FROM today GROUP BY element_id
       ), ranked AS (
         SELECT element_id, sum(n) OVER () AS discoveries,
                row_number() OVER (ORDER BY at DESC, element_id DESC) AS rn
           FROM found
       )
       SELECT r.discoveries, ${ELEMENT_COLS}
         FROM ranked r
         LEFT JOIN ${t("elements")} e ON e.id = r.element_id AND e.status = 'active' AND NOT e.is_starter
        WHERE r.rn <= $3
        ORDER BY r.rn`,
      [day, net, WALL_CANDIDATES],
    ),
    q1<{ n: string }>(
      `WITH pd AS (${players})
       SELECT count(*) AS n
         FROM pd
         INNER LOOKUP JOIN ${t("discoveries")} d ON d.player_id = pd.player_id
         INNER LOOKUP JOIN ${t("elements")} e ON e.id = d.element_id
        WHERE ${TODAY}
          AND d.element_id >= (SELECT x.id FROM ${t("elements")} x WHERE x.created_at >= $3::TIMESTAMPTZ ORDER BY x.created_at LIMIT 1)
          AND e.discovered_by = d.player_id AND e.created_at >= pd.first_at - INTERVAL '1 minute' AND e.status = 'active'`,
      [day, net, dayCanBegin],
    ),
  ]);
  return {
    discoveries: Number(found[0]?.discoveries ?? 0),
    firsts: Number(firsts?.n ?? 0),
    elements: found
      .filter((row) => row.id != null && isSchoolSafe(row.name) && emojiSafety(row.emoji).ok)
      .slice(0, WALL_TILES)
      .map(toElementDTO),
  };
}

/**
 * The wall for the request's network, or null when it is not a school on `day` (the rule is
 * checked again here, with the same cached count as bootstrap). A database failure throws.
 *
 * A cached count that fails the rule is counted once more before the answer is no. The player
 * asking has the chip, so some instance has already counted a school: this instance's count can
 * be up to a minute old, from before the class reached the floor, and the client drops the chip
 * on a no. Players asking together share the one new count.
 */
export async function schoolWall(day: string, net: string, nowMs = Date.now()): Promise<Wall | null> {
  if (!SCHOOL_TODAY.enabled || !isSchoolDay(day)) return null;
  const key = `${day}:${net}`;
  const load = () => loadFleet(day, net);
  const kept = fleets.get(key);
  let fleet = await cached(fleets, key, nowMs, load);
  if (!isSchool(day, fleet) && kept && kept.until > nowMs) {
    if (fleets.get(key) === kept) fleets.delete(key); // unless another request has already replaced it
    fleet = await cached(fleets, key, nowMs, load);
  }
  if (!isSchool(day, fleet)) return null;
  const body = await cached(walls, key, nowMs, () => loadWall(day, net));
  return { players: fleet.players, ...body };
}

/** Which of `ids` the player has: the wall's per-requester marks (primary-key lookups, never cached). */
export async function ownedAmong(playerId: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await q<{ element_id: string }>(
    `SELECT element_id FROM ${t("discoveries")} WHERE player_id = $1 AND element_id = ANY($2::INT8[])`,
    [playerId, ids],
  );
  return new Set(rows.map((r) => r.element_id));
}

// ---------------------------------------------------------------- forgetting old networks

/** A day's network is kept this many days back from today (UTC); "today" is never more than one day behind UTC anywhere. */
const NET_KEEP_DAYS = 2;
const SWEEP_ODDS = 1 / 50;
const SWEEP_BATCH = 500;

/**
 * A day's network is needed only while that day can be "today". About one call in 50 (page
 * loads and wall requests call this) clears it from up to SWEEP_BATCH rows more than
 * NET_KEEP_DAYS days old, in one statement on the (day, net) index. It runs whether or not the
 * feature is on, so switching it off still empties the column. Best-effort: never throws.
 *
 * Then the place ledger (places.ts) writes the days that are over and not yet written, while
 * their networks are still here. The clearing goes first so that it never waits on the ledger:
 * the two touch different days (the ledger only days still kept, NET_KEEP_DAYS back and newer),
 * so the order loses nothing. The ledger never throws either.
 */
export async function sweepOldNets(random = Math.random(), now = new Date()): Promise<void> {
  if (random >= SWEEP_ODDS) return;
  try {
    await q(`UPDATE ${t("player_days")} SET net = NULL WHERE day < $1::DATE AND net IS NOT NULL LIMIT ${SWEEP_BATCH}`, [
      addDays(utcDay(now), -NET_KEEP_DAYS),
    ]);
  } catch (e) {
    if (!isUndefinedColumn(e)) console.error("[school] old networks not cleared", e instanceof Error ? e.message : e);
  }
  await capturePlaces(now);
}
