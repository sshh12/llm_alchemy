// App-level fixed-window rate limits and global budgets, stored in <schema>.counters.
// Netlify's platform rules (300 combine / 60 image requests per IP per minute) sit in front
// of these; these add per-player limits, longer windows and money budgets.
//
// A request "hits" several limits at once with ONE multi-row upsert statement (single
// round trip, retried server-side by CockroachDB), in two stages:
//   1. Per-player/per-IP limits are charged and checked. If one is over, only the violated
//      rule(s) keep this charge and every other local counter of the hit is refunded, so
//      hammering keeps you limited on the rule you broke, but a 1-minute throttle never turns
//      into an hour or day lock (and one fast student never eats the class's per-IP budget).
//      Global budgets are not touched.
//   2. Global budgets are charged only once those pass (a second round trip, only where a
//      request carries both: new recipes, image generations and sorts). If a budget is over,
//      every counter of the hit (budgets and locals) is refunded: the request was not served.
// So counters count served requests, plus the rejected attempts on the rule that rejected
// them. Refunds are one decrement statement, on the denial path only; every denial also bumps
// the daily stat "denied:<rule>" (bumpStat). Rows expire via row-level TTL.
//
// Limits (subject = player id or keyed hash of the client /64 or IPv4 address):
//
// | Rule                    | Subject | Limit     | Window | Rationale                                                  |
// |-------------------------|---------|-----------|--------|------------------------------------------------------------|
// | bootstrap.ip            | ip      | 600       | 1 h    | one call per page load; a 30-seat classroom behind one NAT |
// | create.ip               | ip      | 60        | 1 h    | new players (also PoW-gated); a classroom twice over       |
// | create.ip.day           | ip      | 300       | 1 d    |                                                            |
// | adopt.ip                | ip      | 10        | 1 h    | legacy adoption: ids were public (2023 creator ids), so    |
// |                         |         |           |        | adopt-once is the defense; this only slows mass claiming   |
// | combine.player          | player  | 60        | 1 min  | humans manage ~10-30/min; bots go much faster              |
// | combine.player.hour     | player  | 1,500     | 1 h    |                                                            |
// | combine.ip.hour         | ip      | 20,000    | 1 h    | backstop if the platform rule is missing                   |
// | llm.player              | player  | 40        | 1 min  | brand-new recipes only (each one is an LLM call); at 20,   |
// |                         |         |           |        | 160+ students sat at exactly the cap (2026-11)             |
// | llm.player.hour         | player  | 600       | 1 h    |                                                            |
// | llm.player.day          | player  | 1,500     | 1 d    | ~1 player-day/day reaches it; the per-player cost backstop |
// | llm.ip.hour             | ip      | 8,000     | 1 h    | a school behind one IP: a class makes ~125-150 LLM/min     |
// | llm.ip.day              | ip      | 25,000    | 1 d    | the largest iPad school used 70-81% of the old 6,000       |
// | image.player.hour       | player  | 30        | 1 h    | generations actually started (not polls, not ready art,    |
// | image.player.day        | player  | 60        | 1 d    | not deferrals); fairness: the top 10 made 69% of requests; |
// |                         |         |           |        | the day count also sets the player's fresh lead (below)    |
// | image.backlog.player.day| player  | 20        | 1 d    | backlog-lane art only (not discovered in the last 20 min)  |
// | image.ip.hour           | ip      | 300       | 1 h    | binds a classroom first: ~11 starts per seat per hour for  |
// |                         |         |           |        | 26 seats on one IP, below image.player.hour                |
// | image.ip.day            | ip      | 1,500     | 1 d    | 25 seats x image.player.day 60                             |
// | reset.player            | player  | 10        | 1 h    |                                                            |
// | transfer.player         | player  | 30        | 1 h    |                                                            |
// | redeem.ip               | ip      | 30        | 1 h    | codes are HMAC-signed; this only caps lookups              |
// | labkey.player           | player  | 30        | 1 h    | "Show my lab key" (server/game/labKey.ts)                  |
// | labkey.redeem.ip        | ip      | 150       | 1 h    | tries at a four-word lab key: a class getting its labs     |
// |                         |         |           |        | back at 8 am shares one address; a key is 40 random bits,  |
// |                         |         |           |        | so with 1,000 keys issued one guess in a billion is right  |
// | sort.player             | player  | 40        | 1 min  | /api/sort requests; has no platform rule (both are used),  |
// | sort.player.hour        | player  | 400       | 1 h    | so these are the only gate; the client batches discoveries |
// | sort.ip.hour            | ip      | 4,000     | 1 h    | classroom backstop                                         |
// | sort.items.player.hour  | player  | 50,000    | 1 h    | cost = Jev questions (rank 1, groups 2 per element):       |
// | sort.items.player.day   | player  | 150,000   | 1 d    | ~2 full re-sorts of a 25k library per hour; one player     |
// |                         |         |           |        | used 431k of a day's 523k questions (2026-11-22)           |
// | sort.items.ip.hour      | ip      | 400,000   | 1 h    |                                                            |
// | sort.items.ip.day       | ip      | 1,000,000 | 1 d    |                                                            |
// | report.player           | player  | 20        | 1 d    | "Report this element"; duplicates are already ignored      |
// | school.player           | player  | 60        | 1 h    | "Your school today" wall opens (POST /api/player action    |
// |                         |         |           |        | "school"); the answer is cached a minute per network       |
// | jar.player              | player  | 20        | 1 h    | Night Jar actions (POST /api/player "jar-set" and          |
// |                         |         |           |        | "jar-open" together; server/game/jar.ts): a child needs    |
// |                         |         |           |        | two a day, and each one reads the player's whole library   |
// | ask.player              | player  | 6         | 1 d    | the Ask (POST /api/player "ask-shown", "ask-sent" and      |
// |                         |         |           |        | "ask-dismiss" together; server/game/feedback.ts): a player |
// |                         |         |           |        | makes two calls once ever; the rest is room for retries    |
//
// Global budgets (all players): new recipes LLM_DAILY_CAP (200,000/UTC day ≈ $20 at one model
// call each; more when late or failed calls get their fallback: one combination can make up to
// four model calls (the first, its fallback, the corrective retry, its fallback) and a fallback
// call costs four to five times a main one. The fallback calls for a late or failed call are
// held to FALLBACK_DAILY_MAX a UTC day (12,000, about $6; server/game/combine.ts), so the worst
// case is two main calls per combination (the first and the corrective retry) plus at most
// that many fallback calls a day; see server/env.ts), images IMAGE_DAILY_CAP at most
// (2,000/UTC day ≈ $10.60; see server/env.ts), new players PLAYER_DAILY_CAP (20,000/UTC day),
// and custom-sort scoring JEV_DAILY_CAP (2,500,000 Jev questions/UTC day ≈ $10-13), charged by
// /api/sort and by the sort score /api/combine piggybacks on a discovery; when it runs out only
// custom sorting stops.
//
// Model calls and images share one OpenAI budget, OPENAI_DAILY_USD ($16.50 a UTC day). Model
// calls come first and are never held back for it; a day's image cap is what they leave
// (imageCapFor, read once a day per instance by imageCapToday), between IMAGE_DAILY_FLOOR (500)
// and IMAGE_DAILY_CAP. For this budget a day's model calls are its new recipes (budget.llm), its
// second asks ("neh:reask") and its fallback calls for a late or failed call ("llm:hedged" and
// "llm:retried"). A fallback call counts as FALLBACK_CALL_WEIGHT (5) calls, because it costs
// about five main calls. So what a slow morning spends on the fallback model is taken out of
// the art of the 7 days after it. Fallback calls are counted from UTC day 2026-12-16
// (FALLBACK_COUNTED_FROM). The budget does not count a corrective retry ("llm:corrected", one at
// most per combination) or the fallback call of a second ask (no stat counts that one).
//
// The image budget is PACED (imageBudget): its allowance rises through the UTC day with the
// hours players discover things in, so the day's art is not spent by mid-morning. Fresh art may
// run ahead of that pace, furthest for a player's first image of the day and not at all from
// the sixth (freshLead, counted by image.player.day), so every player's first images go first.
// A request over pace is deferred, not failed: the tile keeps its emoji placeholder and asks
// again later.
import type { ArtLane } from "../src/shared/api.ts";
import { q, t } from "./db.ts";
import { IMAGE_DAILY_FLOOR, IMAGE_USD, LLM_CALL_USD, env } from "./env.ts";
import { errors } from "./http.ts";

