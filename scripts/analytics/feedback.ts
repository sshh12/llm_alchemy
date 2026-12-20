// The Ask's review: what players answered to "what would make this game better?", by arm of its
// four wordings (server/game/feedback.ts; ASK in server/game/arm.ts).
//
//   npm run feedback -- [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--arm a|b|c|d] [--latest 50]
//                       [--flagged] [--blind] [--json .analytics/feedback-<date>.json] [--schema alchemy]
//
// Prints, for the rows shown from --since to --until (the player's local day when shown):
//   1 per arm: shown, opened (reached the writing sheet), sent, text answers (scrubbed text of
//     USEFUL_LEN characters or more), chip-only answers, dismissed, timed out; the useful-answer
//     rate (text answers per shown) and the any-answer rate (sent per shown), each with its
//     Wilson 95% interval; the median length of the text answers. The decision's numbers: wait
//     for DECISION.shownPerArm shown in every arm, then a winner beats arm a on the useful-answer
//     rate with intervals that do not overlap (the review's tags must not say it is less useful;
//     within about 5 points of the leader, prefer d, the sharing arm: the goal is growth).
//   2 the chips by arm: make, harder, friends, show, none.
//   3 the latest --latest answers that have text, newest first: day, arm, device, school,
//     discoveries (a bucket), days played, chip, flagged, the text. --flagged keeps only flagged
//     rows (the scrub removed something, or a word failed the school-safety list). --blind hides
//     the arm and shuffles the rows with a fixed seed, so the answers can be tagged (actionable /
//     vague / junk, and "share" for ideas about showing, racing or inviting others) without
//     knowing the arm. --arm keeps one arm everywhere.
// Suggested cadence: weekly, `npm run feedback -- --since <the last review's day>`.
//
// Read-only: one session in a READ ONLY transaction at a follower-read timestamp. It writes
// nothing to the database. Players: players joined only to leave out crawlers
// (acq_ua_class = 'bot'), players switched away and ANALYTICS_INTERNAL_PLAYERS. It prints no id
// of any kind (no row id, player id, public id or network): the text is what a child typed, kept
// only to be read here. --json writes the same, under .analytics/ (gitignored).
import "../lib/env.ts";
import fs from "node:fs";
import path from "node:path";
import { parseArgs as nodeParseArgs } from "node:util";
import { ASK_ARMS, ASK_CHIPS, type AskArm, type AskChip } from "../../src/shared/api.ts";
import { isMain, printTable, runMain } from "../lib/cli.ts";
import { createPool, resolveSchema } from "../lib/db.ts";

/** A text answer is "useful" for the primary rate from this many characters (scrubbed, without the chip's words). */
export const USEFUL_LEN = 15;
/** The decision waits for this many shown in every arm. */
export const DECISION = { shownPerArm: 150, preferSharingWithinPoints: 5 } as const;

