// The Ask (ASK in ./arm.ts; the client's src/app/lib/ask.ts, state/ask.ts): one question, once
// per player, "what would make this game better?", in one of four wordings (ASK_ARMS, by the
// public id). Only proven repeat players are asked (ASK_MIN), and the client asks only in a calm
// moment after a new discovery. The server says who may be asked (askFor, on bootstrap), writes
// the player's one row before the card is shown ("ask-shown"), and stores the answer, a dismiss
// or a timeout on that row (the three ask-* actions of POST /api/player, ./player.ts).
//
// ONCE. The table feedback has one row per player (UNIQUE player_id), written when the question
// is shown, whatever happens next. Bootstrap stops offering once it exists, "ask-shown" answers
// `first: false`, and the row is never deleted (not by "Reset progress" either), so a player is
// asked once on any browser, ever.
//
// PRIVACY. Players are children, with no accounts. The answer is stored against the anonymous
// internal player id only, after scrubFeedback removed what looks like an email, a link, a
// phone number or a handle, and is at most ASK_MAX_LEN characters. It is never shown to any
// player, never sent to analytics or to a model, and cleared after FEEDBACK_KEEP_DAYS
// (sweepOldFeedback, from bootstrap whatever the switch says; the row stays, so nobody is asked twice). The context kept with it is fixed
// by the server when the question is shown: library size, days and minutes of play, the coarse
// platform (players.acq_ua_class) and whether the network counted as a school that day. No IP,
// no user agent string, no network hash. A row is `flagged` (kept, not refused: refusing would
// teach children to probe) when the scrub removed something or a word fails the school-safety
// list, so the review can look at those first.
//
// COST. No model call. Bootstrap runs askSql only for a player whose library is already past
// ASK_MIN.discoveries and who is at least ASK_MIN_AGE_MS old; everyone else costs nothing. The
// actions are one or two statements each, and a player makes two calls, once.
//
// THE SWITCH. A row with key 'ask:off' in meta switches it off at once, with no deploy: askSql
// reads it in the same statement as the eligibility, and the answer statements read it too, so
// bootstrap offers nothing and every action answers 404. Rows already written are kept.
//
// Before migration 0018 every statement fails (undefined table): bootstrap catches it and offers
// nothing, so nobody is asked until the table exists.
import { ASK_ARMS, ASK_MAX_LEN, type AskArm, type AskChip, type AskDismiss } from "../../src/shared/api.ts";
import { ASK_CHIP_LABELS } from "../../src/shared/ask.ts";
import { isSchoolSafe } from "../../src/shared/schoolSafety.ts";
import { q, q1, t } from "../db.ts";
import { errors, type ApiError } from "../http.ts";
import type { PlayerRow } from "../session.ts";
import { ASK, variantOf } from "./arm.ts";

/**
 * Who may be asked: at least `discoveries` elements beyond the starters (any source but
 * 'starter'), at least `days` distinct days of play (player_days rows) and at least
 * `activeSecs` of play in all. Arm c's line ("You've found {n} things!") counts on the 40.
 */
export const ASK_MIN = { discoveries: 40, days: 3, activeSecs: 30 * 60 } as const;
/** The meta key that switches the Ask off while a row with it exists (any value). */
export const ASK_OFF_KEY = "ask:off";
/**
 * A player younger than this cannot have ASK_MIN.days distinct local days yet (three local days
 * span more than 24 hours), so bootstrap asks the database nothing for them.
 */
export const ASK_MIN_AGE_MS = 24 * 3_600_000;
/** How long an answer's text is kept; the row (arm, chip, length) stays. */
export const FEEDBACK_KEEP_DAYS = 365;
/**
 * About one page load in this many runs the retention sweep after its response (bootstrap, not
 * the Ask's own actions, so it runs whatever the Ask's switch says and whether or not answers
 * still arrive).
 */
export const FEEDBACK_SWEEP_ODDS = 1 / 200;
/** Earth, Water, Air, Fire and Time (as bootstrap counts them). */
const STARTER_COUNT = 5;

/** The answer to an ask-* action from a player who may not be asked, or is past it, or while it is off. */
export const noAsk = (): ApiError => errors.notFound("Nothing to ask here.");

/**
 * The wording a player gets: ASK.wording for everyone while it is set, else by the hex digit of
 * the public id at ASK.digit, mod 4 (null for an id with no hex digit there).
 */
export const askArm = (publicId: string): AskArm | null => ASK.wording ?? variantOf(publicId, ASK.digit, ASK_ARMS);

/** Whether the Ask is switched off, as a one-row table `o`. */
const offSwitch = (): string => `(SELECT EXISTS (SELECT 1 FROM ${t("meta")} WHERE key = '${ASK_OFF_KEY}') AS off) o`;