export interface Limit {
  name: string;
  limit: number;
  windowMs: number;
  /**
   * Paced budget: how much of `limit` may be used by `nowMs` (rising through the window, never
   * above `limit`). A count passes while it is at most this, rounded up to a whole unit
   * (grantableAt). The counter is keyed by `name` alone, so paced variants of one budget (the
   * art lanes) share it.
   */
  allowance?: (nowMs: number) => number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Global budget rows and daily stats are kept this long past their window, as history. */
const HISTORY_MS = 90 * DAY;
/** Shortest retry hint for a paced denial (the allowance grows continuously). */
const PACE_MIN_RETRY_MS = MIN;

const rule = (name: string, limit: number, windowMs: number): Limit => ({ name, limit, windowMs });

export const LIMITS = {
  bootstrapIp: rule("bootstrap.ip", 600, HOUR),
  // CREATE_IP_HOURLY lets the e2e environment (one IP, over 100 players per full run) raise this.
  createIp: rule("create.ip", Number(process.env.CREATE_IP_HOURLY) || 60, HOUR),
  createIpDay: rule("create.ip.day", 300, DAY),
  adoptIp: rule("adopt.ip", 10, HOUR),
  combinePlayer: rule("combine.player", 60, MIN),
  combinePlayerHour: rule("combine.player.hour", 1_500, HOUR),
  combineIpHour: rule("combine.ip.hour", 20_000, HOUR),
  llmPlayer: rule("llm.player", 40, MIN),
  llmPlayerHour: rule("llm.player.hour", 600, HOUR),
  llmPlayerDay: rule("llm.player.day", 1_500, DAY),
  llmIpHour: rule("llm.ip.hour", 8_000, HOUR),
  llmIpDay: rule("llm.ip.day", 25_000, DAY),
  imagePlayerHour: rule("image.player.hour", 30, HOUR),
  imagePlayerDay: rule("image.player.day", 60, DAY),
  /** Charged only for backlog-lane generations (server/game/images.ts). */
  imageBacklogPlayerDay: rule("image.backlog.player.day", 20, DAY),
  imageIpHour: rule("image.ip.hour", 300, HOUR),
  imageIpDay: rule("image.ip.day", 1_500, DAY),
  resetPlayer: rule("reset.player", 10, HOUR),
  transferPlayer: rule("transfer.player", 30, HOUR),
  redeemIp: rule("redeem.ip", 30, HOUR),
  labKeyPlayer: rule("labkey.player", 30, HOUR),
  labKeyRedeemIp: rule("labkey.redeem.ip", 150, HOUR),
  // Custom library sort. Request counts are charged up front; the items limits are charged
  // with cost = Jev questions once the owned elements are loaded.
  sortPlayer: rule("sort.player", 40, MIN),
  sortPlayerHour: rule("sort.player.hour", 400, HOUR),
  sortIpHour: rule("sort.ip.hour", 4_000, HOUR),
  sortItemsPlayerHour: rule("sort.items.player.hour", 50_000, HOUR),
  sortItemsPlayerDay: rule("sort.items.player.day", 150_000, DAY),
  sortItemsIpHour: rule("sort.items.ip.hour", 400_000, HOUR),
  sortItemsIpDay: rule("sort.items.ip.day", 1_000_000, DAY),
  reportPlayer: rule("report.player", 20, DAY),
  schoolPlayer: rule("school.player", 60, HOUR),
  /** Both Night Jar actions together (server/game/jar.ts). */
  jarPlayer: rule("jar.player", 20, HOUR),
  /** The "Keep" counters (server/game/keep.ts): a player sends at most a handful, ever. */
  keepPlayer: rule("keep.player", 10, DAY),
  /** The Ask's three actions together (server/game/feedback.ts): two calls, once per player, ever. */
  askPlayer: rule("ask.player", 6, DAY),
} satisfies Record<string, Limit>;

/** Global budgets, read lazily so env overrides apply. Subject is always "all". */
export const BUDGETS = {
  get llm() {
    return rule("budget.llm", env.llmDailyCap, DAY);
  },
  /**
   * Un-paced, at the most a day can have. Image generations charge its counter through
   * imageBudget(lane, had, cap): paced, with the day's cap (imageCapToday) as the limit.
   */
  get image() {
    return rule("budget.image", env.imageDailyCap, DAY);
  },
  get players() {
    return rule("budget.players", env.playerDailyCap, DAY);
  },
  /** Jev questions (custom library sort), charged with `cost`. */
  get jev() {
    return rule("budget.jev", env.jevDailyCap, DAY);
  },
};

// ---------------------------------------------------------------- the day's image cap

/** A day's image cap looks at the model calls of this many complete UTC days before it. */
const IMAGE_CAP_DAYS = 7;
/**
 * How many model calls one fallback call is in a day's count (imageCapToday). A call to the
 * fallback model costs about $0.0005, five times LLM_CALL_USD (FALLBACK_MODEL in
 * server/ai/llm.ts has the measurement), and imageCapFor prices every call at LLM_CALL_USD. The
 * check-in keeps its own copy (scripts/analytics/checkin.ts).
 */
export const FALLBACK_CALL_WEIGHT = 5;
/**
 * The first UTC day whose fallback calls are in its count: the first full day of the fallback
 * model. On earlier days "llm:hedged" and "llm:retried" counted identical calls to the main
 * model, which the count never held, and those days stay as they were.
 */
export const FALLBACK_COUNTED_FROM = "2026-12-16";
/** 00:00 UTC of FALLBACK_COUNTED_FROM. */
const FALLBACK_COUNTED_FROM_MS = Date.parse(`${FALLBACK_COUNTED_FROM}T00:00:00Z`);

/**
 * The image cap of a UTC day under the OpenAI budget (server/env.ts openaiDailyUsd). Model calls
 * are always paid first and images get what is left:
 *   clamp(floor((OPENAI_DAILY_USD − calls × LLM_CALL_USD) / IMAGE_USD), IMAGE_DAILY_FLOOR, IMAGE_DAILY_CAP)
 * where `calls` is the most model calls of any of the 7 complete UTC days before that day.
 * Complete days keep the cap constant through the day (the pacing below needs a fixed cap), and
 * the 7-day maximum keeps a quiet weekend from raising Monday's cap. A day busier than all 7
 * before it still costs more than the budget, and lowers the cap from the next day. The floor
 * keeps every player's first image possible, at up to 500 × IMAGE_USD = $2.65 a day over the
 * budget, and never lifts a cap above IMAGE_DAILY_CAP. A count that is not a finite number
 * gives IMAGE_DAILY_CAP. `cap` and `usd` are the two settings, for a caller that holds its own
 * (scripts/analytics/checkin.ts).
 */
export function imageCapFor(maxCallsOfPrior7Days: number, cap = env.imageDailyCap, usd = env.openaiDailyUsd): number {
  if (!Number.isFinite(maxCallsOfPrior7Days)) return cap;
  // 1e-6 of an image absorbs float noise, so an exact division (2,000 at 59,000 calls) is not floored one low.
  const left = Math.floor((usd - Math.max(0, maxCallsOfPrior7Days) * LLM_CALL_USD) / IMAGE_USD + 1e-6);
  return Math.min(cap, Math.max(IMAGE_DAILY_FLOOR, left));
}

/** What imageCapToday last read, and the UTC day it read it for. */
let capRead: { day: number; calls: number } | null = null;

/**
 * Today's image cap (imageCapFor). A day's model calls are its budget.llm counter, plus its
 * "neh:reask" stat (a second ask is a model call that budget.llm does not count), plus
 * FALLBACK_CALL_WEIGHT times its "llm:hedged" and "llm:retried" stats (each counts one call to
 * the fallback model, which budget.llm does not count either). The fallback calls are model
 * calls the budget pays for: a slow morning's are taken out of the art of the 7 days after it.
 * Only days from FALLBACK_COUNTED_FROM have them added, and the two stats of an earlier day are
 * not read. A corrective retry ("llm:corrected") and the fallback call of a second ask are in no
 * day's count. A row that does not exist reads as 0. The rows of the 7 days before today are
 * read in one statement and the result is kept in memory for the rest of the UTC day, so a warm
 * instance reads once a day. Never throws: a failed read logs a warning and answers from the
 * last read, or with IMAGE_DAILY_CAP when there is none, and the next call reads again.
 */
export async function imageCapToday(nowMs = Date.now()): Promise<number> {
  const day = windowOf(nowMs, DAY).index;
  if (capRead?.day === day) return imageCapFor(capRead.calls);
  try {
    const llm = BUDGETS.llm;
    // A day's keys: the calls counted one for one, and the fallback calls of a day that counts them.
    const days = Array.from({ length: IMAGE_CAP_DAYS }, (_, i) => {
      const at = nowMs - (i + 1) * DAY;
      return {
        main: [counterKey(llm, "all", at), statKey("neh:reask", at)],
        fallback: at >= FALLBACK_COUNTED_FROM_MS ? [statKey("llm:hedged", at), statKey("llm:retried", at)] : [],
      };
    });
    const keys = days.flatMap((d) => [...d.main, ...d.fallback]);
    const rows = await q<{ key: string; count: string }>(`SELECT key, count FROM ${t("counters")} WHERE key = ANY($1::STRING[])`, [keys]);
    const counts = new Map(rows.map((r) => [r.key, Number(r.count)]));
    const sum = (of: string[]) => of.reduce((n, key) => n + (counts.get(key) ?? 0), 0);
    const calls = Math.max(...days.map((d) => sum(d.main) + FALLBACK_CALL_WEIGHT * sum(d.fallback)));
    capRead = { day, calls };
    return imageCapFor(calls);
  } catch (e) {
    console.warn("[ratelimit] image cap read failed", (e as Error).message);
    return capRead ? imageCapFor(capRead.calls) : env.imageDailyCap;
  }
}

// ---------------------------------------------------------------- art pacing

/**
 * Weekday share (%) of world-first discoveries by UTC hour, 0..23 (GA, 2026-11-16..20; sums to
 * 100). US school hours (13-21 UTC) hold about two thirds of them.
 */
const ART_HOURLY_SHARE = [
  3.0, 4.1, 4.0, 3.4, 2.8, 1.8, 1.5, 1.8, 1.0, 1.6, 1.2, 1.8, 3.0, 5.0, 6.3, 10.0, 7.9, 7.0, 6.5, 7.8, 9.6, 4.5, 1.8, 2.6,
];
const ART_CDF = (() => {
  const total = ART_HOURLY_SHARE.reduce((a, b) => a + b, 0);
  const cdf = [0];
  for (const s of ART_HOURLY_SHARE) cdf.push(cdf[cdf.length - 1]! + s / total);
  cdf[24] = 1;
  return cdf;
})();

/** Share (0..1) of a UTC day's discoveries made by `nowMs`, linear within each hour. */
export function dayTrafficShare(nowMs: number): number {
  const hours = (((nowMs % DAY) + DAY) % DAY) / HOUR;
  const h = Math.min(23, Math.floor(hours));
  return ART_CDF[h]! + (ART_CDF[h + 1]! - ART_CDF[h]!) * (hours - h);
}

/**
 * How far ahead of the day's traffic fresh art (ArtLane, server/game/images.ts) may spend, in
 * percent of the daily cap: 45 for a player's first image of the UTC day, 9 less for each image
 * already started for them (45, 36, 27, 18, 9, then none from the sixth on). So the first images
 * of every player's day go first: with one 10% lead for all, 31 heavy players took 48% of a
 * day's images and 19% of the players who met an unpainted tile got none (2026-12-02).
 */
const FRESH_LEAD_FIRST_PCT = 45;
const FRESH_LEAD_STEP_PCT = 9;
/**
 * Backlog art only spends while spending is at least 5% of the cap behind the day's traffic, so
 * it fills quiet hours and never crowds out fresh results.
 */
const BACKLOG_LEAD = -0.05;

/** The fresh lead, as a share of the cap, of a player with `had` images started today. */
const freshLead = (had: number): number => Math.max(0, FRESH_LEAD_FIRST_PCT - FRESH_LEAD_STEP_PCT * had) / 100;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * The image budget as `lane` sees it: the BUDGETS.image counter with `cap` as its limit and a
 * paced allowance. `cap` is the day's cap (imageCapToday; IMAGE_DAILY_CAP when not given),
 * share = dayTrafficShare(t) and `had` = the images this player has had started today (the
 * image.player.day count before this request; only the fresh lane uses it):
 *   fresh:   cap × (share + freshLead(had) × (1 − share)), the pace line cap × share from the sixth image on
 *   backlog: cap × max(0, share − 0.05)
 * The fresh lead tapers to nothing as the day's traffic completes, so the cap lasts to 24:00
 * UTC: a constant lead would spend it early and leave 1-4 pm Pacific without new art. For any
 * `had`, a line only rises through the day and never passes the cap, which the retry hint
 * (paceReachedAt) relies on; so does the cap being the same all day. A line reaches the cap only
 * as the day ends, so a count is checked against it rounded up to a whole image (grantableAt):
 * the day's last image can be granted, in the last minutes before 24:00 UTC.
 */
export function imageBudget(lane: ArtLane, had = 0, cap = env.imageDailyCap): Limit {
  const lead = lane === "fresh" ? freshLead(had) : BACKLOG_LEAD;
  const pace = (share: number) => clamp01(lead >= 0 ? share + lead * (1 - share) : share + lead);
  return { ...BUDGETS.image, limit: cap, allowance: (nowMs) => cap * pace(dayTrafficShare(nowMs)) };
}

// ---------------------------------------------------------------- counting

export interface Hit {
  limit: Limit;
  subject: string;
  cost?: number;
}

/** `paced`: a paced budget is ahead of its pace (its cap itself is not spent yet). */
export type HitResult = { ok: true } | { ok: false; limit: Limit; retryAfterMs: number; paced?: true };

/** Fixed window containing `nowMs`. Windows are aligned to the Unix epoch (so daily = UTC days). */
export function windowOf(nowMs: number, windowMs: number): { index: number; startsAt: number; endsAt: number } {
  const index = Math.floor(nowMs / windowMs);
  return { index, startsAt: index * windowMs, endsAt: (index + 1) * windowMs };
}

export function counterKey(limit: Limit, subject: string, nowMs: number): string {
  return `rl:${limit.name}:${subject}:${windowOf(nowMs, limit.windowMs).index}`;
}

/** How much of `limit` may be used at `nowMs`: for a paced limit, its line at that moment. */
export const allowedAt = (limit: Limit, nowMs: number): number =>
  limit.allowance ? Math.min(limit.limit, limit.allowance(nowMs)) : limit.limit;

/**
 * The highest count that passes `limit` at `nowMs`: a paced allowance rounded up to a whole
 * unit, never above the limit. Counts are whole and a paced line stays below its limit until the
 * window ends, so checked against the line itself the last unit could never be granted (images
 * used read 1,780 of 1,781 every day). 1e-6 of a unit absorbs float noise, so a line at a whole
 * number (2,000 × 28% = 560.0000000000002) is not rounded one further.
 */
const grantableAt = (limit: Limit, nowMs: number): number =>
  limit.allowance ? Math.min(limit.limit, Math.ceil(allowedAt(limit, nowMs) - 1e-6)) : limit.limit;

/**
 * When a paced limit's allowance first reaches `count` within the current window (it only grows
 * there), or the window end if it never does. Binary search to the second. This is the line
 * itself, not rounded up: the count passes up to one unit of pace earlier (grantableAt), so a
 * retry at this time is never too early.
 */
function paceReachedAt(limit: Limit, count: number, nowMs: number): number {
  const { endsAt } = windowOf(nowMs, limit.windowMs);
  let hi = endsAt - 1;
  if (allowedAt(limit, hi) < count) return endsAt;
  let lo = nowMs;
  while (hi - lo > 1_000) {
    const mid = Math.floor((lo + hi) / 2);
    if (allowedAt(limit, mid) >= count) hi = mid;
    else lo = mid;
  }
  return hi;
}

interface Violation {
  hit: Hit;
  retryAfterMs: number;
  paced: boolean;
}

/** Every violated limit, given post-increment counts, with the time until a retry can pass. */
function violations(hits: Hit[], counts: Map<string, number>, nowMs: number): Violation[] {
  const out: Violation[] = [];
  for (const h of hits) {
    const count = counts.get(counterKey(h.limit, h.subject, nowMs)) ?? 0;
    if (count <= grantableAt(h.limit, nowMs)) continue;
    const { endsAt } = windowOf(nowMs, h.limit.windowMs);
    const paced = !!h.limit.allowance && count <= h.limit.limit;
    const retryAfterMs = paced
      ? Math.max(1_000, Math.min(endsAt - nowMs, Math.max(PACE_MIN_RETRY_MS, paceReachedAt(h.limit, count, nowMs) - nowMs)))
      : Math.max(1_000, endsAt - nowMs);
    out.push({ hit: h, retryAfterMs, paced });
  }
  return out;
}

const worstOf = (over: Violation[]): Violation => over.reduce((a, b) => (b.retryAfterMs > a.retryAfterMs ? b : a));

/**
 * Given post-increment counts, the violated limit with the longest wait (and that wait). A paced
 * limit's wait is the time until its allowance reaches the count (at least a minute, at most its
 * window end); anything else waits for its window to reset.
 */
export function evaluate(hits: Hit[], counts: Map<string, number>, nowMs: number): HitResult {
  const over = violations(hits, counts, nowMs);
  if (over.length === 0) return { ok: true };
  const w = worstOf(over);
  return { ok: false, limit: w.hit.limit, retryAfterMs: w.retryAfterMs, ...(w.paced ? { paced: true as const } : {}) };
}

export const isBudget = (l: Limit): boolean => l.name.startsWith("budget.");

/** Counter rows for `hits`: one per key, with summed costs. */
function rowsFor(hits: Hit[], nowMs: number): Map<string, { cost: number; expiresAt: string }> {
  const rows = new Map<string, { cost: number; expiresAt: string }>();
  for (const h of hits) {
    const key = counterKey(h.limit, h.subject, nowMs);
    // Keep a row a minute past its window so a slow TTL job never resets a live window; global
    // budgets are kept 90 days as spending history.
    const expiresAt = new Date(windowOf(nowMs, h.limit.windowMs).endsAt + (isBudget(h.limit) ? HISTORY_MS : MIN)).toISOString();
    const prev = rows.get(key);
    rows.set(key, { cost: (prev?.cost ?? 0) + (h.cost ?? 1), expiresAt });
  }
  return rows;
}

/**
 * Increment every counter of `hits` in one statement; returns the post-increment counts. An
 * existing row's expiry only ever moves later: a no-op for rows this code wrote (a key maps to
 * one expiry), and it gives budget rows written before the 90-day history (contract C2) their
 * history expiry on their next charge instead of losing them a minute after the window.
 */
async function charge(hits: Hit[], nowMs: number): Promise<Map<string, number>> {
  const rows = rowsFor(hits, nowMs);
  const keys = [...rows.keys()];
  const result = await q<{ key: string; count: string }>(
    `INSERT INTO ${t("counters")} AS c (key, count, expires_at)
     SELECT k, n, e FROM unnest($1::STRING[], $2::INT8[], $3::TIMESTAMPTZ[]) AS u(k, n, e)
     ON CONFLICT (key) DO UPDATE SET count = c.count + excluded.count, expires_at = greatest(c.expires_at, excluded.expires_at)
     RETURNING key, count`,
    [keys, keys.map((k) => rows.get(k)!.cost), keys.map((k) => rows.get(k)!.expiresAt)],
  );
  return new Map(result.map((r) => [r.key, Number(r.count)]));
}

/** Take back what `hits` charged (denial path only). Best-effort: a failed refund over-counts. */
async function refund(hits: Hit[], nowMs: number): Promise<void> {
  if (hits.length === 0) return;
  const rows = rowsFor(hits, nowMs);
  const keys = [...rows.keys()];
  try {
    await q(
      `UPDATE ${t("counters")} AS c SET count = c.count - u.n
         FROM unnest($1::STRING[], $2::INT8[]) AS u(k, n)
        WHERE c.key = u.k`,
      [keys, keys.map((k) => rows.get(k)!.cost)],
    );
  } catch (e) {
    console.warn("[ratelimit] refund failed", (e as Error).message);
  }
}

/** Report the worst violation, after refunding `give` and counting the denial. */
async function deny(over: Violation[], give: Hit[], nowMs: number): Promise<HitResult> {
  const w = worstOf(over);
  await Promise.all([refund(give, nowMs), bumpStat(`denied:${w.hit.limit.name}`, 1, nowMs)]);
  return { ok: false, limit: w.hit.limit, retryAfterMs: w.retryAfterMs, ...(w.paced ? { paced: true as const } : {}) };
}

/**
 * Charge the counters and report whether all limits still hold (see the header for the two
 * stages and their refunds). One statement when the hits are all local or all global, two when
 * mixed; a denial adds one refund and one stat statement, in parallel.
 */
export async function hit(hits: Hit[], nowMs = Date.now()): Promise<HitResult> {
  const local = hits.filter((h) => !isBudget(h.limit));
  const global = hits.filter((h) => isBudget(h.limit));
  if (local.length > 0) {
    const over = violations(local, await charge(local, nowMs), nowMs);
    if (over.length > 0) {
      const keep = new Set(over.map((v) => counterKey(v.hit.limit, v.hit.subject, nowMs)));
      return deny(over, local.filter((h) => !keep.has(counterKey(h.limit, h.subject, nowMs))), nowMs);
    }
  }
  if (global.length > 0) {
    const over = violations(global, await charge(global, nowMs), nowMs);
    if (over.length > 0) return deny(over, hits, nowMs);
  }
  return { ok: true };
}

/** `hit`, throwing 429 rate_limited (or 503 budget_exhausted for a global budget) naming the rule. */
export async function enforce(hits: Hit[], nowMs = Date.now()): Promise<void> {
  const r = await hit(hits, nowMs);
  if (r.ok) return;
  throw isBudget(r.limit) ? errors.budgetExhausted(r.retryAfterMs, r.limit.name) : errors.rateLimited(r.retryAfterMs, r.limit.name);
}

/** The counters key of the daily stat `name` on the UTC day of `nowMs`. */
export function statKey(name: string, nowMs: number): string {
  return `stat:${name}:${windowOf(nowMs, DAY).index}`;
}

/**
 * Add `n` to the daily stat `name`: counters key `stat:<name>:<UTC day index>` (days since the
 * epoch; statKey), kept until 90 days after that day. Names: "denied:<rule>" (every limit/budget
 * denial), "fizzle:<reason>", "llm:<event>", "llm:corrected:<kind>", "llm:fail:<kind>" and the
 * avoid-list draw's "llm:avoid:first|corrected|fizzle:<arm>" (server/game/combine.ts),
 * "art:<lane>:<outcome>", "pow:issued|redeemed:<audience>" and "pow:issued|redeemed:<bits>"
 * (server/pow.ts, the proof-of-work draw), "feed:hidden" (names the "Fresh from
 * the lab" filter skipped, added on each 60 s cache refresh per instance: server/game/players.ts
 * recentElements), "labkey:issued" (a lab key was created, server/game/labKey.ts),
 * "labkey:redeemed" (a key opened a lab) and "labkey:failed" (a try that opened nothing; both
 * server/game/player.ts), "neh:reask|converted|kept|new" (server/game/combine.ts neverEmpty, only
 * while that experiment is on), "school:shown" (a page load that showed the "Your school today"
 * chip), "school:opened" (a wall request that passed the rule), "save:flagged" (a player was
 * created on a network the "not saved" rule flags, in either arm: server/game/forgetful.ts
 * noteForgetful) and the Night Jar's four (server/game/player.ts, only while that experiment is
 * on): "jar:set" (an element was left in the jar and one new element came out), "jar:refused"
 * (nothing could grow from the element, so nothing was stored), "jar:opened" (a jar was opened on
 * a later day) and "jar:short" (an opened jar held fewer than JAR_GROWS elements, also counted
 * under "jar:opened"), and the Ask's (server/game/player.ts, per arm a-d of ASK_ARMS):
 * "ask:shown:<arm>" (a player's one row was written, so the question was shown),
 * "ask:sent:<arm>" (an answer was stored), "ask:text:<arm>" (an answer with text, not only a
 * chip), "ask:dismissed:<arm>" (closed, or the writing sheet closed unsent), "ask:timeout:<arm>"
 * (the card closed itself untouched) and "ask:chip:<chip>" (an answer's chip). Best-effort and never throws, so callers can await it on any path without
 * risking the request.
 */
export async function bumpStat(name: string, n = 1, nowMs = Date.now()): Promise<void> {
  const day = windowOf(nowMs, DAY);
  try {
    await q(
      `INSERT INTO ${t("counters")} AS c (key, count, expires_at) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET count = c.count + excluded.count`,
      [statKey(name, nowMs), n, new Date(day.endsAt + HISTORY_MS).toISOString()],
    );
  } catch (e) {
    console.warn("[stats] bump failed", name, (e as Error).message);
  }
}

/** Single-use token: true the first time `token` is seen within `ttlMs`. */
export async function consumeOnce(token: string, ttlMs: number, nowMs = Date.now()): Promise<boolean> {
  const rows = await q<{ count: string }>(
    `INSERT INTO ${t("counters")} AS c (key, count, expires_at) VALUES ($1, 1, $2)
     ON CONFLICT (key) DO UPDATE SET count = c.count + 1
     RETURNING count`,
    [`once:${token}`, new Date(nowMs + ttlMs).toISOString()],
  );
  return Number(rows[0]?.count) === 1;
}
