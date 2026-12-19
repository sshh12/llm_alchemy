// The place ledger: which networks are one place, kept as counts after the day's networks are
// gone. A place is a school, or the schools of a district behind several networks; the
// check-in groups networks into places (scripts/analytics/places.ts) and reads from them how
// many places there are, the largest, the district and a place that went silent.
//
// WHAT IS KEPT. player_days.net (the keyed hash of the network of a player's day, see
// school.ts) is cleared about two days after the day, so the history has to be written before
// that. Once a day is over everywhere (12:00 UTC the next day), the first sweep to run
// (sweepOldNets, about 1 page load or wall request in 50) writes for that day:
//   - place_edges(day, net_a, net_b, n): pairs of networks one player joined that day, and how
//     many players did. A player's day holds one network, so the pair is the network the player
//     was created on (players.created_ip_hash) and the network of the day, when they differ.
//     Only "glue" players make a pair: created on a Chromebook or an Apple device (the school
//     devices of the school rule), who combined that day, with their last event of the day
//     between 12:00 and 22:00 UTC (US school hours). Home and phone networks rarely pass.
//   - place_nets(day, net, mixing, new, school_dev, last_at): for each network that is either
//     side of a glue player that day and had players combining on it: how many combined there,
//     how many of those were new that day (no earlier day of play), how many were glue players,
//     and the latest event among them (only where two or more combined: one player's last event
//     is not kept).
// Keyed hashes and counts only: no player id, no device or referrer of anyone, no raw address.
// But a pair with n = 1 can be matched back to the one player created on that network who played
// that day (players.created_ip_hash, player_days), and so tells that player's network of the
// day, which school.ts clears after two days. So pairs are kept only EDGE_KEEP_DAYS days, as
// long as the check-in reads them (the networks of the last 7 local days are joined through
// them), and the privacy page says so. place_nets rows are kept PLACE_KEEP_DAYS days (the
// check-in's usual days). The same sweep deletes older ones.
//
// ONCE A DAY. A meta row places:captured:<day> is written in the same transaction as the day's
// rows, so a day is written once even when several instances sweep together; it later holds
// how many rows were written. A meta row places:off stops the capture (deletion goes on):
//   UPSERT INTO alchemy.meta (key, value) VALUES ('places:off', 'true')
// A failed capture is logged and tried again by a later sweep while the day's networks last.
// It never fails a request: the sweep runs after the response and never throws.
import { addDays, utcDay } from "../../src/shared/dates.ts";
import { q, t, withTx } from "../db.ts";

export const PLACES_OFF_KEY = "places:off";
export const capturedKey = (day: string): string => `places:captured:${day}`;
/** Rows of place_nets (and the meta rows) are kept this many days. */
export const PLACE_KEEP_DAYS = 35;
/**
 * Rows of place_edges are kept this many days: the check-in joins the networks of the 7 local
 * days up to the last complete one (at most two days behind UTC), so it reads pairs back to 8
 * days before today, and one day more is slack.
 */
export const EDGE_KEEP_DAYS = 9;
/** US school hours in UTC: a glue player's last event of the day falls in [from, to). */
export const SCHOOL_HOURS_UTC = { from: 12, to: 22 } as const;
/** Most player_days rows one capture reads (a school day had about 600 combining players in 2026-12). */
const CAPTURE_MAX_ROWS = 20_000;
/** Most rows one retention statement deletes. */
const DELETE_BATCH = 2_000;
/** The day's networks are cleared from rows more than this many days behind UTC (school.ts NET_KEEP_DAYS). */
const NET_KEEP_DAYS = 2;
/** After a missing table (migration 0016 not applied), the capture is not tried again on this instance for this long. */
const MISSING_WAIT_MS = 60 * 60_000;

/** Postgres undefined_table: migration 0016 is not applied yet. */
const isUndefinedTable = (e: unknown): boolean => (e as { code?: string } | null)?.code === "42P01";

const isWeekday = (day: string): boolean => {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return dow >= 1 && dow <= 5;
};

/**
 * The days to write at `now`, oldest first: the last day that is over in every time zone
 * (12:00 UTC the next day) and the one before it, while their networks are still kept, and only
 * Monday to Friday (player_days.net is written on no other day). Exported for tests.
 */
export function daysToCapture(now: Date): string[] {
  const over = utcDay(new Date(now.getTime() - 36 * 3_600_000));
  const kept = addDays(utcDay(now), -NET_KEEP_DAYS);
  return [addDays(over, -1), over].filter((day) => day >= kept && isWeekday(day));
}

/**
 * The day's combining players with a network ($1 day), each with their network, the one they
 * were created on, whether they were new that day and whether they glue ($2 and $3: the
 * school hours of the day). Throwaway players and bots are left out. Read by the (day, net)
 * index, then each player's primary key.
 */
const mixers = (): string =>
  `pd AS (
     SELECT d.player_id, d.net, d.last_at FROM ${t("player_days")} d
      WHERE d.day = $1::DATE AND d.net IS NOT NULL AND d.combines > 0
      ORDER BY d.player_id LIMIT ${CAPTURE_MAX_ROWS}
   ), m AS (
     SELECT pd.net, pd.last_at, p.created_ip_hash AS home,
            p.legacy_user_id IS NULL AND NOT EXISTS (SELECT 1 FROM ${t("player_days")} x WHERE x.player_id = pd.player_id AND x.day < $1::DATE) AS new,
            p.acq_ua_class IN ('chromeos', 'mac') AND pd.last_at >= $2::TIMESTAMPTZ AND pd.last_at < $3::TIMESTAMPTZ AS glue
       FROM pd INNER LOOKUP JOIN ${t("players")} p ON p.id = pd.player_id
      WHERE p.acq_ua_class IS DISTINCT FROM 'bot' AND p.switched_away_at IS NULL
   )`;