/** What askSql answers. Counts arrive as strings (INT8). */
export interface AskRow {
  off: boolean;
  asked: boolean;
  acq_ua_class: string | null;
  switched_away_at: Date | string | null;
  days: string | number;
  active_secs: string | number;
  found: string | number;
}

/**
 * One row for the player (none when the player row is gone): the off switch, whether the player
 * already has a feedback row, their coarse platform and switched-away mark, their days and
 * seconds of play (player_days, by its primary key) and their discoveries beyond the starters.
 * Parameter: $1 the player.
 */
export const askSql = (): string =>
  `SELECT o.off,
          EXISTS (SELECT 1 FROM ${t("feedback")} f WHERE f.player_id = $1::INT8) AS asked,
          p.acq_ua_class, p.switched_away_at,
          (SELECT count(*) FROM ${t("player_days")} d WHERE d.player_id = $1::INT8) AS days,
          (SELECT coalesce(sum(d.active_secs), 0) FROM ${t("player_days")} d WHERE d.player_id = $1::INT8) AS active_secs,
          (SELECT count(*) FROM ${t("discoveries")} x WHERE x.player_id = $1::INT8 AND x.source <> 'starter') AS found
     FROM ${t("players")} p, ${offSwitch()}
    WHERE p.id = $1::INT8`;

/** Whether the row's player has played enough to be asked, whatever the switch and the row say. */
export function qualifies(row: AskRow): boolean {
  return (
    row.acq_ua_class !== "bot" &&
    row.switched_away_at == null &&
    Number(row.days) >= ASK_MIN.days &&
    Number(row.active_secs) >= ASK_MIN.activeSecs &&
    Number(row.found) >= ASK_MIN.discoveries
  );
}

/** Whether bootstrap may offer the Ask: on, never asked, and qualified. */
export const askable = (row: AskRow | undefined): boolean => !!row && !row.off && !row.asked && qualifies(row);

/**
 * What bootstrap sends as `ask`: the player's arm when they may be asked now, else null. No query
 * while the Ask is off in code, below the library gate (`libSize` counts the starters) or for a
 * player younger than ASK_MIN_AGE_MS. Never throws: a failed read (before migration 0018, the
 * table is missing) offers nothing for this load.
 */
export async function askFor(
  player: Pick<PlayerRow, "id" | "public_id" | "created_at">,
  libSize: number,
  nowMs = Date.now(),
): Promise<{ arm: AskArm } | null> {
  if (!ASK.enabled || libSize - STARTER_COUNT < ASK_MIN.discoveries) return null;
  if (player.created_at.getTime() > nowMs - ASK_MIN_AGE_MS) return null;
  const arm = askArm(player.public_id);
  if (!arm) return null;
  try {
    const row = await q1<AskRow>(askSql(), [player.id]);
    return askable(row) ? { arm } : null;
  } catch (e) {
    console.warn("[ask] not read", e instanceof Error ? e.message : e);
    return null;
  }
}

/** The context written with the row when the question is shown. */
export interface ShownContext {
  /** The player's local day (resolved by the caller). */
  day: string;
  /** Whether the request's network counts as a school on that day (schoolFor). */
  school: boolean;
}

/**
 * "ask-shown": write the player's one row, unless they already have one. `first` is whether this
 * call wrote it (the client shows the card only then). A player with no row who may not be asked
 * (switched off, not qualified) gets 404 and nothing is written. The arm is the server's, from
 * the public id.
 */
export async function recordShown(player: Pick<PlayerRow, "id" | "public_id">, ctx: ShownContext): Promise<{ first: boolean; arm: AskArm }> {
  const arm = askArm(player.public_id);
  if (!arm) throw noAsk();
  const row = await q1<AskRow>(askSql(), [player.id]);
  if (!row || row.off) throw noAsk();
  if (row.asked) return { first: false, arm };
  if (!qualifies(row)) throw noAsk();
  const inserted = await q<{ id: string }>(
    `INSERT INTO ${t("feedback")} (player_id, day, arm, discoveries, days_active, active_mins, device, school)
     VALUES ($1::INT8, $2::DATE, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (player_id) DO NOTHING
     RETURNING id`,
    [
      player.id,
      ctx.day,
      arm,
      Number(row.found),
      Number(row.days),
      Math.floor(Number(row.active_secs) / 60),
      row.acq_ua_class,
      ctx.school,
    ],
  );
  return { first: inserted.length > 0, arm };
}

// ---------------------------------------------------------------- the scrub

/** What a removed piece becomes. */
export const REMOVED = "[removed]";

/** Line breaks and tabs: read as a space. */
const BREAKS = /[\t\n\r\u2028\u2029]/g;
/** Other control characters, zero-width characters and bidirectional overrides: dropped. */
const INVISIBLE = /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

