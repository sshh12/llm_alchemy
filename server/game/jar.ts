// The Night Jar (NIGHT_JAR in ./arm.ts; its numbers in src/shared/jar.ts): a jar on the workbench
// of a treatment-arm player with 25 elements. The player leaves one of their own elements in it
// ("jar-set") and one new element comes out at once; on any later local day the jar is opened
// ("jar-open") for up to three more. Nothing counts down and nothing is lost: a jar waits as
// long as it takes. POST /api/player answers both actions (./player.ts) and bootstrap sends the
// jar's state (jarFor).
//
// WHAT A JAR GIVES. Only elements that already exist with their art, found through recipes other
// players already made, so a jar action makes no model call and no image call. THE PICK RULE:
//   1. Candidates are the results of active two-ingredient recipes that pair the planted element
//      with one of the player's elements: the planted element itself, the starters and the
//      player's PARTNERS newest discoveries.
//   2. A result is kept when it is active, its art is ready, the player does not have it and it
//      is not the planted element (the statements), and its name and emoji pass the
//      school-safety filter (giveable; as the fresh feed, ./players.ts recentElements): the jar
//      hands a child something a stranger made. It hands it over in the game's own name, so it
//      is a little stricter than the feed: no skull emoji either (JAR_EMOJI_DENY). And never a
//      target of a daily challenge that is "today" somewhere (todayTargets): that one the child
//      should get to make.
//   3. If that leaves fewer than asked, a second statement adds the results of recipes that pair
//      any two of the player's NEWEST newest elements, under the same filters.
//   4. Shallowest first (elements.depth: the jar gives things a child would recognise), ties
//      broken by a hash of the player and the element (tieBreak), so two children who plant the
//      same element do not get the same three.
//
// COST. Each of the two statements reads the player's library once by the discoveries primary
// key (there is no index by time) and then looks every candidate key up in the unique index of
// recipes (ingredient_ids): at most PARTNERS + 6 keys in the first and 105 in the second, never
// a scan of recipes (1.3 million rows). The lookup-join hints pin that shape whatever the
// statistics say. Measured on production on 2026-12-15 for a library of 1,371 elements: 8 ms and
// about 1,450 rows read by each statement, 1,371 of them the library. The challenge rows behind
// todayTargets come from the instance's cache (./challenges.ts getChallenge): no read while it
// is warm, else one row by its day for each of the two or three days that are "today" somewhere.
//
// NOT ACTIVITY. A jar action writes no player_days row and charges no combine or model limit,
// budget or stat: its one limit is jar.player (server/ratelimit.ts). What it gives are rows of
// discoveries with source 'jar', so every count of discoveries by combining (source 'combine':
// the check-in, the school wall) leaves them out.
//
// THE SWITCH. A row with key 'jar:off' in meta switches the jar off at once, with no deploy:
// bootstrap sends no jar and both actions answer 404. The first jar statement of every request
// reads it, so it costs no round trip of its own. Jars that were growing are kept.
import crypto from "node:crypto";
import type { ElementDTO, JarState, LibraryEntry } from "../../src/shared/api.ts";
import { JAR_GROWS, JAR_MIN_LIBRARY, jarReady } from "../../src/shared/jar.ts";
import { rarityForDepth } from "../../src/shared/rarity.ts";
import { emojiKey, emojiSafety, isNameDenied, isSchoolSafe } from "../../src/shared/schoolSafety.ts";
import { q, q1, t, withTx, type Queryable } from "../db.ts";
import { ApiError, errors } from "../http.ts";
import type { PlayerRow } from "../session.ts";
import { NIGHT_JAR, armOf } from "./arm.ts";
import { TIERS, getChallenge, plausibleDays } from "./challenges.ts";
import { ELEMENT_COLS, artState, toElementDTO, toLibraryEntry, type ElementRow } from "./dto.ts";

/** The meta key that switches the jar off while a row with it exists (any value). */
export const JAR_OFF_KEY = "jar:off";
/** How many of the player's newest discoveries are tried as partners of the planted element. */
export const PARTNERS = 120;
/** The second statement pairs any two of this many of the player's newest elements. */
export const NEWEST = 14;

const EMPTY: JarState = { planted: null, setDay: null };

