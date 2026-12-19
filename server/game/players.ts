// Player lifecycle: creation, legacy adoption + inventory import, library, stats.
import { MAX_LEGACY_IDS, type Acquisition, type BootEntry } from "../../src/shared/api.ts";
import { emojiSafety, isNameDenied, isSchoolSafe } from "../../src/shared/schoolSafety.ts";
import type { UaClass } from "../ua.ts";
import { q, q1, t, withTx } from "../db.ts";
import { bumpStat } from "../ratelimit.ts";
import { PLAYER_COLS, type PlayerRow } from "../session.ts";
import { ELEMENT_COLS, isElementId, type ElementRow, type LibraryRow } from "./dto.ts";
import { netForDay } from "./school.ts";

/** Imports allowed per player (the client imports once; this tolerates a couple of retries). */
export const MAX_LEGACY_IMPORTS = 3;

/** 'alchemy:<uuid>', or a bare <uuid> for the earliest players (the prefix arrived 2023-05-23). */
const LEGACY_USER_RE = /^(?:alchemy:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isLegacyUserId(s: unknown): s is string {
  return typeof s === "string" && LEGACY_USER_RE.test(s);
}

/** Analytics captured once, when a player is created (players.acq_*). */
export interface PlayerOrigin {
  /** First-touch acquisition from the page head (referrer host, landing path, UTM tags). */
  acq?: Acquisition;
  /** Coarse platform of the creating browser (server/ua.ts). */
  uaClass?: UaClass;
  /**
   * Touch screen (BootstrapHint.touch, migration 0009). Unknown = NULL. The other 0009 hint
   * columns, acq_wide and acq_prior_local, keep their old rows and are no longer written.
   */
  touch?: boolean;
  /**
   * The bits of the proof-of-work challenge that created the player (server/pow.ts POW_DRAW,
   * migration 0017): 12 or 16 while the draw runs. Unknown = NULL.
   */
  powBits?: number;
}

/** Postgres undefined_column: a migration this code writes to is not applied yet. */
const isUndefinedColumn = (e: unknown): boolean => (e as { code?: string } | null)?.code === "42703";

/** Create a player (with its origin, if known) and give them the starters, in one statement. */
export async function createPlayer(ipHash: string, origin: PlayerOrigin = {}): Promise<PlayerRow> {
  const { acq, uaClass, touch, powBits } = origin;
  const params = [ipHash, acq?.ref || null, acq?.path ?? null, acq?.src || null, acq?.med || null, acq?.cmp || null, uaClass ?? null, touch ?? null];
  const insert = (withPowBits: boolean) =>
    q1<PlayerRow>(
      `WITH p AS (
         INSERT INTO ${t("players")}
           (created_ip_hash, last_seen_at, acq_referrer, acq_landing, acq_utm_source, acq_utm_medium, acq_utm_campaign, acq_ua_class, acq_touch${
             withPowBits ? ", pow_bits" : ""
           })
         VALUES ($1, now(), $2, $3, $4, $5, $6, $7, $8::BOOL${withPowBits ? ", $9::INT2" : ""})
         RETURNING ${PLAYER_COLS}
       ), s AS (
         INSERT INTO ${t("discoveries")} (player_id, element_id, source)
         SELECT p.id, e.id, 'starter' FROM p, ${t("elements")} e WHERE e.is_starter
         ON CONFLICT DO NOTHING
         RETURNING element_id -- CockroachDB requires RETURNING in data-modifying CTEs
       )
       SELECT * FROM p`,
      withPowBits ? [...params, powBits ?? null] : params,
    );
  let row: PlayerRow | undefined;
  try {
    row = await insert(true);
  } catch (e) {
    // Migration 0017 not applied yet (a deploy that raced it): create the player without its
    // proof-of-work bits rather than fail. One statement, so the failed attempt left nothing behind.
    if (!isUndefinedColumn(e)) throw e;
    row = await insert(false);
  }
  if (!row) throw new Error("player insert returned no row");
  return row;
}

export interface LegacyClaim {
  /** The legacy player, when this request bound it (first claim) or re-presented its claim token. */
  player?: PlayerRow;
  /** True when the legacy player exists but is bound to another browser (or was adopted before claims). */
  claimed: boolean;
}

/**
 * Adopt-once. The 2023 app published every element's creator id, so a legacy user id is not a
 * secret: the first browser to present it binds the player (storing the sha256 of its claim
 * token), and afterwards only a request carrying that same token adopts it again (a retry whose
 * response was lost, or the same browser after its cookie was cleared). Players the earlier code
 * already adopted (it always imported: legacy_imported_at set) are never adopted again. A player
 * only reached via a transfer code (e.g. the owner peeking) stays claimable by its original
 * browser. One atomic statement, so two racing browsers cannot both win.
 */
export async function claimLegacyPlayer(legacyUserId: string, claimHash: string | null): Promise<LegacyClaim> {
  const player = await q1<PlayerRow>(
    `UPDATE ${t("players")}
        SET legacy_claimed_at = COALESCE(legacy_claimed_at, now()),
            legacy_claim_hash = COALESCE(legacy_claim_hash, $2::STRING),
            last_seen_at = now()
      WHERE legacy_user_id = $1
        AND ((legacy_claimed_at IS NULL AND legacy_imported_at IS NULL)
          OR (legacy_claim_hash IS NOT NULL AND legacy_claim_hash = $2::STRING))
      RETURNING ${PLAYER_COLS}`,
    [legacyUserId, claimHash],
  );
  if (player) return { player, claimed: false };
  return { claimed: await legacyPlayerExists(legacyUserId) };
}

/** True when the backfill created a player for this legacy user id. */
export async function legacyPlayerExists(legacyUserId: string): Promise<boolean> {
  return (await q1(`SELECT 1 FROM ${t("players")} WHERE legacy_user_id = $1`, [legacyUserId])) !== undefined;
}

/**
 * Legacy players are backfilled without starter rows; add them on adoption (idempotent). They
 * are dated at the player's creation, not now(), so they never show up as "new".
 */
export async function ensureStarters(playerId: string): Promise<void> {
  await q(
    `INSERT INTO ${t("discoveries")} (player_id, element_id, source, discovered_at)
     SELECT p.id, e.id, 'starter', p.created_at
       FROM ${t("elements")} e, ${t("players")} p
      WHERE e.is_starter AND p.id = $1
     ON CONFLICT DO NOTHING`,
    [playerId],
  );
}

/** What a bootstrap knows about this page load (BootstrapHint), for the player's analytics rows. */
export interface LoadSignals {
  /** Running as an installed app: stamps players.standalone_at the first time. */
  standalone?: boolean;
  /** How the page was reached: player_days.entry, kept from the day's first load that sent one. */
  entry?: BootEntry;
  /**
   * A resumed tab's silent new-day refresh, not a page load: last_seen_at moves but no load is
   * counted, so a tab that is merely shown again on a new day writes no player_days row (that
   * would count as a return day). The day is counted by the next combine or real load.
   */
  refresh?: boolean;
  /** The request's network (server/http.ts ipHash): player_days.net, for "Your school today". */
  net?: string;
}

/** `day`: the player's local calendar day (resolveDay of the client date), for player_days. */
export async function touchPlayer(playerId: string, day: string, signals: LoadSignals = {}): Promise<void> {
  await Promise.all([
    // Bookkeeping: a failed stamp must not fail the page load (countActivity never throws).
    markSeen(playerId, signals.standalone === true).catch((e: unknown) => console.warn(`[bootstrap] last_seen not stamped: ${(e as Error).message}`)),
    ...(signals.refresh ? [] : [countActivity(playerId, "loads", day, signals.entry, signals.net)]),
  ]);
}

/**
 * last_seen_at on every load. An installed-app load also stamps standalone_at, once (COALESCE),
 * in the same statement, since the row is written anyway: no extra write per load.
 */
async function markSeen(playerId: string, standalone: boolean): Promise<void> {
  const plain = `UPDATE ${t("players")} SET last_seen_at = now() WHERE id = $1`;
  if (!standalone) {
    await q(plain, [playerId]);
    return;
  }
  try {
    await q(`UPDATE ${t("players")} SET last_seen_at = now(), standalone_at = COALESCE(standalone_at, now()) WHERE id = $1`, [playerId]);
  } catch (e) {
    if (!isUndefinedColumn(e)) throw e; // 0009 not applied yet: lose the stamp, not the load
    await q(plain, [playerId]);
  }
}

/** player_days timing (migration 0009): a pause longer than this starts a new session that day. */
export const SESSION_GAP = "30 minutes";
/** Gaps up to this between two counted events count as active time; longer ones as idle. */
export const ACTIVE_GAP = "5 minutes";

/**
 * The player_days upsert. On the day's first event: first_at = last_at = now(), sessions = 1.
 * After that each event moves last_at, opens a new session after a pause over SESSION_GAP, adds
 * the gap to active_secs when it is at most ACTIVE_GAP, and keeps the first entry it was given
 * (only bootstraps know one). A row begun before 0009 has no first_at or last_at: it gets a
 * last_at but no sessions or active time, and analyses skip rows without first_at.
 * `withNet` (migration 0012, timed only) also sets net to the network this event came from
 * ($4), so the row always names the player's latest network of the day.
 * Exported for tests.
 */
export function activitySql(what: "loads" | "combines", timed: boolean, withNet = false): string {
  if (!timed) {
    return `INSERT INTO ${t("player_days")} AS pd (player_id, day, ${what}) VALUES ($1, $2::DATE, 1)
       ON CONFLICT (player_id, day) DO UPDATE SET ${what} = pd.${what} + 1`;
  }
  return `INSERT INTO ${t("player_days")} AS pd (player_id, day, ${what}, first_at, last_at, sessions, entry${withNet ? ", net" : ""})
       VALUES ($1, $2::DATE, 1, now(), now(), 1, $3::STRING${withNet ? ", $4::STRING" : ""})
       ON CONFLICT (player_id, day) DO UPDATE SET
         ${what} = pd.${what} + 1,
         sessions = pd.sessions + CASE WHEN now() - pd.last_at > INTERVAL '${SESSION_GAP}' THEN 1 ELSE 0 END,
         active_secs = pd.active_secs + CASE
           WHEN now() - pd.last_at BETWEEN INTERVAL '0 seconds' AND INTERVAL '${ACTIVE_GAP}'
           THEN extract(epoch FROM now() - pd.last_at)::INT4 ELSE 0 END,
         last_at = greatest(pd.last_at, now()),
         entry = COALESCE(pd.entry, excluded.entry)${withNet ? ",\n         net = excluded.net" : ""}`;
}

/** While the statement with player_days.net last hit undefined_column: leave net out until then. */
let netColumnMissingUntil = 0;

/**
 * Count one load or combine in the player's player_days row for `day`, their LOCAL calendar day
 * (the validated client date, as daily challenges use): a US evening session is one day, not
 * split at UTC midnight, with the day's timing (activitySql). Cohort day = a player's first
 * player_days.day; D1/D7 = activity on that day + 1 / + 7. One statement, no extra round trip.
 * `net` (the request's network hash) is kept on the row only on days it can be used
 * (server/game/school.ts netForDay). Each migration the statement needs (0012, then 0009) is
 * dropped in turn on undefined_column, so a late migration never loses the count; after such a
 * miss this instance leaves net out for a minute, so combines do not pay for a failed statement
 * each.
 * Analytics must never affect gameplay: a failure is logged, not thrown.
 */
export async function countActivity(
  playerId: string,
  what: "loads" | "combines",
  day: string,
  entry?: BootEntry,
  net?: string,
): Promise<void> {
  const timed = [playerId, day, entry ?? null];
  const attempts: [sql: string, params: unknown[]][] = [
    [activitySql(what, true), timed],
    [activitySql(what, false), [playerId, day]], // 0009 not applied yet: count, untimed
  ];
  const stored = Date.now() >= netColumnMissingUntil ? netForDay(day, net) : null;
  if (stored) attempts.unshift([activitySql(what, true, true), [...timed, stored]]);
  try {
    for (const [i, [sql, params]] of attempts.entries()) {
      try {
        await q(sql, params);
        return;
      } catch (e) {
        if (!isUndefinedColumn(e) || i === attempts.length - 1) throw e;
        if (stored && i === 0) netColumnMissingUntil = Date.now() + 60_000; // 0012 not applied yet
      }
    }
  } catch (e) {
    console.error(`[activity] ${what} not counted`, e instanceof Error ? e.message : e);
  }
}

export interface LegacyImportResult {
  /** Non-starter elements from the inventory that are now in the library. */
  imported: number;
  /** Inventory ids that could not be restored (unknown, quarantined or malformed). */
  skipped: number;
}

/** The result for an inventory that is not imported: every requested id counts as skipped. */
export function notImported(legacyIds: readonly unknown[]): LegacyImportResult {
  return { imported: 0, skipped: new Set(legacyIds.map(String)).size };
}

/**
 * Import a 2023-app inventory (legacy element ids) into the library. Ids map through
 * legacy_element_map (aliases resolve to their active twin); unknown ids are skipped. At most
 * MAX_LEGACY_IDS ids and MAX_LEGACY_IMPORTS imports per player; the count check and increment
 * are atomic with the insert.
 *
 * Elements a purge quarantined ('review', restorable) or cut off ('orphaned', revived by combine)
 * are imported too, because the client sends its inventory only once: every reader of
 * discoveries filters on active elements, so they stay hidden until they come back. The counts
 * cover active elements only, matching what the player sees. 'legacy-filter' spam never returns
 * and is skipped.
 *
 * Rows are dated when the element was made (for a legacy player, no earlier than the player's
 * own creation), never now(): an old library must not show up as "new". Rows the backfill
 * already wrote keep their (older) date.
 */
export async function importLegacy(playerId: string, legacyIds: readonly unknown[]): Promise<LegacyImportResult> {
  const ids = [...new Set(legacyIds.filter(isElementId))].slice(0, MAX_LEGACY_IDS);
  const requested = new Set(legacyIds.map(String)).size;
  if (ids.length === 0) return notImported(legacyIds);
  return withTx(async (c) => {
    const claimed = await q(
      `UPDATE ${t("players")}
          SET legacy_import_count = legacy_import_count + 1, legacy_imported_at = now()
        WHERE id = $1 AND legacy_import_count < $2
        RETURNING id`,
      [playerId, MAX_LEGACY_IMPORTS],
      c,
    );
    if (claimed.length === 0) return notImported(legacyIds);
    const row = await q1<{ mapped_ids: string; elements: string }>(
      `WITH mapped AS (
         SELECT m.legacy_id, m.element_id, e.is_starter, e.created_at, e.status = 'active' AS active
           FROM ${t("legacy_element_map")} m
           JOIN ${t("elements")} e
             ON e.id = m.element_id AND (e.status = 'active' OR e.quarantine_reason IN ('review', 'orphaned'))
          WHERE m.legacy_id = ANY($2::INT8[])
       ), ins AS (
         INSERT INTO ${t("discoveries")} (player_id, element_id, source, discovered_at)
         SELECT p.id, u.element_id, 'legacy',
                LEAST(now(), CASE WHEN p.legacy_user_id IS NOT NULL THEN GREATEST(p.created_at, u.created_at) ELSE u.created_at END)
           FROM (SELECT DISTINCT element_id, created_at FROM mapped) AS u, ${t("players")} p
          WHERE p.id = $1::INT8
         ON CONFLICT DO NOTHING
         RETURNING element_id
       )
       SELECT (SELECT count(*) FROM mapped WHERE active) AS mapped_ids,
              (SELECT count(DISTINCT element_id) FROM mapped WHERE active AND NOT is_starter) AS elements,
              (SELECT count(*) FROM ins) AS inserted -- reading ins keeps the insert explicit`,
      [playerId, ids],
      c,
    );
    return { imported: Number(row?.elements ?? 0), skipped: requested - Number(row?.mapped_ids ?? 0) };
  });
}

/**
 * The player's library: active elements, oldest discovery first. An element whose name is on
 * NAME_DENY (src/shared/schoolSafety.ts) is left out, so the player no longer sees it; the
 * discovery row stays and the tile comes back if the name leaves the list.
 */
export async function library(playerId: string): Promise<LibraryRow[]> {
  const rows = await q<LibraryRow>(
    `SELECT ${ELEMENT_COLS}, e.discovered_by, d.discovered_at
       FROM ${t("discoveries")} d
       JOIN ${t("elements")} e ON e.id = d.element_id
      WHERE d.player_id = $1 AND e.status = 'active'
      ORDER BY d.discovered_at, e.id`,
    [playerId],
  );
  return rows.filter((row) => !isNameDenied(row.name));
}

export async function countFirsts(playerId: string): Promise<number> {
  const row = await q1<{ n: string }>(
    `SELECT count(*) AS n FROM ${t("elements")} WHERE discovered_by = $1 AND status = 'active'`,
    [playerId],
  );
  return Number(row?.n ?? 0);
}

// ---------------------------------------------------------------- shared aggregates

const KNOWN_MEMORY_MS = 5 * 60_000;
const KNOWN_DB_MS = 15 * 60_000;
let knownCache: { value: number; until: number } | null = null;

/**
 * Number of active elements in the world. Counting ~55k rows on every bootstrap would be
 * wasteful, so the count is cached per instance and shared across instances via meta.
 */
export async function knownCount(): Promise<number> {
  if (knownCache && knownCache.until > Date.now()) return knownCache.value;
  try {
    return await readKnownCount();
  } catch (e) {
    // A world count is decoration: serve the last value this instance had rather than fail the load.
    if (!knownCache) throw e;
    console.warn(`[bootstrap] known count kept from cache: ${(e as Error).message}`);
    return knownCache.value;
  }
}

async function readKnownCount(): Promise<number> {
  const cached = await q1<{ value: unknown; fresh: boolean }>(
    `SELECT value, updated_at > now() - $2::INTERVAL AS fresh FROM ${t("meta")} WHERE key = $1`,
    ["known_count", `${KNOWN_DB_MS / 1000} seconds`],
  );
  let value = cached ? Number(cached.value) : NaN;
  if (!cached?.fresh || !Number.isFinite(value)) {
    const row = await q1<{ n: string }>(`SELECT count(*) AS n FROM ${t("elements")} WHERE status = 'active'`);
    value = Number(row?.n ?? 0);
    // Sharing the count with other instances is optional.
    await q(`UPSERT INTO ${t("meta")} (key, value, updated_at) VALUES ($1, to_jsonb($2::INT8), now())`, ["known_count", value]).catch(
      (e: unknown) => console.warn(`[bootstrap] known count not shared: ${(e as Error).message}`),
    );
  }
  knownCache = { value, until: Date.now() + KNOWN_MEMORY_MS };
  return value;
}

const RECENT_LIMIT = 20;
/** Rows read per refresh: enough to fill the feed after the name and emoji filter, which fails about 1 element in 40. */
const RECENT_FETCH = RECENT_LIMIT * 3;
const RECENT_MS = 60_000;
let recentCache: { rows: ElementRow[]; until: number } | null = null;

/**
 * Newest elements discovered by anyone that already have art (the "fresh from the lab" feed),
 * cached ~60 s. Art-ready only: the newest elements usually have none yet (art is painted on
 * demand, and feed tiles the player doesn't own may not ask for it), so the raw newest 20 showed
 * only emoji placeholders. The partial covering index elements_fresh_idx (migration 0009) holds
 * exactly these rows newest first, so this reads RECENT_FETCH of them. Without it the query is a
 * full scan of elements (the 20 newest painted ones sit ~1,700 rows into elements_created_at_idx).
 *
 * School-safe elements only: the feed shows every player, classrooms included, what strangers
 * just made, so an element whose name fails isSchoolSafe (a NAME_DENY name among them) or whose
 * emoji fails emojiSafety (src/shared/schoolSafety.ts; the emoji shows until the art loads) is skipped and the next
 * newest takes its place. The daily stat "feed:hidden" adds up the skipped elements on every
 * refresh, so one that stays among the newest is counted again each minute on each instance:
 * it tells whether the filter does anything, not how many elements it hid.
 */
export async function recentElements(): Promise<ElementRow[]> {
  if (recentCache && recentCache.until > Date.now()) return recentCache.rows;
  // The feed is decoration: on a failed read, show the last feed this instance had (or none).
  const newest = await q<ElementRow>(
    `SELECT ${ELEMENT_COLS} FROM ${t("elements")} e
      WHERE e.status = 'active' AND NOT e.is_starter AND e.image_status = 'ready' AND e.image_key IS NOT NULL
      ORDER BY e.created_at DESC LIMIT $1`,
    [RECENT_FETCH],
  ).catch((e: unknown) => {
    console.warn(`[bootstrap] fresh feed kept from cache: ${(e as Error).message}`);
    return null;
  });
  if (!newest) return recentCache?.rows ?? [];
  const rows: ElementRow[] = [];
  let hidden = 0;
  for (const row of newest) {
    if (rows.length === RECENT_LIMIT) break;
    if (isSchoolSafe(row.name) && emojiSafety(row.emoji).ok) rows.push(row);
    else hidden++;
  }
  recentCache = { rows, until: Date.now() + RECENT_MS };
  if (hidden > 0) await bumpStat("feed:hidden", hidden); // best-effort, never throws
  return rows;
}