/** The day's pairs. Parameters: $1 day, $2 and $3 the school hours. */
export const edgesSql = (): string =>
  `WITH ${mixers()}
   INSERT INTO ${t("place_edges")} (day, net_a, net_b, n)
   SELECT $1::DATE, least(net, home), greatest(net, home), count(*)
     FROM m WHERE glue AND home IS NOT NULL AND home <> net
    GROUP BY 2, 3
   ON CONFLICT DO NOTHING
   RETURNING 1`;

/** The day's counts per network. Parameters: $1 day, $2 and $3 the school hours. */
export const netsSql = (): string =>
  `WITH ${mixers()}, g AS (
     SELECT net FROM m WHERE glue
     UNION SELECT home FROM m WHERE glue AND home IS NOT NULL
   )
   INSERT INTO ${t("place_nets")} (day, net, mixing, new, school_dev, last_at)
   SELECT $1::DATE, m.net, count(*), count(*) FILTER (WHERE m.new), count(*) FILTER (WHERE m.glue), CASE WHEN count(*) >= 2 THEN max(m.last_at) END
     FROM m WHERE m.net IN (SELECT net FROM g)
    GROUP BY m.net
   ON CONFLICT DO NOTHING
   RETURNING 1`;

/** Days this instance has seen written, so it does not ask again. */
const done = new Set<string>();
let missingUntil = 0;
let prunedOn: string | null = null;

/** Forget what this instance has seen. Exported for tests. */
export function resetPlaces(): void {
  done.clear();
  missingUntil = 0;
  prunedOn = null;
}

/** Write one day, unless it is written or the ledger is off. Answers whether this call wrote it. */
async function captureDay(day: string): Promise<boolean> {
  const hour = (h: number) => new Date(Date.parse(`${day}T00:00:00Z`) + h * 3_600_000).toISOString();
  const params = [day, hour(SCHOOL_HOURS_UTC.from), hour(SCHOOL_HOURS_UTC.to)];
  return withTx(async (c) => {
    // The claim: the day's meta row, unless it exists or the switch is on. Another instance
    // writing the same day waits on the row and then finds it.
    const claimed = await q(
      `INSERT INTO ${t("meta")} (key, value)
       SELECT $1, '{}'::JSONB WHERE NOT EXISTS (SELECT 1 FROM ${t("meta")} WHERE key = $2)
       ON CONFLICT (key) DO NOTHING RETURNING key`,
      [capturedKey(day), PLACES_OFF_KEY],
      c,
    );
    if (claimed.length === 0) return false;
    const edges = await q(edgesSql(), params, c);
    const nets = await q(netsSql(), params, c);
    await q(`UPDATE ${t("meta")} SET value = jsonb_build_object('edges', $2::INT8, 'nets', $3::INT8), updated_at = now() WHERE key = $1`, [
      capturedKey(day),
      edges.length,
      nets.length,
    ], c);
    return true;
  });
}

/** Delete pairs older than EDGE_KEEP_DAYS and other rows older than PLACE_KEEP_DAYS, in bounded statements on each table's day prefix. */
async function prune(today: string): Promise<void> {
  const cutoff = addDays(today, -PLACE_KEEP_DAYS);
  await q(`DELETE FROM ${t("place_edges")} WHERE day < $1::DATE LIMIT ${DELETE_BATCH}`, [addDays(today, -EDGE_KEEP_DAYS)]);
  await q(`DELETE FROM ${t("place_nets")} WHERE day < $1::DATE LIMIT ${DELETE_BATCH}`, [cutoff]);
  await q(`DELETE FROM ${t("meta")} WHERE key >= $1 AND key < $2 LIMIT ${DELETE_BATCH}`, [capturedKey(""), capturedKey(cutoff)]);
}

/**
 * The ledger's part of the sweep: write the days that are over and not yet written, then, once
 * a UTC day per instance, delete old rows. One primary-key read of meta when there is nothing
 * to do. Never throws.
 */
export async function capturePlaces(now = new Date()): Promise<void> {
  if (Date.now() < missingUntil) return;
  try {
    const days = daysToCapture(now).filter((day) => !done.has(day));
    if (days.length > 0) {
      const keys = [PLACES_OFF_KEY, ...days.map(capturedKey)];
      const found = new Set((await q<{ key: string }>(`SELECT key FROM ${t("meta")} WHERE key = ANY($1::STRING[])`, [keys])).map((r) => r.key));
      if (!found.has(PLACES_OFF_KEY)) {
        for (const day of days) {
          if (!found.has(capturedKey(day))) await captureDay(day);
          done.add(day);
        }
      }
    }
    const today = utcDay(now);
    if (prunedOn !== today) {
      await prune(today);
      prunedOn = today;
    }
  } catch (e) {
    if (isUndefinedTable(e)) {
      missingUntil = Date.now() + MISSING_WAIT_MS; // nothing to write to yet, and nothing to report
      return;
    }
    console.error("[places] ledger not written", e instanceof Error ? e.message : e);
  }
}