/**
 * Whether the player has a jar at all: the experiment is on and the player is in its treatment
 * arm. A pure function of the public id, so the control arm costs no query.
 */
export const jarOffered = (publicId: string): boolean => NIGHT_JAR.enabled && armOf(publicId, NIGHT_JAR.digit) === "treatment";

/** The answer to a jar action from a player who has no jar: the control arm, or the jar is switched off. */
export const noJar = (): ApiError => errors.notFound("There is no Night Jar in this lab.");

// ---------------------------------------------------------------- the pick rule, pure part

/** A result the statements found: the element, who made it first, and one recipe that makes it. */
export interface JarCandidate extends ElementRow {
  discovered_by: string | null;
  /** Kept on the discovery (discoveries.recipe_id), as a combine keeps the recipe it used. */
  recipe_id: string;
}

/**
 * The tie-break of the pick order: 32 bits of a hash of the player and the element. Stable for a
 * player (a jar opened twice in a race picks the same elements) and different between players.
 */
export function tieBreak(playerId: string, elementId: string): number {
  return crypto.createHash("sha256").update(`${playerId}:${elementId}`).digest().readUInt32BE(0);
}

/**
 * Emoji a jar never gives although the shared list (EMOJI_DENY) allows them: the skull (U+1F480)
 * and the skull and crossbones (U+2620), compared as emojiKey compares, so with or without a
 * variation selector. The shared list leaves them out: it also decides challenge targets, the
 * feed and the school wall, and there these two have real false positives (Pirate; EMOJI_REVIEW
 * in scripts/lib/schoolSafety.ts). What a jar gives is a present in the game's own name, so the
 * jar filters a little harder than the feed, and a false positive costs nothing here: the next
 * candidate takes its place. The rule lives in this file so that those other places do not
 * change with it.
 */
const JAR_EMOJI_DENY: ReadonlySet<string> = new Set(["\u{1F480}", "\u2620"]);

/**
 * Whether a jar may hand this element to a child: active, with its art ready (both also in the
 * statements), a name and an emoji fine to show in a classroom (src/shared/schoolSafety.ts), and
 * an emoji that is not one of the jar's own two (JAR_EMOJI_DENY). A NAME_DENY name fails
 * isSchoolSafe, so a jar never gives one.
 */
export function giveable(row: Pick<ElementRow, "name" | "emoji" | "status" | "image_status" | "image_key">): boolean {
  if (row.status !== "active" || artState(row) !== "ready") return false;
  if (!isSchoolSafe(row.name) || !emojiSafety(row.emoji).ok) return false;
  return !row.emoji || !JAR_EMOJI_DENY.has(emojiKey(row.emoji));
}

/** The targets when no challenge is "today" anywhere, or when the challenge rows could not be read. */
const NO_TARGETS: ReadonlySet<string> = new Set<string>();

/** A depth that is missing or negative (corrupt) is unknown, and sorts last. */
const depthOf = (row: Pick<ElementRow, "depth">): number => (row.depth != null && row.depth >= 0 ? row.depth : Number.POSITIVE_INFINITY);

/**
 * The candidates a jar may give, each element once, in pick order: shallowest first, then by
 * tieBreak. Several recipes can make one element: the one with the lowest id is kept, so the
 * same rows always give the same answer. `targets` (todayTargets) are left out like the planted
 * element, so the next candidate takes a target's place.
 */
export function ranked(playerId: string, plantedId: string, rows: readonly JarCandidate[], targets: ReadonlySet<string> = NO_TARGETS): JarCandidate[] {
  const byId = new Map<string, JarCandidate>();
  for (const row of rows) {
    if (row.id === plantedId || targets.has(row.id) || !giveable(row)) continue;
    const seen = byId.get(row.id);
    if (!seen || BigInt(row.recipe_id) < BigInt(seen.recipe_id)) byId.set(row.id, row);
  }
  return [...byId.values()]
    .map((row) => ({ row, depth: depthOf(row), tie: tieBreak(playerId, row.id) }))
    .sort((a, b) => (a.depth !== b.depth ? (a.depth < b.depth ? -1 : 1) : a.tie !== b.tie ? a.tie - b.tie : a.row.id < b.row.id ? -1 : 1))
    .map((x) => x.row);
}

