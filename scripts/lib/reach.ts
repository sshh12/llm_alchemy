// Reach: the share of recent v2 players who made an element ON THEIR OWN (through a combine,
// outside the days it was a challenge target). It is the main input of the daily-challenge score
// (scripts/lib/challengeModel.ts).
//
// Cohort (at `asOf`): v2 players (legacy_user_id NULL), not bots, not switched away as of asOf,
// created in [asOf - 28d, asOf), with at least one combine discovery before asOf.
//   reach = owners / (N · (1 - window share))
// Target windows: for every day D an element was a target (any tier), its discoveries in
// [D 00:00 UTC, D + 36 h) do not count, and the denominator shrinks by the share of all cohort
// combine discoveries that fall inside those windows (capped at 0.9).
//
// loadReachInputs runs four read-only queries over the cohort's discoveries (~0.3M rows, a few
// seconds; discoveries is keyed by player_id, so the legacy libraries are never scanned).
// computeReach is the pure arithmetic (tested).
import type pg from "pg";
import { addDays } from "../../src/shared/dates.ts";
import { REACH_FLOOR } from "./challengeModel.ts";

export interface ReachInputs {
  /** ISO instant the measure is taken at (exclusive upper bound for discoveries). */
  asOf: string;
  /** Cohort size. */
  cohortN: number;
  /** Per element: cohort owners outside its target windows. */
  owners: ReadonlyMap<string, number>;
  /** Cohort combine discoveries per UTC hour ('YYYY-MM-DDTHH'), for the window shares. */
  hourly: ReadonlyMap<string, number>;
  /** Per element: the target days (any tier) whose 36 h window can overlap the cohort's discoveries. */
  windows: ReadonlyMap<string, readonly string[]>;
}

export interface Reach {
  asOf: string;
  cohortN: number;
  /** Reach per element (floored at REACH_FLOOR, capped at 1); missing = REACH_FLOOR. */
  reach: ReadonlyMap<string, number>;
}

const WINDOW_HOURS = 36;
export const MAX_WINDOW_SHARE = 0.9;
const COHORT_DAYS = 28;
/** Target days this far back can still overlap the cohort's discoveries (28 days + the 36 h window, rounded up). */
const WINDOW_LOOKBACK_DAYS = COHORT_DAYS + 2;

const hourKey = (ms: number) => new Date(ms).toISOString().slice(0, 13);

/** Share of the cohort's `total` combine discoveries inside the 36 h windows of `days`. */
export function windowShare(days: readonly string[], hourly: ReachInputs["hourly"], total: number): number {
  if (total <= 0 || days.length === 0) return 0;
  let s = 0;
  for (const day of new Set(days)) {
    const t0 = Date.parse(`${day}T00:00:00Z`);
    for (let h = 0; h < WINDOW_HOURS; h++) s += hourly.get(hourKey(t0 + h * 3_600_000)) ?? 0;
  }
  return Math.min(MAX_WINDOW_SHARE, s / total);
}

const clampReach = (x: number) => Math.min(1, Math.max(REACH_FLOOR, x));

/** Pure: reach per element from the loaded counts (see the top of the file). */
export function computeReach(inp: ReachInputs): Reach {
  let total = 0;
  for (const n of inp.hourly.values()) total += n;
  const reach = new Map<string, number>();
  for (const [id, owners] of inp.owners) {
    if (inp.cohortN > 0 && owners > 0) reach.set(id, clampReach(owners / (inp.cohortN * (1 - windowShare(inp.windows.get(id) ?? [], inp.hourly, total)))));
  }
  return { asOf: inp.asOf, cohortN: inp.cohortN, reach };
}

/** reach lookup with the floor for elements nobody in the cohort made. */
export const reachOf = (m: ReadonlyMap<string, number>, id: string): number => m.get(id) ?? REACH_FLOOR;