const TLDS =
  "com|net|org|edu|gov|io|gg|co|us|uk|ca|au|me|tv|ly|app|dev|xyz|tk|be|ee|de|fr|in|info|link|site|online|live|to|ai|cc|ru";
/** Mail providers children name without a domain ("kid at gmail"). */
const MAIL = "gmail|g mail|yahoo|hotmail|outlook|icloud|aol|protonmail|proton";

/**
 * One part of an address: a run of characters, or the same spelled out one character at a time
 * ("j o h n"). The spaced form is tried first, so "g m a i l" is taken whole.
 */
const part = (cls: string): string => `(?:(?:[${cls}]\\s){2,}[${cls}]|[${cls}]+)`;
const LOCAL = part("\\p{L}\\p{N}._%+-");
const DOMAIN = part("\\p{L}\\p{N}-");

/** In order: each match becomes REMOVED and counts once. */
const PATTERNS: readonly RegExp[] = [
  // Emails, also with spaces around "@" and the dots, or spelled out a character at a time
  // ("johnsmith @ gmail.com", "j o h n @ g m a i l . c o m"): the local part goes with the domain.
  new RegExp(`(?<![\\p{L}\\p{N}._%+-])${LOCAL}\\s*@\\s*${DOMAIN}(?:\\s*\\.\\s*${DOMAIN})+`, "gu"),
  // Emails with "at" ("kid at gmail dot com", "kid [at] gmail.com", "kid at gmail.com"), and a
  // provider named without a domain ("kid at gmail").
  new RegExp(`\\b[\\w.]+\\s*[[(]?\\s*\\bat\\b\\s*[\\])]?\\s*[\\w-]+\\s*(?:[[(]?\\s*\\bdot\\b\\s*[\\])]?|\\.)\\s*(?:${TLDS})\\b`, "gi"),
  new RegExp(`\\b[\\w.]+\\s*[[(]?\\s*\\bat\\b\\s*[\\])]?\\s*(?:${MAIL})\\b`, "gi"),
  // Links, bare domains, and any host followed by a path whatever its ending ("youtu.be/x",
  // "kidpage.page/me"; the host's last part starts with a letter, so "3.5/5" stays).
  /\b(?:https?:\/\/|www\.)\S+/gi,
  new RegExp(`\\b[\\w-]+(?:\\.[\\w-]+)*\\.(?:${TLDS})\\b(?:\\/\\S*)?`, "gi"),
  /\b[\w-]+(?:\.[\w-]+)*\.[a-z][\w-]*\/\S*/gi,
  // Phone-like runs: seven or more digits, with up to three separators between them (" - " after
  // the whitespace is collapsed). Long numeric ids go too, which is fine.
  /\(?\+?\d(?:[\s().-]{0,3}\d){6,}/g,
];

/** A handle: "@name", "@ name", or a word joined to one ("kid@gmail", no ending). */
const HANDLE = /[\w.]*@\s?[\w.]{2,}/g;
/** A Discord-style tag (name#1234). */
const TAG = /\b[\w.]{2,32}#\d{4}\b/g;

const collapse = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The first `n` code points of `s` (the database counts characters, not UTF-16 units). */
const codePoints = (s: string): number => Array.from(s).length;
const clip = (s: string, n: number): string => (codePoints(s) <= n ? s : Array.from(s).slice(0, n).join("").trim());

/**
 * The player's text as it may be stored: NFKC-normalised, invisible characters dropped, line
 * breaks read as spaces, whitespace collapsed, then emails (also spaced or with "at"), links,
 * bare domains and hosts with a path, phone-like digit runs, @handles (also "@ name" and
 * "kid@gmail") and name#1234 tags each replaced with REMOVED (`scrubbed` counts them).
 * Empty when nothing but removed pieces is left. Never longer than ASK_MAX_LEN characters.
 * `flagged`: something was removed, or one of its words fails the school-safety list
 * (src/shared/schoolSafety.ts). Names, schools and towns cannot be caught this way: the visible
 * hint, never showing the text, the review printing no ids and the retention handle those.
 */
export function scrubFeedback(raw: string): { body: string; scrubbed: number; flagged: boolean } {
  let s = collapse(raw.normalize("NFKC").replace(BREAKS, " ").replace(INVISIBLE, ""));
  let scrubbed = 0;
  for (const re of PATTERNS) {
    s = s.replace(re, () => {
      scrubbed++;
      return REMOVED;
    });
  }
  s = s.replace(HANDLE, () => {
    scrubbed++;
    return REMOVED;
  });
  s = s.replace(TAG, () => {
    scrubbed++;
    return REMOVED;
  });
  s = collapse(s);
  const onlyRemoved = s.split(" ").every((w) => w === "" || w === REMOVED);
  const body = onlyRemoved ? "" : clip(s, ASK_MAX_LEN);
  const words = body.split(/[^\p{L}\p{N}']+/u).filter((w) => w !== "");
  // Word by word, as the review reads it: the whole text would join "fire+water" into a word.
  const unsafe = words.some((w) => !isSchoolSafe(w));
  return { body, scrubbed, flagged: scrubbed > 0 || unsafe };
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The answer as stored: the scrubbed text without the chip's pre-filled start (the chip is its
 * own column), or null when nothing of the player's own is left. `len` counts characters.
 */
export function answerBody(text: string | undefined, chip: AskChip | undefined): { body: string | null; len: number | null; scrubbed: number; flagged: boolean } {
  const s = scrubFeedback(text ?? "");
  let body = s.body;
  if (chip) body = body.replace(new RegExp(`^${escapeRe(ASK_CHIP_LABELS[chip])}\\s*:?\\s*`, "i"), "").trim();
  return body === "" ? { body: null, len: null, scrubbed: s.scrubbed, flagged: s.flagged } : { body, len: codePoints(body), scrubbed: s.scrubbed, flagged: s.flagged };
}

// ---------------------------------------------------------------- the answer

/**
 * "ask-sent": store the answer on the player's row, once, while it is still only shown and the
 * Ask is on. Returns the row's arm, or throws 404 (no row, already answered or dismissed, or
 * switched off). A tapped chip is an answer by itself, stored at the tap; words written after it
 * are added to the row once, while it has none (`added`).
 */
export async function recordAnswer(
  playerId: string,
  chip: AskChip | undefined,
  text: string | undefined,
): Promise<{ arm: AskArm; text: boolean; added: boolean }> {
  const a = answerBody(text, chip);
  const row = await q1<{ arm: AskArm }>(
    `UPDATE ${t("feedback")}
        SET outcome = 'sent', answered_at = now(), opened = true, chip = $2, body = $3, body_len = $4, scrubbed = $5, flagged = $6
      WHERE player_id = $1::INT8 AND outcome = 'shown'
        AND NOT EXISTS (SELECT 1 FROM ${t("meta")} WHERE key = '${ASK_OFF_KEY}')
      RETURNING arm`,
    [playerId, chip ?? null, a.body, a.len, Math.min(a.scrubbed, 32_767), a.flagged],
  );
  if (row) return { arm: row.arm, text: a.body !== null, added: false };
  if (a.body === null) throw noAsk();
  const more = await q1<{ arm: AskArm }>(
    `UPDATE ${t("feedback")}
        SET body = $2, body_len = $3, scrubbed = $4, flagged = $5
      WHERE player_id = $1::INT8 AND outcome = 'sent' AND body_len IS NULL AND chip IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ${t("meta")} WHERE key = '${ASK_OFF_KEY}')
      RETURNING arm`,
    [playerId, a.body, a.len, Math.min(a.scrubbed, 32_767), a.flagged],
  );
  if (!more) throw noAsk();
  return { arm: more.arm, text: true, added: true };
}

/**
 * "ask-dismiss": the question closed without an answer. `timeout` (the card closed itself
 * untouched) is kept apart from a dismiss; `write` means the player reached the writing sheet
 * and closed it unsent. Once, while the row is only shown and the Ask is on; else 404.
 */
export async function recordDismiss(playerId: string, how: AskDismiss): Promise<{ arm: AskArm; outcome: "dismissed" | "timeout" }> {
  const row = await q1<{ arm: AskArm; outcome: "dismissed" | "timeout" }>(
    `UPDATE ${t("feedback")}
        SET outcome = CASE $2::STRING WHEN 'timeout' THEN 'timeout' ELSE 'dismissed' END,
            answered_at = now(), opened = ($2::STRING = 'write')
      WHERE player_id = $1::INT8 AND outcome = 'shown'
        AND NOT EXISTS (SELECT 1 FROM ${t("meta")} WHERE key = '${ASK_OFF_KEY}')
      RETURNING arm, outcome`,
    [playerId, how],
  );
  if (!row) throw noAsk();
  return row;
}

/**
 * Retention: about one page load in 200 (FEEDBACK_SWEEP_ODDS, from bootstrap) clears the text
 * of up to 500 answers older than FEEDBACK_KEEP_DAYS. The rows stay. It never reads ASK or the
 * 'ask:off' row: switching the Ask off never stops old text being cleared. Best-effort: never
 * throws (before migration 0018 the table is missing and it only warns).
 */
export async function sweepOldFeedback(random = Math.random()): Promise<void> {
  if (random >= FEEDBACK_SWEEP_ODDS) return;
  try {
    await q(
      `UPDATE ${t("feedback")} SET body = NULL
        WHERE created_at < now() - INTERVAL '${FEEDBACK_KEEP_DAYS} days' AND body IS NOT NULL
        LIMIT 500`,
    );
  } catch (e) {
    console.warn("[ask] old answers not cleared", e instanceof Error ? e.message : e);
  }
}