/**
 * Up to `n` elements to give: the best of `paired` (results of the planted element's own
 * recipes), and only when those are fewer than `n`, the best of `more` (the second statement)
 * after them. Never one of `targets` (todayTargets), from either list.
 */
export function choose(
  playerId: string,
  plantedId: string,
  n: number,
  paired: readonly JarCandidate[],
  more: readonly JarCandidate[] = [],
  targets: ReadonlySet<string> = NO_TARGETS,
): JarCandidate[] {
  const first = ranked(playerId, plantedId, paired, targets).slice(0, n);
  if (first.length >= n) return first;
  const taken = new Set(first.map((row) => row.id));
  const second = ranked(playerId, plantedId, more, targets).filter((row) => !taken.has(row.id));
  return [...first, ...second.slice(0, n - first.length)];
}

// ---------------------------------------------------------------- the pick rule, statements

/**
 * From a CTE `keys` of candidate recipe keys (two ids, sorted ascending as ./dto.ts sortIds
 * sorts them): the usable results. Every key is one lookup in the unique index of recipes, then
 * the recipe row, its result and the player's discovery of it, each by primary key. The player's
 * own row is a left join kept only when missing (o.element_id IS NULL): written as NOT EXISTS,
 * CockroachDB finds no plan that honours the lookup hints. Parameters: $1 the player, $2 the
 * planted element.
 */
const resultsOf = (keys: string): string =>
  `${keys}
   SELECT r.id AS recipe_id, ${ELEMENT_COLS}, e.discovered_by
     FROM keys k
     INNER LOOKUP JOIN ${t("recipes")} r ON r.ingredient_ids = k.key
     INNER LOOKUP JOIN ${t("elements")} e ON e.id = r.result_id
     LEFT LOOKUP JOIN ${t("discoveries")} o ON o.player_id = $1::INT8 AND o.element_id = e.id
    WHERE r.status = 'active' AND e.status = 'active' AND e.image_status = 'ready' AND e.image_key IS NOT NULL
      AND e.id <> $2::INT8 AND o.element_id IS NULL`;

/** The player's newest elements, read from the library by primary key. */
const newestOf = (limit: number): string =>
  `SELECT d.element_id AS id FROM ${t("discoveries")} d WHERE d.player_id = $1::INT8
    ORDER BY d.discovered_at DESC, d.element_id DESC LIMIT ${limit}`;

/**
 * The first statement of the pick rule: the planted element paired with itself, with each
 * starter and with each of the player's PARTNERS newest discoveries. A key is the two ids in
 * numeric order (least, greatest), which is how a combine stores a recipe.
 */
export const pairedSql = (): string =>
  resultsOf(
    `WITH partners AS (
     SELECT n.id FROM (${newestOf(PARTNERS)}) n
     UNION SELECT s.id FROM ${t("elements")} s WHERE s.is_starter
     UNION SELECT $2::INT8
   ), keys AS (
     SELECT ARRAY[least(p.id, $2::INT8), greatest(p.id, $2::INT8)] AS key FROM partners p
   )`,
  );

/** The second statement: every pair of the player's NEWEST newest elements, each with itself too. */
export const newestSql = (): string =>
  resultsOf(
    `WITH newest AS (
     ${newestOf(NEWEST)}
   ), keys AS (
     SELECT ARRAY[a.id, b.id] AS key FROM newest a INNER JOIN newest b ON a.id <= b.id
   )`,
  );

/**
 * The elements no jar gives right now: every target of a daily challenge that is "today"
 * somewhere on Earth, read as isTodayTarget reads them (./challenges.ts: the plausible days,
 * from the cached rows). The jar prefers shallow, recognisable elements, which is exactly what
 * an easy target is: measured before the rule, a target was among the first four picks in up to
 * 24% of plantings on some days. A child who is handed the target holds it unticked and has
 * lost the moment of making it.
 *
 * Asked once per jar action and not per candidate, before the action's transaction: the rows
 * come through the pool, and a transaction that waited for a second connection could hold its
 * own for as long. Never throws: a failed lookup is logged once and counts as no targets, so
 * the jar still gives.
 */