// $1 = asOf in every query below.
const COHORT_SQL = (s: string) => `
  cohort AS (
    SELECT p.id FROM ${s}.players p
     WHERE p.legacy_user_id IS NULL AND coalesce(p.acq_ua_class, '') <> 'bot'
       AND (p.switched_away_at IS NULL OR p.switched_away_at >= $1::TIMESTAMPTZ)
       AND p.created_at >= $1::TIMESTAMPTZ - INTERVAL '${COHORT_DAYS} days' AND p.created_at < $1::TIMESTAMPTZ
       AND EXISTS (SELECT 1 FROM ${s}.discoveries d WHERE d.player_id = p.id AND d.source = 'combine' AND d.discovered_at < $1::TIMESTAMPTZ)
  )`;

const TARGETS_SQL = (s: string) => `
  (SELECT easy_id AS id, day FROM ${s}.challenges UNION ALL
   SELECT hard_id, day FROM ${s}.challenges UNION ALL
   SELECT expert_id, day FROM ${s}.challenges)`;

const OWNERS_SQL = (s: string) => `
WITH ${COHORT_SQL(s)}, tw AS (
  SELECT id, day FROM ${TARGETS_SQL(s)} t
   WHERE day >= ($1::TIMESTAMPTZ - INTERVAL '${WINDOW_LOOKBACK_DAYS} days')::DATE AND day <= $1::TIMESTAMPTZ::DATE
)
SELECT d.element_id::STRING AS id, count(*) AS owners
  FROM ${s}.discoveries d JOIN cohort c ON c.id = d.player_id
 WHERE d.source = 'combine' AND d.discovered_at < $1::TIMESTAMPTZ
   AND NOT EXISTS (SELECT 1 FROM tw WHERE tw.id = d.element_id
                     AND d.discovered_at >= tw.day::TIMESTAMPTZ
                     AND d.discovered_at <  tw.day::TIMESTAMPTZ + INTERVAL '${WINDOW_HOURS} hours')
 GROUP BY 1`;

const COUNT_SQL = (s: string) => `
WITH ${COHORT_SQL(s)}
SELECT count(*) AS n FROM cohort`;

const HOURLY_SQL = (s: string) => `
WITH ${COHORT_SQL(s)}
SELECT (d.discovered_at AT TIME ZONE 'UTC')::DATE::STRING AS day, extract(hour FROM d.discovered_at AT TIME ZONE 'UTC')::INT AS hr, count(*) AS n
  FROM ${s}.discoveries d JOIN cohort c ON c.id = d.player_id
 WHERE d.source = 'combine' AND d.discovered_at < $1::TIMESTAMPTZ
 GROUP BY 1, 2`;

/**
 * Read the counts computeReach needs, at `asOf` (default now). `db` should be a client inside a
 * READ ONLY transaction so the queries see one snapshot.
 */
export async function loadReachInputs(db: pg.Pool | pg.PoolClient, schema: string, asOf: Date = new Date()): Promise<ReachInputs> {
  const at = asOf.toISOString();
  const own = await db.query<{ id: string; owners: string }>(OWNERS_SQL(schema), [at]);
  const cnt = await db.query<{ n: string }>(COUNT_SQL(schema), [at]);
  const hr = await db.query<{ day: string; hr: number; n: string }>(HOURLY_SQL(schema), [at]);
  const asOfDay = at.slice(0, 10);
  const win = await db.query<{ id: string; day: string }>(
    `SELECT id::STRING AS id, day::STRING AS day FROM ${TARGETS_SQL(schema)} t WHERE day >= $1::DATE AND day <= $2::DATE`,
    [addDays(asOfDay, -WINDOW_LOOKBACK_DAYS), asOfDay],
  );
  const windows = new Map<string, string[]>();
  for (const r of win.rows) windows.set(r.id, [...(windows.get(r.id) ?? []), r.day]);
  return {
    asOf: at,
    cohortN: Number(cnt.rows[0]?.n ?? 0),
    owners: new Map(own.rows.map((r) => [r.id, Number(r.owners)])),
    hourly: new Map(hr.rows.map((r) => [`${r.day}T${String(r.hr).padStart(2, "0")}`, Number(r.n)])),
    windows,
  };
}