export interface Options {
  since: string | null;
  until: string | null;
  arm: AskArm | null;
  latest: number;
  flagged: boolean;
  blind: boolean;
  json: string | null;
  schema: string | undefined;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The command line, checked. Throws on a malformed value. */
export function parseArgs(argv: string[]): Options {
  const { values } = nodeParseArgs({
    args: argv,
    options: {
      since: { type: "string" },
      until: { type: "string" },
      arm: { type: "string" },
      latest: { type: "string" },
      flagged: { type: "boolean" },
      blind: { type: "boolean" },
      json: { type: "string" },
      schema: { type: "string" },
    },
  });
  for (const k of ["since", "until"] as const) {
    if (values[k] !== undefined && !DAY_RE.test(values[k])) throw new Error(`--${k} takes a day, YYYY-MM-DD`);
  }
  if (values.arm !== undefined && !(ASK_ARMS as readonly string[]).includes(values.arm)) throw new Error(`--arm takes one of ${ASK_ARMS.join(", ")}`);
  const latest = values.latest === undefined ? 50 : Number(values.latest);
  if (!Number.isInteger(latest) || latest < 0) throw new Error("--latest takes a whole number, 0 or more");
  return {
    since: values.since ?? null,
    until: values.until ?? null,
    arm: (values.arm as AskArm | undefined) ?? null,
    latest,
    flagged: values.flagged ?? false,
    blind: values.blind ?? false,
    json: values.json ?? null,
    schema: values.schema,
  };
}

/** The Wilson score interval of k successes in n (z = 1.96: 95%). All zeros for n = 0. */
export function wilson(k: number, n: number, z = 1.96): { p: number; lo: number; hi: number } {
  if (!(n > 0)) return { p: 0, lo: 0, hi: 0 };
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { p, lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

/** The median, or null for none. */
export function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** The library size when shown, coarsely: never the exact count beside the text. */
export function bucketDiscoveries(n: number): string {
  if (n >= 250) return "250+";
  if (n >= 100) return "100-249";
  if (n >= 40) return "40-99";
  return "<40";
}

/** One row of feedback as the review reads it: no id of any kind. */
export interface FeedbackRow {
  day: string;
  arm: AskArm;
  outcome: "shown" | "sent" | "dismissed" | "timeout";
  opened: boolean;
  chip: AskChip | null;
  body: string | null;
  body_len: number | null;
  flagged: boolean;
  discoveries: number;
  days_active: number;
  device: string | null;
  school: boolean;
}

const rate = (k: number, n: number) => {
  const w = wilson(k, n);
  return { pct: n > 0 ? round1(100 * w.p) : null, lo: round1(100 * w.lo), hi: round1(100 * w.hi) };
};
const round1 = (v: number) => Math.round(v * 10) / 10;

/** A text answer that counts for the primary rate. */
const useful = (r: FeedbackRow) => r.outcome === "sent" && r.body !== null && (r.body_len ?? 0) >= USEFUL_LEN;

/** The per-arm numbers (section 1). */
export function armStats(rows: readonly FeedbackRow[]) {
  return ASK_ARMS.map((arm) => {
    const mine = rows.filter((r) => r.arm === arm);
    const sent = mine.filter((r) => r.outcome === "sent");
    const text = mine.filter(useful);
    const chipOnly = sent.filter((r) => r.body === null && r.chip !== null);
    return {
      arm,
      shown: mine.length,
      opened: mine.filter((r) => r.opened).length,
      sent: sent.length,
      text: text.length,
      chip_only: chipOnly.length,
      dismissed: mine.filter((r) => r.outcome === "dismissed").length,
      timeout: mine.filter((r) => r.outcome === "timeout").length,
      useful: rate(text.length, mine.length),
      any: rate(sent.length, mine.length),
      median_len: median(text.map((r) => r.body_len ?? 0)),
    };
  });
}

/** The chips by arm (section 2). */
export function chipTally(rows: readonly FeedbackRow[]) {
  return ASK_ARMS.map((arm) => {
    const sent = rows.filter((r) => r.arm === arm && r.outcome === "sent");
    return { arm, ...Object.fromEntries(ASK_CHIPS.map((c) => [c, sent.filter((r) => r.chip === c).length])), none: sent.filter((r) => r.chip === null).length } as { arm: AskArm } & Record<AskChip | "none", number>;
  });
}

/** The decision's state: whether every arm has enough, and which arms beat a with intervals apart. */
export function decision(stats: ReturnType<typeof armStats>) {
  const enough = stats.every((s) => s.shown >= DECISION.shownPerArm);
  const a = stats.find((s) => s.arm === "a")!;
  const beats = stats.filter((s) => s.arm !== "a" && s.shown > 0 && a.shown > 0 && s.useful.lo > a.useful.hi).map((s) => s.arm);
  return { enough, beats_a: beats };
}

/** The columns of the latest answers, in order: never an id. */
export const LATEST_COLUMNS = ["day", "arm", "device", "school", "discoveries", "days", "chip", "flagged", "text"] as const;

/** A fixed-seed generator (mulberry32), so a blind order is the same on every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The latest `n` answers with text, newest first (rows arrive newest first), as table rows of
 * LATEST_COLUMNS. `blind`: the arm hidden and the rows shuffled with a fixed seed.
 */
export function rowsToTable(rows: readonly FeedbackRow[], opts: { latest: number; flagged?: boolean; blind?: boolean }): Record<(typeof LATEST_COLUMNS)[number], string | number>[] {
  let picked = rows.filter((r) => r.outcome === "sent" && r.body !== null && (!opts.flagged || r.flagged)).slice(0, opts.latest);
  if (opts.blind) {
    const rnd = seeded(20_261_219);
    picked = [...picked];
    for (let i = picked.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [picked[i], picked[j]] = [picked[j]!, picked[i]!];
    }
  }
  return picked.map((r) => ({
    day: r.day,
    arm: opts.blind ? "?" : r.arm,
    device: r.device ?? "-",
    school: r.school ? "yes" : "",
    discoveries: bucketDiscoveries(r.discoveries),
    days: r.days_active,
    chip: r.chip ?? "",
    flagged: r.flagged ? "!" : "",
    text: r.body ?? "",
  }));
}

/** The statement: the rows in the span, newest first, real players only, no ids. Parameters: $1 internal ids, $2 since, $3 until. */
export const feedbackSql = (s: string): string =>
  `SELECT f.day::STRING AS day, f.arm, f.outcome, f.opened, f.chip, f.body, f.body_len, f.flagged,
          f.discoveries, f.days_active, f.device, f.school
     FROM ${s}.feedback f JOIN ${s}.players p ON p.id = f.player_id
    WHERE coalesce(p.acq_ua_class, '') <> 'bot' AND p.switched_away_at IS NULL AND NOT (p.public_id::STRING = ANY($1::STRING[]))
      AND ($2::DATE IS NULL OR f.day >= $2::DATE) AND ($3::DATE IS NULL OR f.day <= $3::DATE)
    ORDER BY f.created_at DESC`;

const pctText = (r: { pct: number | null; lo: number; hi: number }) => (r.pct === null ? "-" : `${r.pct.toFixed(1)}% [${r.lo.toFixed(1)}-${r.hi.toFixed(1)}]`);

async function main(): Promise<void> {
  const o = parseArgs(process.argv.slice(2));
  const s = resolveSchema(o.schema);
  const internal = (process.env.ANALYTICS_INTERNAL_PLAYERS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const pool = createPool(1);
  const db = await pool.connect();
  let all: FeedbackRow[];
  try {
    await db.query("BEGIN TRANSACTION READ ONLY");
    await db.query("SET TRANSACTION AS OF SYSTEM TIME follower_read_timestamp()");
    await db.query("SET TIME ZONE 'UTC'");
    const res = await db.query<FeedbackRow>(feedbackSql(s), [internal, o.since, o.until]);
    await db.query("COMMIT");
    all = res.rows.map((r) => ({ ...r, body_len: r.body_len === null ? null : Number(r.body_len), discoveries: Number(r.discoveries), days_active: Number(r.days_active) }));
  } finally {
    db.release();
    await pool.end();
  }
  const rows = o.arm ? all.filter((r) => r.arm === o.arm) : all;
  const stats = armStats(rows);
  const d = decision(stats);
  const span = `${o.since ?? "the start"} to ${o.until ?? "now"}`;

  console.log(`The Ask, ${span}: ${rows.length} shown${o.arm ? ` (arm ${o.arm} only)` : ""}${internal.length ? `, ${internal.length} internal players left out` : ""}.\n`);
  if (!o.blind) {
    printTable(
      stats.map((x) => ({
        arm: x.arm,
        shown: x.shown,
        opened: x.opened,
        sent: x.sent,
        [`text ${USEFUL_LEN}+`]: x.text,
        "chip only": x.chip_only,
        dismissed: x.dismissed,
        timeout: x.timeout,
        "useful rate [95%]": pctText(x.useful),
        "any answer [95%]": pctText(x.any),
        "median len": x.median_len ?? "-",
      })),
    );
    console.log(
      `\n${d.enough ? `Every arm has ${DECISION.shownPerArm}+ shown.` : `Not yet ${DECISION.shownPerArm} shown in every arm: no decision.`} ` +
        `Beating arm a with intervals apart: ${d.beats_a.length ? d.beats_a.join(", ") : "none"}. ` +
        `Within about ${DECISION.preferSharingWithinPoints} points of the leader, prefer d (sharing).\n`,
    );
    printTable(chipTally(rows));
    console.log("");
  }
  const table = rowsToTable(rows, { latest: o.latest, flagged: o.flagged, blind: o.blind });
  console.log(`Latest ${table.length} answers with text${o.flagged ? ", flagged only" : ""}${o.blind ? ", blind (arm hidden, order shuffled)" : ", newest first"}:`);
  printTable(table);
  if (o.json) {
    const file = path.resolve(o.json);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ schema: s, span: { since: o.since, until: o.until }, arm: o.arm, ...(o.blind ? {} : { arms: stats, chips: chipTally(rows), decision: d }), latest: table }, null, 1));
    console.log(`\nwrote ${file}`);
  }
}

if (isMain(import.meta.url)) runMain(main);