export async function todayTargets(now = new Date()): Promise<ReadonlySet<string>> {
  try {
    const challenges = await Promise.all(plausibleDays(now).map(getChallenge));
    return new Set(challenges.flatMap((c) => (c ? TIERS.map((tier) => String(c[`${tier}_id` as const])) : [])));
  } catch (e) {
    console.warn("[jar] challenge targets not read", e instanceof Error ? e.message : e);
    return NO_TARGETS;
  }
}

/**
 * Up to `n` elements for the jar that holds `plantedId` (the pick rule, see the header), none of
 * them one of `targets`: what todayTargets answered for this action, asked before the
 * transaction of `c` began. The second statement runs only when the first leaves fewer than `n`.
 * Read-only.
 */
export async function pickFor(c: Queryable, playerId: string, plantedId: string, n: number, targets: ReadonlySet<string>): Promise<JarCandidate[]> {
  const paired = await q<JarCandidate>(pairedSql(), [playerId, plantedId], c);
  const enough = choose(playerId, plantedId, n, paired, [], targets);
  if (enough.length >= n) return enough;
  return choose(playerId, plantedId, n, paired, await q<JarCandidate>(newestSql(), [playerId, plantedId], c), targets);
}

// ---------------------------------------------------------------- the jar's rows

/** Whether the jar is switched off, as a one-row table `o`. */
const offSwitch = (): string => `(SELECT EXISTS (SELECT 1 FROM ${t("meta")} WHERE key = '${JAR_OFF_KEY}') AS off) o`;

/** What jarSql answers. Without a growing jar every column but `off` is null. */
interface GrowingRow extends ElementRow {
  off: boolean;
  seq: number | null;
  set_day: string;
}

/**
 * One row, always: the off switch, and the player's growing jar (jars.opened_at IS NULL) with
 * the element in it. An element that was quarantined after it was planted is still read: the
 * player put it there and can open the jar (a response shows a stand-in for it: plantedDTO).
 * Parameter: $1 the player.
 */
export const jarSql = (): string =>
  `SELECT o.off, j.seq, j.set_day::STRING AS set_day, ${ELEMENT_COLS}
     FROM ${offSwitch()}
     LEFT JOIN ${t("jars")} j ON j.player_id = $1::INT8 AND j.opened_at IS NULL
     LEFT JOIN ${t("elements")} e ON e.id = j.element_id
    ORDER BY j.seq DESC LIMIT 1`;

/** What plantingSql answers. The element columns are null when the player does not have it. */
interface PlantingRow extends ElementRow {
  off: boolean;
  growing: string;
  held: string;
}

/**
 * One row, always, with everything "jar-set" has to check: the off switch, how many jars the
 * player has growing, how many active elements they hold (counted only up to JAR_MIN_LIBRARY, by
 * primary key), and the element to plant if it is theirs and active. Parameters: $1 the player,
 * $2 the element.
 */
export const plantingSql = (): string =>
  `SELECT o.off,
          (SELECT count(*) FROM ${t("jars")} j WHERE j.player_id = $1::INT8 AND j.opened_at IS NULL) AS growing,
          (SELECT count(*) FROM (
             SELECT 1 FROM ${t("discoveries")} h INNER LOOKUP JOIN ${t("elements")} he ON he.id = h.element_id
              WHERE h.player_id = $1::INT8 AND he.status = 'active' LIMIT ${JAR_MIN_LIBRARY}) AS counted) AS held,
          ${ELEMENT_COLS}
     FROM ${offSwitch()}
     LEFT JOIN ${t("discoveries")} d ON d.player_id = $1::INT8 AND d.element_id = $2::INT8
     LEFT JOIN ${t("elements")} e ON e.id = d.element_id AND e.status = 'active'`;

/**
 * The planting itself, as one statement: the next row of the player's jars, written only while
 * none of them is growing. Two requests at once cannot both write it: the second finds the
 * first's row growing, or loses on the primary key (player_id, seq), or is retried by the
 * database (40001) and then finds it. Parameters: $1 the player, $2 the element, $3 the
 * player's local day.
 */
export const plantSql = (): string =>
  `INSERT INTO ${t("jars")} (player_id, seq, element_id, set_day)
   SELECT $1::INT8, COALESCE(max(j.seq), 0) + 1, $2::INT8, $3::DATE
     FROM ${t("jars")} j WHERE j.player_id = $1::INT8
   HAVING count(*) FILTER (WHERE j.opened_at IS NULL) = 0
   ON CONFLICT (player_id, seq) DO NOTHING
   RETURNING seq`;

/**
 * The elements a jar gives, as discoveries with source 'jar' and the recipe that makes each. An
 * element the player already has is skipped and not returned. Parameters: $1 the player, $2 the
 * element ids, $3 their recipe ids.
 */
export const grantSql = (): string =>
  `INSERT INTO ${t("discoveries")} (player_id, element_id, source, recipe_id)
   SELECT $1::INT8, u.element_id, 'jar', u.recipe_id FROM unnest($2::INT8[], $3::INT8[]) AS u(element_id, recipe_id)
   ON CONFLICT (player_id, element_id) DO NOTHING
   RETURNING element_id, discovered_at`;

/**
 * Close the growing jar: only a row that is still growing, so of two requests at once one opens
 * it. Parameters: $1 the player, $2 the jar's seq, $3 the player's local day, $4 how many
 * elements it gave.
 */
export const openSql = (): string =>
  `UPDATE ${t("jars")} SET opened_day = $3::DATE, opened_at = now(), granted = $4::INT8
    WHERE player_id = $1::INT8 AND seq = $2::INT8 AND opened_at IS NULL
   RETURNING seq`;

// ---------------------------------------------------------------- bootstrap

/**
 * The planted element as a response shows it (JarState.planted). An element that is no longer
 * active (quarantined after it was planted, for its name or its picture) is gone from the
 * player's library, and the jar must not be the one place that still shows it. The jar itself
 * stays growing and can be opened, since the player put the element there, so it gets a neutral
 * stand-in: the same id, the name the client's own copy uses for an element without one
 * (src/app/lib/nightJar.ts jarPopover), no emoji, no picture now or later (art "blocked": the
 * client shows its placeholder and never asks /api/image), no description, and nothing else that
 * tells one element from another. An element whose name is on NAME_DENY
 * (src/shared/schoolSafety.ts) is hidden from the library in the same way, and gets the same
 * stand-in.
 */
export function plantedDTO(row: ElementRow): ElementDTO {
  if (row.status === "active" && !isNameDenied(row.name)) return toElementDTO(row);
  return { id: row.id, name: "Your element", emoji: null, img: null, art: "blocked", description: null, notable: false, depth: null, rarity: rarityForDepth(null), starter: false };
}

/**
 * What bootstrap sends as `jar`: the growing jar (its element as plantedDTO shows it), or an
 * empty one, for a treatment-arm player while the jar is on. Undefined (no field) for everyone
 * else: the control arm, for which no query runs, and everybody while the jar is switched off.
 * One statement, and it never throws: a failed read (also the missing table, before migration
 * 0015) is logged and sends no jar, so the game looks as it always has for this load.
 */
export async function jarFor(player: Pick<PlayerRow, "id" | "public_id">): Promise<JarState | undefined> {
  if (!jarOffered(player.public_id)) return undefined;
  try {
    const at = await q1<GrowingRow>(jarSql(), [player.id]);
    if (!at || at.off) return undefined;
    if (at.seq == null) return EMPTY;
    // The element's row is never deleted. Without it there is no picture to send: no jar this load.
    if (at.id == null) throw new Error(`jar ${at.seq} holds an unknown element`);
    return { planted: plantedDTO(at), setDay: at.set_day };
  } catch (e) {
    console.warn("[jar] not read", e instanceof Error ? e.message : e);
    return undefined;
  }
}

// ---------------------------------------------------------------- the two actions

/** What both jar actions answer: the jar as it is now, and the new library entries. */
export interface JarResult {
  jar: JarState;
  granted: LibraryEntry[];
}

/** The element the pick chose is suddenly in the library (a combine in another tab made it): pick again. */
class Raced extends Error {
  override name = "Raced";
  constructor() {
    super("the picked element was discovered first");
  }
}

/** Store the picks as discoveries and return the entries of those that were new, in pick order. */
async function grant(c: Queryable, playerId: string, picks: readonly JarCandidate[]): Promise<LibraryEntry[]> {
  if (picks.length === 0) return [];
  const rows = await q<{ element_id: string; discovered_at: Date }>(
    grantSql(),
    [playerId, picks.map((p) => p.id), picks.map((p) => p.recipe_id)],
    c,
  );
  const at = new Map(rows.map((r) => [String(r.element_id), r.discovered_at]));
  return picks.flatMap((p) => {
    const discoveredAt = at.get(p.id);
    return discoveredAt ? [toLibraryEntry({ ...p, discovered_at: discoveredAt }, playerId)] : [];
  });
}

const ALREADY_GROWING = "The Night Jar is already growing. Open it first.";
const NOTHING_GROWING = "Nothing is growing in the Night Jar.";

/** One try at "jar-set", inside a transaction. `targets`: todayTargets, asked before it. */
async function plant(c: Queryable, playerId: string, elementId: string, day: string, targets: ReadonlySet<string>): Promise<JarResult> {
  const at = await q1<PlantingRow>(plantingSql(), [playerId, elementId], c);
  if (!at || at.off) throw noJar();
  if (at.id == null) throw errors.badRequest("That element is not in your library.");
  if (Number(at.held) < JAR_MIN_LIBRARY) throw errors.badRequest(`The Night Jar needs ${JAR_MIN_LIBRARY} elements in your library.`);
  if (Number(at.growing) > 0) throw errors.badRequest(ALREADY_GROWING);
  const [pick] = await pickFor(c, playerId, elementId, 1, targets);
  if (!pick) return { jar: EMPTY, granted: [] };
  if (!(await q1<{ seq: number }>(plantSql(), [playerId, elementId, day], c))) throw errors.badRequest(ALREADY_GROWING);
  const granted = await grant(c, playerId, [pick]);
  if (granted.length === 0) throw new Raced();
  return { jar: { planted: plantedDTO(at), setDay: day }, granted };
}

/**
 * "jar-set": leave the player's element `elementId` in the empty jar on their local day `day`.
 * Refused with 404 while the jar is switched off, and with 400 for an element that is not theirs,
 * a library under JAR_MIN_LIBRARY, or a jar that is already growing (it must be opened first).
 *
 * One element comes out at once (the pick rule), never a target of a challenge that is "today"
 * somewhere (todayTargets, asked once, before the transaction and for every try). When nothing
 * can grow from that element, nothing is stored: the answer has no entry and the jar is still
 * empty, and the player is asked to try another element. Otherwise the jars row and the
 * discovery are written in the same transaction as the checks and the pick, so two requests at
 * once plant one jar and grant once: the transaction is retried on a serialization failure
 * (withTx) and then finds the jar growing.
 */
export async function setJar(playerId: string, elementId: string, day: string): Promise<JarResult> {
  const targets = await todayTargets();
  for (let attempt = 0; ; attempt++) {
    try {
      return await withTx((c) => plant(c, playerId, elementId, day, targets));
    } catch (e) {
      if (e instanceof Raced && attempt < 2) continue;
      throw e;
    }
  }
}

/**
 * "jar-open": open the jar on the player's local day `day`. Refused with 404 while the jar is
 * switched off, and with 400 when nothing is growing or the jar was planted today (jarReady: it
 * opens on any later day).
 *
 * The elements are picked now, not when the jar was planted, so they are elements the player
 * still lacks and none is a target of a challenge that is "today" somewhere now (todayTargets,
 * asked once, before the transaction): up to JAR_GROWS, fewer when the world has no more to give
 * from that element. None at all still opens the jar, so the player can plant another element.
 * The discoveries and the jar's closing are one transaction: of two requests at once, one opens
 * the jar and the other finds nothing growing.
 */
export async function openJar(playerId: string, day: string): Promise<JarResult> {
  const targets = await todayTargets();
  return withTx(async (c) => {
    const at = await q1<GrowingRow>(jarSql(), [playerId], c);
    if (!at || at.off) throw noJar();
    if (at.seq == null) throw errors.badRequest(NOTHING_GROWING);
    if (!jarReady(at.set_day, day)) throw errors.badRequest("The Night Jar is not ready yet. Open it tomorrow.");
    const granted = at.id == null ? [] : await grant(c, playerId, await pickFor(c, playerId, at.id, JAR_GROWS, targets));
    if (!(await q1<{ seq: number }>(openSql(), [playerId, at.seq, day, granted.length], c))) throw errors.badRequest(NOTHING_GROWING);
    return { jar: EMPTY, granted };
  });
}
