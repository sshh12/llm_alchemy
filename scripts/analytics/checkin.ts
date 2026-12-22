// The check-in: one page on how the game is doing, the latest school week against the four before.
//
//   npm run checkin [-- --json .analytics/checkin.json] [--weeks 8] [--schema alchemy]
//
// By week (Monday to Sunday, by the player's local day), with "!" on a value outside its normal
// range (NORMAL below):
//   1 players who loaded, per school day (the median of the week's school days), and under it
//     those who mixed (a combine that day; about one in five who load does not)
//   2 new players who combined on day 0 ("activated"), all new players, the Google-referred share
//   3 day-0 activation of Google-referred and of direct new players
//   4 new players active again on any of days 1-7, once those days are over
//   5 active players first seen 7 or more days earlier, per school day
//   6 schools: networks with 10 or more players who combined on a weekday
//   7 failed model calls as a share of model calls
//   8 players given art: of the players who met an unpainted tile on a UTC day (they discovered,
//     by combining, an element with no ready art), those with one painted within an hour
// then rows 7 and 8 for the last school days (with GA's users who saw a real combine error and
// users refused by the platform rate limit, when the Google key in .env exists; under row 8 the
// images used of the day's cap, the caps on a line of their own once the OpenAI budget has
// lowered one, with "!" on a day at the floor), and one line each for mixing players (each of
// the last school days by local day, then WAU and MAU-28 of mixing players through the last
// complete local day and the share of MAU-28 who mixed on one day only), the model fallback,
// server denials, element reports, cost (it says so when that budget lowered a shown day's
// image cap), function calls, data checks, the lab key and "Your school today". To read five
// of them:
//   Image cap      a UTC day's cap is what the model calls of the busiest of the 7 days before
//                  it leave of the OpenAI budget. A day's model calls are its first asks and
//                  second asks, plus 5 for each of its fallback calls (FALLBACK_CALL_WEIGHT:
//                  one costs about five main calls). The fallback calls are in the cap of
//                  every day from 2026-12-18 (FALLBACK_BUDGETED_FROM, the deploy of that
//                  rule), for the days from 12-16 (FALLBACK_FROM) among its 7. The cap of an
//                  earlier day is printed as the server set it, without them.
//   Model fallback a model call still unanswered after 5 s gets one call to the fallback model
//                  (server/ai/llm.ts). The line gives, as shares of the day's first asks (the
//                  budget.llm counter): the calls that got one, how often its answer was the
//                  one used, and the calls answered after 5 s. Before UTC day 2026-12-16
//                  (FALLBACK_FROM) the second call was an identical one at 3 s, a hedge: a
//                  window that holds such a day reads "Model hedging" and "hedged", with the
//                  same arithmetic.
//                  "The fallback ceiling of 12,000 a day was reached ! on <days>": on a shown
//                  day from 12-18, llm:hedged plus llm:retried came to FALLBACK_DAILY_MAX, and
//                  the slow or failed calls of the rest of that day got no fallback call. On
//                  12-16 and 12-17 the ceiling was 6,000: for those days the line says 6,000.
//   Cost           the total is the images and the model calls that are first asks and second
//                  asks. "Extra model calls" come on top of it: fallback calls, corrective
//                  retries and the hedges of earlier days, how many there were and what they
//                  add. A fallback call (llm:hedged and llm:retried from FALLBACK_FROM) is
//                  priced at FALLBACK_CALL_USD, about five times a main call; every other one
//                  at the price of a main call. The OpenAI budget pays for the fallback calls
//                  among them, through the image cap of the days after (see Image cap). It
//                  counts no corrective retry and none of the earlier hedges.
//   Data checks    every count must be 0. "could not be read !" means the query failed: it
//                  says nothing about the data, and the rest of the page is still good.
//                  "steps at the cap" is no fault: combine saturates a tree cost that would
//                  overflow at 2,147,483,647 (STEPS_MAX), and the INT4 value beside it is the
//                  largest of every other growing INT4 column, so it still sees a real overflow.
//   Lab key        "redeemed" counts uses, not labs or children: "95 redeemed into 25 labs" is
//                  25 labs opened 95 times. The labs are a floor: the database keeps only a
//                  lab's last use, so a lab opened again after the 7 days is not among them.
// Last, the experiments. "Never empty-handed": one line while it is off, and its reads by arm
// once NEVER_EMPTY_FROM below is set; once NEVER_EMPTY_TO is, those reads stop on that day (the
// final read) and a reversal read follows on the same digit with the feature off.
// "Not saved" (SAVE_LAB_FROM below): the activated new
// records created on a flagged network-day, by arm: how many hold a lab key (with the key-share
// gap), how many a key opened again, and how many played on a later day within 7 days, with the
// difference and its 95% interval, the same within each arm of the Night Jar, then the same
// reads over the decision's own records (first days 01-04 to 01-22 with their 7 days over, on
// the networks flagged 12-15 to 12-18), and the rule of the 01-30 read. It reads "not yet readable" while its query fails (the table forgetful_nets
// comes with migration 0014) and "no records yet" until it has one. "The Night Jar"
// (NIGHT_JAR_FROM below): the treatment players with 25 or more elements and how many of them
// planted, the jars set and opened, then by arm the new players with 20 or more discoveries by
// combining on day 0 and how many combined on a later day within 7 days, with the difference
// and its 95% interval and the covariate-adjusted difference (adjustedGap), the day-0 medians
// of both arms, the decision's cohort so far with both differences and the two January bars
// ("!" on a harm stop), the first days read apart, and the rule. Two rules of its own (the notes on
// NIGHT_JAR_PLAN say why). A later day counts only when the server's clock agrees with the
// device's date: the day's last event came 8 hours or more after day 0's first event, or after
// the jar was set; and "opened within 6 hours" on the jars line is a tripwire for jars opened
// by moving the device's date. And the players created on a flagged network-day (the networks
// of "Not saved") are left out of every read but the refused and short counters: on a computer
// that forgets the lab the jar is not shown until the lab is saved. It reads "not yet
// readable" while one of its queries fails (the table jars comes with migration 0015; its
// statements read forgetful_nets too).
// "The Ask" (ASK_FROM below): by arm of its four wordings, the question shown, answered (with
// text or only a chip), closed and timed out since its start day, from the daily stats ask:*,
// and the real players over its bar now with how many of them were asked, to tune the bar.
// Never a word of an answer: those are read with npm run feedback (scripts/analytics/feedback.ts).
// --json also writes what the page is built from: every week, cohorts by day, referrer class and
// device, daily activity, budgets, the server's stat counters and world-firsts painted within an
// hour (row 8 until 2026-12-02; under a fixed image cap it can only fall as players grow).
// --weeks shows more reference weeks; marks always compare with the last four. The first week
// back after the winter break (2027-01-04) is never one (NOT_REFERENCE_WEEKS).
//
// Read-only: one database session with default_transaction_read_only = on, plus GA4's Data API.
// Aggregates only: no player id, public id, IP hash or lab key is ever output (inside SQL, the
// IP hash groups players by network and finds those created on a flagged network-day, and one
// digit of the public id per experiment splits them into its arms; of a lab key only whether a
// player has one is read, and of a jar never which element went in). Player metrics exclude
// crawlers (acq_ua_class = 'bot'), throwaway players left empty through a transfer code or lab
// key (switched_away_at) and internal players: ANALYTICS_INTERNAL_PLAYERS in .env, a
// comma-separated list of players.public_id values. New players also exclude the legacy
// backfill. The image cap printed for a day is what the server's rule of that day gives for it
// (server/ratelimit.ts imageCapFor; "Image cap" above), with IMAGE_DAILY_CAP and
// OPENAI_DAILY_USD from .env (defaults 2,000 and 16.5): keep them equal to the Netlify settings.
import "../lib/env.ts";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type pg from "pg";
import { IMAGE_DAILY_FLOOR, IMAGE_USD, LLM_CALL_USD, env } from "../../server/env.ts";
import { ASK, AVOID_DRAW, KEEP_DOOR, NEVER_EMPTY, NIGHT_JAR, SAVE_LAB, variantOf } from "../../server/game/arm.ts";
import { ASK_MIN } from "../../server/game/feedback.ts";
import { STEPS_MAX } from "../../server/game/dto.ts";
import { imageCapFor } from "../../server/ratelimit.ts";
import { ASK_ARMS } from "../../src/shared/api.ts";
import { JAR_MIN_LIBRARY } from "../../src/shared/jar.ts";
import { isMain, runMain } from "../lib/cli.ts";
import { createPool, resolveSchema } from "../lib/db.ts";
import { type GaReport, gaRows, googleClient, hasGoogleKey } from "./google.ts";
import { placesLines, placesReport } from "./places.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** First day player_days is keyed by the player's local day (migration 0007); earlier rows are UTC. */
const LOCAL_DAYS_FROM = "2026-11-09";
/** First full UTC day with elements.image_ready_at (migration 0008). */
const ART_TIMES_FROM = "2026-11-23";
/** Netlify Functions Level 1: function calls per site per billing period (docs/ARCHITECTURE.md "Stack"). */
const FUNCTION_CALLS_PER_MONTH = 2_000_000;
/** School days in the "last school days" block. */
const LAST_DAYS = 5;
/**
 * Daily stats of the model calls that budget.llm does not count: it is charged once per new
 * combination, and a fallback call (llm:hedged when the first call was still unanswered,
 * llm:retried when it had failed) and a corrective retry (llm:corrected) are each one more call
 * to a model. Before FALLBACK_FROM hedged and retried counted an identical second call to the
 * main model, and llm:third a third one: that stat exists for 2026-12-15 alone. The cost line's
 * model calls and total (modelCallsOn) leave them out and the line gives them beside its total,
 * as "Extra model calls". The image cap counts the fallback calls among them (capCallsOn) and
 * none of the others.
 */
const UNCOUNTED_CALLS = ["llm:hedged", "llm:retried", "llm:third", "llm:corrected"] as const;
/**
 * The first full UTC day with the fallback model (FALLBACK_MODEL in server/ai/llm.ts): from this
 * day on llm:hedged and llm:retried each count one call to that model. On earlier days they
 * counted an identical call to the main model. So it is also the first day whose two stats the
 * image cap counts (FALLBACK_COUNTED_FROM in server/ratelimit.ts; a test keeps the two equal).
 */
export const FALLBACK_FROM = "2026-12-16";
/**
 * How many seconds a first call stays unanswered before it gets the fallback call
 * (HEDGE_AFTER_MS in server/ai/llm.ts; a test keeps the two equal). The fallback line names it.
 */
export const FALLBACK_AFTER_S = 5;
/** Of UNCOUNTED_CALLS, the stats that count a call to the fallback model from FALLBACK_FROM. */
const FALLBACK_CALLS: readonly string[] = ["llm:hedged", "llm:retried"];
/**
 * How many model calls one fallback call counts as in the image cap's arithmetic: it costs
 * about five times a main call (FALLBACK_CALL_WEIGHT in server/ratelimit.ts; a test keeps the
 * two equal).
 */
export const FALLBACK_CALL_WEIGHT = 5;
/**
 * The UTC day of the deploy that made the OpenAI budget pay for fallback calls and raised their
 * ceiling. The image cap of a day from this one counts the fallback calls of the 7 days before
 * it (those from FALLBACK_FROM), and the ceiling of a day from this one is FALLBACK_DAILY_MAX.
 * An earlier day keeps what applied on it: a cap without fallback calls, and the ceiling
 * FALLBACK_DAILY_MAX_BEFORE. The server has no such day: it follows the rule from its deploy.
 */
export const FALLBACK_BUDGETED_FROM = "2026-12-18";
/**
 * The most fallback calls a UTC day starts for a late or failed call, FALLBACK_CALLS together
 * (FALLBACK_DAILY_MAX in server/game/combine.ts; a test keeps the two equal, because importing
 * that module would load the whole game server into this script). The fallback line marks a
 * shown day that reached its ceiling (fallbackMaxOn). The server lets the calls in flight at
 * that moment go, so such a day reads a few dozen above it.
 */
export const FALLBACK_DAILY_MAX = 12_000;
/**
 * The ceiling of the two days before FALLBACK_BUDGETED_FROM. 2026-12-17, a morning of slow
 * model calls, reached it at about 18:00 UTC, which is why it was raised.
 */
const FALLBACK_DAILY_MAX_BEFORE = 6_000;
/** The fallback ceiling that held on a UTC day. */
export const fallbackMaxOn = (day: string): number => (day < FALLBACK_BUDGETED_FROM ? FALLBACK_DAILY_MAX_BEFORE : FALLBACK_DAILY_MAX);
/**
 * About what one call to the fallback model costs: four to five times a main call (LLM_CALL_USD
 * in server/env.ts), measured on 2026-12-15 (FALLBACK_MODEL has the numbers). Only the cost
 * line's "Extra model calls" clause uses it: the image cap counts a fallback call as
 * FALLBACK_CALL_WEIGHT model calls, which comes to the same price. A corrective retry
 * is priced as a main call. One that follows an answer of the fallback model goes to that model
 * instead, and no counter tells the two apart, so that part of the clause reads a little low.
 */
export const FALLBACK_CALL_USD = 0.0005;

/**
 * The "never empty-handed" experiment (server/game/combine.ts neverEmpty; NEVER_EMPTY in
 * server/game/arm.ts): the first local day that began with it switched on, set here when
 * NEVER_EMPTY.enabled is (server/game/arm.ts lists what switching on takes). Null while it has
 * never run: its two queries are then skipped. It stays set once the experiment is off again.
 */
export const NEVER_EMPTY_FROM: string | null = "2026-12-07";
/**
 * The last local day it was on, set when it is switched off for good: its block then reads
 * NEVER_EMPTY_FROM to this day as the final read of the mechanism, and adds the reversal read
 * below. It was switched off for everyone by the deploy of 2026-12-19 UTC, after the 12-18 read
 * (server/game/arm.ts says why). Null while it runs. If that deploy lands later than 12-19 UTC,
 * move this and NEVER_EMPTY_REVERSAL.from to the local days around the deploy.
 */
export const NEVER_EMPTY_TO: string | null = "2026-12-18";
/**
 * The reversal read: discoveries per answered combine by arm of digit 30 over the complete local
 * days `from` to `to`, with the feature off in both arms. It should come out near zero: what the
 * second ask added goes away with it. A gap that stays means the arms differ for another reason,
 * and the 12-07..12-18 read is then worth less. Digit 30 is not given to another experiment
 * before `to` is over.
 */
export const NEVER_EMPTY_REVERSAL = { from: "2026-12-19", to: "2027-01-16" } as const;
/** Its stop dates: the first read, then the decision (no longer read once NEVER_EMPTY_TO is set). */
const NEVER_EMPTY_STOPS = ["2026-12-18", "2027-02-26"] as const;
/**
 * The arm of a players row `p` in the experiment that splits on the hex digit at 0-based index
 * `digit` of the public id, as armOf gives it (server/game/arm.ts): an odd digit is treatment.
 */
const armSql = (digit: number): string => `CASE WHEN substr(p.public_id::STRING, ${digit + 1}, 1) IN ('1', '3', '5', '7', '9', 'b', 'd', 'f') THEN 'treatment' ELSE 'control' END`;
const NEVER_EMPTY_ARM = armSql(NEVER_EMPTY.digit);

/**
 * The "not saved" experiment (server/game/forgetful.ts; SAVE_LAB in server/game/arm.ts): the
 * first local day that begins with it switched on, set here when SAVE_LAB.enabled is. Null while
 * it has never run: its query is then skipped. It stays set once the experiment is off again.
 */
export const SAVE_LAB_FROM: string | null = "2026-12-15";
/**
 * Its record. One metric: of the activated new records created on a flagged network-day, the
 * share with a combining day after day 0 within 7 days, treatment minus control. Decided on the
 * records created `decidedFrom` to `decidedTo`, read on `read`: keep it on those networks at
 * `keepPoints` points or more with `minRecords` or more records in each arm. Below
 * `keepPoints` (amended before the January records, 2026-12-19): keep it as a small feature on
 * the flagged networks if the share of records holding a lab key is `smallKeyPoints` points or
 * more higher in treatment, with `smallMinRecords` or more records in each arm; otherwise
 * remove it (the flag, the door, the pill, the card, the rule, the table and this block, in
 * one change; but the rule, its notes of network-days and the table only after `lateRead`: the
 * reads of the Night Jar and of Keep leave those network-days out until then). With fewer than
 * `minRecords` records in an arm nothing is decided yet: run on to `hardStop`. A read on
 * `lateRead` takes the first days from `decidedFrom` whose 7 days are over by `hardStop`; nothing
 * waits any longer then, so too few records means remove.
 * With the Night Jar (amended 2026-12-22, before the January records: in December both gaps were
 * in the jar's treatment arm): while the jar is undecided, a gap that passes, of the later day or
 * of the key share, but is under its bar within the jar's control arm decides nothing: the arms
 * stay on and it is decided with the jar on `lateRead`, by the pooled gaps if the jar is kept and
 * by those within its control arm if it is removed. If the jar is off by the day of a read, for
 * whatever reason, only its control arm decides, by the same rule and record counts: that arm
 * never saw the jar, so its records from after the switch count too.
 * The gap is also read within each arm of the jar (`by_jar` in
 * --json and two lines on the page): the returning treatment records of December were mostly
 * jar-treatment records too. The first week reads only the
 * mechanism, on `keyRead`: the share of treatment records that hold a lab key, against
 * `keyBarPct` (about 10% was expected in control).
 *
 * Two notes for whoever reads it:
 * (a) The decision of `read` (Sat 01-30) is read only on the networks that have a
 *     forgetful_nets row dated `flaggedFrom` to `flaggedTo`. Those were flagged on data from
 *     before the experiment and before the winter break. After a 16-day break an ordinary school
 *     that started in the last school week can pass the rule until its children come back, so a
 *     network first flagged in January says less. The block's lines "Decision records" and
 *     `save_lab.decided` in --json are that read, from the same rows as the lines above them:
 *     only first days whose 7 days are over, which on `read` is every one through `decidedTo`.
 * (b) The cohort is every activated record created on a flagged network and UTC day. That
 *     includes a few records created earlier that day than the first flagged creation there:
 *     they were never told that the computer forgets.
 */
const SAVE_LAB_PLAN = {
  keyRead: "2026-12-19",
  keyBarPct: 30,
  decidedFrom: "2027-01-04",
  decidedTo: "2027-01-22",
  flaggedFrom: "2026-12-15",
  flaggedTo: "2026-12-18",
  read: "2027-01-30",
  keepPoints: 8,
  minRecords: 120,
  smallKeyPoints: 10,
  smallMinRecords: 100,
  hardStop: "2027-02-26",
  lateRead: "2027-02-27",
} as const;
const SAVE_LAB_ARM = armSql(SAVE_LAB.digit);

/**
 * The Night Jar experiment (server/game/jar.ts; NIGHT_JAR in server/game/arm.ts): the first
 * local day that begins with it switched on, set here when NIGHT_JAR.enabled is. Null while it
 * has never run: its three queries are then skipped. It stays set once the experiment is off
 * again.
 */
export const NIGHT_JAR_FROM: string | null = "2026-12-16";
/**
 * Its record. One metric: among the new players whose first day is a school day from
 * `decidedFrom` to `decidedTo`, who combined on day 0 and made `cohortFound` or more
 * discoveries by combining that day, the share with a combining day after day 0 within 7 days,
 * treatment minus control. It stops on `stop` and is read on `read`.
 * The rule (amended before the January cohorts, 2026-12-19; it was a raw point estimate of
 * +3.0, which at the expected standard error of about 1.6 points keeps a true +3 only half the
 * time): keep the jar for everyone at a covariate-adjusted difference of `keepPoints` points or
 * more, if the January mechanism passes its two bars: `plantedGoPct`% or more of the treatment
 * players of the cohort planted on day 0, and `openedBarPct`% or more of the jars set from
 * `decidedFrom` whose owner combined on a later day were opened. Otherwise remove it (the
 * flag, server/game/jar.ts, the two actions, the client's jar, the table jars and this block,
 * in one change). A jar with no true effect is kept about 15-17% of the time under this rule;
 * that was weighed and accepted (a false keep of a free feature costs little).
 * The adjustment (adjustedGap) is a linear probability model: least squares of the 0/1
 * outcome on the arm and the covariates fixed before the jar can act, which are the device
 * (from the creation's user agent), whether day 0's first event fell in US school hours
 * (`schoolHoursUtc`, by the server's clock), the source class of the creation's referrer
 * (search, classroom platform, direct, other) and day 0's weekday. Its standard error is
 * robust, clustered by the creation network when there are `minClusters` networks or more,
 * otherwise HC1. The page prints the raw difference and the adjusted one, each with a 95%
 * interval.
 * Harm stop: from `harmStopFrom`, on each Saturday read, stop (switch it off at once, then
 * remove it) if the adjusted difference of the decision cohort so far is `harmStopPoints`
 * points or lower. Futility, read on `futilityRead`: remove it if under `futilityPlantedPct`%
 * of the treatment players of that cohort planted on day 0.
 * First days whose 7 days of follow-up hold fewer than `minFollowUpSchoolDays` school days
 * (FOLLOW_UP_BREAKS: the mid-winter break some districts take in Presidents' week) are read
 * apart and left out of the decision and the harm stop.
 * The first week reads only the mechanism, on `mechanismRead`: the planted share of treatment
 * players with JAR_MIN_LIBRARY or more elements (go at `plantedGoPct`%; rework it over the
 * winter break from `plantedStopPct`% up to that; stop under `plantedStopPct`%), the jars
 * opened of those whose owner combined on a later day (`openedBarPct`%), the players who
 * planted again of those who opened one (`againBarPct`%) and the plantings refused (under
 * `refusedMaxPct`%). The harm screen of that week: the day-0 median of discoveries by
 * combining, within `harmMedianPct`% between the arms.
 *
 * Five notes for whoever reads it:
 * (a) The decision of `read` (Sat 02-27) is read on the first days `decidedFrom` to
 *     `decidedTo` only, and of those only on school days. The page's line reads every first
 *     day since NIGHT_JAR_FROM: that includes the last school days of December, whose 7 days
 *     run into the winter break. The decision's own numbers are `night_jar.decided` in --json,
 *     added up from the same rows, and the block's lines "Decision cohort" and "Rule".
 * (b) The cohort's line is a count: 20 discoveries by combining. Never empty-handed
 *     (NEVER_EMPTY) gives its treatment arm more discoveries per combine, so a player there
 *     reaches the line a little sooner. The two experiments split players on different digits,
 *     so both arms of the jar hold the same mix. Even so, the January read should also be made
 *     within each never-empty arm: `decided.never_empty_control` and
 *     `decided.never_empty_treatment` in --json.
 * (c) The harm screen is inside ordinary noise this week. It compares two medians of a count
 *     with a long tail, and a few days of new players move them by more than its
 *     `harmMedianPct`%. Before the jar existed, the two arms of this digit (33) stood at 48
 *     and 56 over the first days 12-07 to 12-14 (642 and 648 activated new players, treatment
 *     +16.7%), at 45 and 55 over 12-10 to 12-14 alone, and at 57 and 58 the week before. So a
 *     gap past the screen in the first week is no finding by itself: read it against those
 *     weeks, with the players behind it (`day0` in --json), before calling it harm.
 * (d) "jar-open" accepts any later local day, and a local day is the device's date: the server
 *     takes any date that is today somewhere on Earth (resolveDay in
 *     server/game/challenges.ts). So a child can reach "tomorrow" by changing the device's
 *     time zone, open the jar within the same lesson, and leave a player_days row dated
 *     tomorrow. Two things here answer that. A later day, in the cohort's line and in "whose
 *     owner combined on a later day", counts only when the server's clock agrees: the day's
 *     last event (player_days.last_at) came `laterHours` hours or more after day 0's first
 *     event (first_at), or after the jar's set_at. All three are now() on the server, and the
 *     rule is the same in both arms. And the jars line carries a tripwire, "opened within
 *     `tripwireHours` hours": the jars opened sooner than that after they were set. A jar
 *     planted late in the evening and opened after midnight is among them honestly, so a few
 *     mean nothing; many mean that children have found the clock, and the mechanism's reads
 *     of that week are then of a jar that does not wait a night.
 * (e) On a computer that forgets the lab ("not saved") the jar is not shown until the lab is
 *     saved there (jarKept in src/app/lib/nightJar.ts), in either arm of that experiment. So
 *     the players created on a flagged network-day (a row of forgetful_nets with their
 *     network and UTC day of creation, the join of the not saved block) are left out of the
 *     mechanism, of the cohort and of the day-0 medians, in both arms of the jar: most of
 *     them never saw one. The few who saved their lab did, and are left out all the same:
 *     only their browser knows that the lab is saved. The daily stats jar:* (refused, short)
 *     count every jar action, theirs too.
 */
const NIGHT_JAR_PLAN = {
  mechanismRead: "2026-12-19",
  plantedGoPct: 40,
  plantedStopPct: 25,
  openedBarPct: 80,
  againBarPct: 60,
  refusedMaxPct: 3,
  harmMedianPct: 15,
  futilityRead: "2027-01-23",
  futilityPlantedPct: 40,
  harmStopFrom: "2027-01-23",
  harmStopPoints: -2,
  cohortFound: 20,
  decidedFrom: "2027-01-04",
  decidedTo: "2027-02-12",
  stop: "2027-02-26",
  read: "2027-02-27",
  keepPoints: 1.5,
  schoolHoursUtc: [13, 21],
  minClusters: 30,
  minFollowUpSchoolDays: 4,
  laterHours: 8,
  tripwireHours: 6,
} as const;
const NIGHT_JAR_ARM = armSql(NIGHT_JAR.digit);
/**
 * Whether the players row `p` was created on a flagged network-day: forgetful_nets (migration
 * 0014) has a row with the player's network and UTC day of creation. The same match as the join
 * of the not saved block, as a test. A player with no network (a legacy row) matches none.
 */
const flaggedSql = (s: string): string => `EXISTS (SELECT 1 FROM ${s}.forgetful_nets f WHERE f.net = p.created_ip_hash AND f.day = (p.created_at AT TIME ZONE 'UTC')::DATE)`;

/**
 * "Keep" (server/game/keep.ts; KEEP_DOOR in server/game/arm.ts): the first local day that begins
 * with it switched on, the day of the deploy that shipped it. Set to 2026-12-19 on the
 * assumption that it lands then: if the deploy is later, move it to the deploy's local day.
 * Null while it has never run: its query is then skipped.
 */
export const KEEP_DOOR_FROM: string | null = "2026-12-19";
/**
 * Its record (register entry 6; the premise test of 2026-12-18). The first read: how many
 * Chromebook new players reach the card's moment, the 15th discovery by combining on day 0, in
 * each arm, and the keep:* counters.
 * Ctrl + D presses per card are read after `cardsRead` cards: go at `ctrlDGoPct`%, stop under
 * `ctrlDStopPct`%, and stop early once `earlyCards` cards have `earlyPresses` presses or fewer (a
 * true 5% gives that few of 200 about 3 times in 100). Home devices: installs per 100 install offers by 01-03, go at `installGoPct`,
 * stop under `installStopPct`; in between the offer stays on, unchanged, until `read` (added
 * 2026-12-22, after seeing 7.7).
 * 'kept': of the treatment arm's return days from `decidedFrom` (any later day of a Chromebook
 * new player: no other device is shown the card), the share whose first load came by the
 * bookmark (player_days.entry = 'kept'). Go at `keptGoPct`% on `keptGoRead`, stop under
 * `keptStopPct`% on `keptStopRead`.
 * The outcome, read on `read` inside the arms of the Night Jar: of the activated new players on
 * any device with a first day `decidedFrom` to `decidedTo`, those created on a flagged
 * network-day aside, the share with a combining day after day 0 within 7 days, treatment minus
 * control. Only first days whose 7 days are over count. Harm stop, on any Saturday read:
 * `harmPoints` points or lower with `harmMinPlayers` or more players in each arm, on the
 * decision's first days or on every first day since KEEP_DOOR_FROM, the winter break's included.
 * Decided on these dates, but the code changes only after the Night Jar's frozen first days
 * (NIGHT_JAR_PLAN.decidedTo), a harm stop or a complaint aside (2026-12-22): both change day 0.
 */
const KEEP_PLAN = {
  cardFound: 15,
  earlyCards: 200,
  earlyPresses: 4,
  cardsRead: 1000,
  ctrlDGoPct: 15,
  ctrlDStopPct: 5,
  installGoPct: 8,
  installStopPct: 3,
  keptGoPct: 10,
  keptGoRead: "2027-01-16",
  keptStopPct: 3,
  keptStopRead: "2027-01-23",
  decidedFrom: "2027-01-04",
  decidedTo: "2027-02-12",
  harmPoints: -5,
  harmMinPlayers: 300,
  read: "2027-02-27",
} as const;
const KEEP_ARM = armSql(KEEP_DOOR.digit);

/**
 * The arm of a players row `p` in an experiment of several arms on the hex digit at 0-based index
 * `digit` of the public id: arms[value mod arms.length], as variantOf gives it
 * (server/game/arm.ts), generated from it so the two cannot drift. NULL for no hex digit there.
 */
export const variantSql = (digit: number, arms: readonly string[]): string =>
  `CASE substr(p.public_id::STRING, ${digit + 1}, 1) ${[..."0123456789abcdef"]
    .map((h) => `WHEN '${h}' THEN '${variantOf(`${"0".repeat(digit)}${h}`, digit, arms)}'`)
    .join(" ")} END`;

/**
 * The Ask (server/game/feedback.ts; ASK in server/game/arm.ts): the first local day that begins
 * with it switched on, the day of the deploy that shipped it (after migration 0018). Set to
 * 2026-12-20 on the assumption that it lands then: if the deploy is later, move it to the
 * deploy's local day. Null while it has never run.
 */
// 2026-12-22: one wording, a tapped chip is stored at once, and it asks at a natural break; the
// 12-20 and 12-21 cards are read apart.
export const ASK_FROM: string | null = "2026-12-22";
/**
 * The Ask's read: the counters by wording since ASK_FROM, and who is over the bar now. The
 * four-wording test was withdrawn on 2026-12-21 (it could not have finished); one wording runs
 * (ASK.wording) and the answers themselves are read with `npm run feedback`.
 */
const ASK_ARM = variantSql(ASK.digit, ASK_ARMS);

/**
 * The avoid-list draw (AVOID_DRAW in server/game/arm.ts), drawn per model call: ship it to every
 * call only if the corrective retries per first question fall by `shipDropPct`% or more,
 * relative, in treatment (and the names read in the log are no worse). Settled on `settled`: off,
 * because it nearly doubled the share of brand-new elements (server/game/arm.ts); the page says so
 * and never advises switching it on. The subset_collision share of the latest UTC day's
 * corrections is printed beside it. It changes both arms of the Night Jar alike, so it is settled (off, or on for
 * every call) by `settleBy`: a "!" from then on while it still runs as a draw.
 */
const AVOID_PLAN = { shipDropPct: 20, settled: "2026-12-21", settleBy: "2027-01-03" } as const;

/**
 * The proof-of-work draw (POW_DRAW in server/pow.ts), drawn per challenge: 12 against 16 bits,
 * read on the share of challenges redeemed, by bits. Run `schoolDays` school days from `from`,
 * read on `read`. The point estimate decides (amended 2026-12-22, before the first counted day;
 * the old rule, kill under an upper limit of +1.5, kept the slower check 45% of the time at no
 * difference at all): the low bits for everyone if the gap (low bits minus high bits) is
 * `lowFromPoints` points or more, as the page prints it, and the low arm does not bring in more
 * duplicate records (by hand, the query in register entry 7); otherwise the high bits for
 * everyone. That query has the bar and gives the verdict: without a bar the low arm is the
 * higher one half the time by chance. The code changes after the Night Jar's
 * frozen first days (NIGHT_JAR_PLAN.decidedTo), because the wait is part of day 0; more
 * duplicates or a complaint end the draw at once.
 */
const POW_PLAN = { from: "2027-01-04", schoolDays: 15, read: "2027-01-26", lowFromPoints: 0 } as const;
/**
 * The Night Jar's covariates for a players row `p` (NIGHT_JAR_PLAN, the rule): fixed when the
 * player was created, before the jar can act. The device class from the user agent of the
 * creation (an iPad reports itself as a Mac; the touch hint tells them apart), and the source
 * class of the creation's referrer host: a search engine, a classroom platform (the learning
 * platforms, class pages and boards that sent players in 2026; CLASSROOM_REFERRERS), none
 * ("direct"), or anything else.
 */
const DEVICE_CLASS_SQL =
  "CASE WHEN p.acq_ua_class = 'chromeos' THEN 'chromebook' WHEN p.acq_ua_class = 'mac' AND p.acq_touch THEN 'ipad' " +
  "WHEN p.acq_ua_class IN ('ios', 'android') THEN 'phone' WHEN p.acq_ua_class IN ('windows', 'mac', 'linux') THEN 'computer' ELSE 'other' END";
export const CLASSROOM_REFERRERS = ["classroom.google.com", "sites.google.com", "learn.lcps.org", "padlet.com", "www.canva.com", "myapps.classlink.com", "teams.public.onecdn.static.microsoft"] as const;
const SOURCE_CLASS_SQL =
  "CASE WHEN p.acq_referrer IS NULL THEN 'direct' " +
  `WHEN p.acq_referrer IN (${CLASSROOM_REFERRERS.map((h) => `'${h}'`).join(", ")}) OR p.acq_referrer ~ '(^|[.])(classlink|clever|schoology|instructure|seesaw|wakelet|nearpod|edpuzzle)[.]' OR p.acq_referrer ~ '[.]k12[.]' THEN 'classroom' ` +
  "WHEN p.acq_referrer ~ '^(www[.])?google[.][a-z.]+$' OR p.acq_referrer = 'com.google.android.googlequicksearchbox' " +
  "OR p.acq_referrer ~ '(^|[.])(bing|duckduckgo|yandex|ecosia|baidu|startpage|qwant|naver|kagi)[.]' OR p.acq_referrer IN ('search.brave.com', 'search.yahoo.com') THEN 'search' " +
  "ELSE 'other' END";

/**
 * Normal ranges; a value outside its range gets a "!". Rates are percentages. From the weeks of
 * 2026-11-09 to 11-23 (the 2026-12-02 review); a week's rate moves about 5-9 points either way by
 * chance, because players arrive a classroom at a time.
 */
const NORMAL = {
  /** Rows 1 and 5: at least this share of the reference weeks' median. */
  playersFloor: 0.75,
  /** Row 2: within this share of the reference weeks' median, either way. */
  newPlayersBand: 0.2,
  /** Row 3: weekly values were 82-89% (Google) and 66-67% (direct). */
  activationGoogle: { min: 78, max: 93 },
  activationDirect: { min: 57, max: 76 },
  /** Row 4: 28.2% and 27.7%. */
  anyReturn: { min: 21, max: 35 },
  /** Row 6: a fall of this many schools from the reference weeks' median. */
  schoolsDrop: 3,
  /** Row 7: failed model calls ran 0.2-1.0% of calls on ordinary days, 4.0% on 12-01. */
  failedCalls: { max: 1 },
  /**
   * Combining users who saw a real error: 17-35% on the school days before 12-01, 55% on 12-01.
   * The limit is the top of the ordinary band.
   */
  gaErrorUsers: { max: 35 },
  /** Classrooms behind one address: 17-52 users a school day before the rule went to 300 a minute. */
  platformLimitedUsers: { max: 9 },
  /**
   * Row 8: 89-91% on the school days 11-23 to 11-30, then 79% and 81% on 12-01 and 12-02, all
   * with one 10% fresh lead for every player. Leading by a player's images of the day
   * (server/ratelimit.ts imageBudget) gave 100% on the last three of those days in simulation.
   */
  playersGivenArt: { min: 90 },
};
/** A rate over fewer players than this is shown but never marked. */
const MIN_RATE_N = 100;

// ------------------------------------------------------------------ days and weeks

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const addDays = (day: string, n: number): string => dayOf(Date.parse(`${day}T00:00:00Z`) + n * DAY);
const weekday = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay();
/** Monday of the week containing `day`. */
export const weekOf = (day: string): string => addDays(day, -((weekday(day) + 6) % 7));

/**
 * US school closures in 2026-27. They only label days: a closed weekday is left out of the
 * per-school-day figures, and a week missing a school day is never a reference week. Extend the
 * list each summer; the page notes any weekday that looks closed and is not listed.
 */
const CLOSURES: readonly (readonly [from: string, to: string])[] = [
  ["2026-11-25", "2026-11-27"], // Thanksgiving; most districts close on the Wednesday too
  ["2026-12-21", "2027-01-01"], // winter break
  ["2027-01-18", "2027-01-18"], // Martin Luther King Jr. Day
  ["2027-02-15", "2027-02-15"], // Presidents' Day
];
export const isSchoolDay = (day: string): boolean => weekday(day) >= 1 && weekday(day) <= 5 && !CLOSURES.some(([from, to]) => day >= from && day <= to);
/** The school days of the week that starts on Monday `week`. */
export const schoolDays = (week: string): string[] => [0, 1, 2, 3, 4].map((i) => addDays(week, i)).filter(isSchoolDay);

/**
 * Weeks that are never reference weeks, though they are full school weeks. The first week back
 * after the winter break runs low (earlier winters: 65-85% of the week before the break, from a
 * stack of returning players that restarts small), so it would lower every normal range under
 * it. The re-baseline of Sat 2027-01-30 takes 01-11, 01-25 and the MLK week instead.
 */
const NOT_REFERENCE_WEEKS: readonly string[] = ["2027-01-04"];

/**
 * Breaks that only some districts take, so they are not CLOSURES: the days still count as
 * school days everywhere else on the page. The Night Jar's rule reads a first day apart when its
 * 7 days of follow-up hold fewer than NIGHT_JAR_PLAN.minFollowUpSchoolDays school days outside
 * these and CLOSURES (followUpSchoolDays): a mid-winter break in Presidents' week would lower
 * the later days of both arms.
 */
const FOLLOW_UP_BREAKS: readonly (readonly [from: string, to: string])[] = [["2027-02-15", "2027-02-19"]];
/** The school days among the 7 days after `day0`, FOLLOW_UP_BREAKS aside. */
export function followUpSchoolDays(day0: string): number {
  let n = 0;
  for (let i = 1; i <= 7; i++) {
    const d = addDays(day0, i);
    if (isSchoolDay(d) && !FOLLOW_UP_BREAKS.some(([from, to]) => d >= from && d <= to)) n++;
  }
  return n;
}

/** The last local day that is over in every time zone: a day ends by 12:00 UTC the next day. */
export const lastLocalDay = (nowMs: number): string => dayOf(nowMs - 36 * HOUR);

/** The last `n` days up to `through` that pass `keep`, oldest first; none before LOCAL_DAYS_FROM. */
function lastDays(through: string, n: number, keep: (day: string) => boolean): string[] {
  const out: string[] = [];
  for (let d = through; out.length < n && d >= LOCAL_DAYS_FROM; d = addDays(d, -1)) if (keep(d)) out.unshift(d);
  return out;
}
/** The last `n` school days up to `through`, oldest first. */
export const lastSchoolDays = (through: string, n: number): string[] => lastDays(through, n, isSchoolDay);

/**
 * Netlify's usage period that holds `day`: from the 26th to the 25th of the next month (the
 * account API's current_usage_period_start was 2026-11-26T00:00-08:00).
 */
export function billingPeriod(day: string): { from: string; to: string } {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const from = dayOf(Date.UTC(y, m - (d >= 26 ? 1 : 2), 26));
  const next = dayOf(Date.UTC(y, m - (d >= 26 ? 0 : 1), 26));
  return { from, to: addDays(next, -1) };
}

/** The school days of the "last school days" block: the latest finished UTC days. */
export const reportDays = (nowMs: number): string[] => lastSchoolDays(addDays(dayOf(nowMs), -1), LAST_DAYS);

/**
 * The weeks the page shows, given the last complete local day. Weeks run Monday to Sunday.
 *   current    the latest complete week with a school day
 *   reference  the `shown` full school weeks (five school days) before it, oldest first,
 *              NOT_REFERENCE_WEEKS aside
 *   so_far     the week in progress, once one of its school days is complete
 */
export function planWeeks(through: string, shown: number) {
  const done: string[] = [];
  let soFar: string | null = null;
  for (let w = LOCAL_DAYS_FROM; w <= through; w = addDays(w, 7)) {
    const days = schoolDays(w);
    if (days.length === 0) continue;
    if (addDays(w, 6) <= through) done.push(w);
    else if (days[0]! <= through) soFar = w;
  }
  const current = done.pop() ?? null;
  return { reference: done.filter((w) => schoolDays(w).length === 5 && !NOT_REFERENCE_WEEKS.includes(w)).slice(-shown), current, so_far: soFar };
}

// ------------------------------------------------------------------ arithmetic

const pct = (y: number, n: number): number | null => (n > 0 ? Math.round((1000 * y) / n) / 10 : null);
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const defined = <T>(x: T | undefined): x is T => x !== undefined;
const byKey = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number => (a < b ? -1 : 1);

export function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

interface NormalRange {
  min?: number;
  max?: number;
}
export const outside = (v: number, r: NormalRange): boolean => (r.min !== undefined && v < r.min) || (r.max !== undefined && v > r.max);

/** Real new players who share a first day, referrer class and device. */
export interface CohortCell {
  day0: string;
  /** google | direct | other, from the referrer host stored when the player was created. */
  ref: string;
  device: string;
  n: number;
  /** Combined on day 0. */
  activated: number;
  /** Active on any of days 1-7. */
  ret7: number;
}

/** New players, day-0 activation and returns of `cells`. A return counts once its days are over on `through`. */
export function cohortStats(cells: readonly CohortCell[], through: string) {
  const total = (xs: readonly CohortCell[], f: (c: CohortCell) => number) => sum(xs.map(f));
  const r7 = cells.filter((c) => addDays(c.day0, 7) <= through);
  const n = total(cells, (c) => c.n);
  const activated = total(cells, (c) => c.activated);
  return {
    new_players: n,
    activated,
    activated_pct: pct(activated, n),
    any7_n: total(r7, (c) => c.n),
    any7_y: total(r7, (c) => c.ret7),
    any7_pct: pct(total(r7, (c) => c.ret7), total(r7, (c) => c.n)),
    /** Days 1-7 are over for every player. */
    any7_complete: n > 0 && total(r7, (c) => c.n) === n,
  };
}

/** `cohortStats` per group, in key order. */
function cohortTable<K extends Record<string, string>>(cells: readonly CohortCell[], through: string, keysOf: (c: CohortCell) => K) {
  const groups = new Map<string, { keys: K; cells: CohortCell[] }>();
  for (const c of cells) {
    const keys = keysOf(c);
    const id = Object.values(keys).join("|");
    (groups.get(id) ?? groups.set(id, { keys, cells: [] }).get(id)!).cells.push(c);
  }
  return [...groups].sort(byKey).map(([, g]) => ({ ...g.keys, ...cohortStats(g.cells, through) }));
}

/** School days with under 60% of the active players of the school days around them (two each side). */
export function quietDays(days: readonly { day: string; active: number }[]): { day: string; active: number; around: number }[] {
  const out: { day: string; active: number; around: number }[] = [];
  days.forEach((d, i) => {
    const near = [days[i - 2], days[i - 1], days[i + 1], days[i + 2]].filter(defined).map((x) => x.active);
    const around = median(near);
    if (near.length >= 2 && around !== null && d.active < 0.6 * around) out.push({ ...d, around });
  });
  return out;
}

/** `stat:<name>:<UTC day index>` or `rl:budget.<name>:all:<UTC day index>`; null for any other key. */
export function parseDayCounter(key: string): { kind: "stat" | "budget"; name: string; day: string } | null {
  const m = /^(?:stat:(.+)|rl:budget\.([^:]+):all):(\d+)$/.exec(key);
  if (!m) return null;
  const day = dayOf(Number(m[3]) * DAY);
  // The index of a window longer than a day is far smaller: it would read as a day decades ago.
  if (day < "2026-01-01") return null;
  return m[1] !== undefined ? { kind: "stat", name: m[1], day } : { kind: "budget", name: m[2]!, day };
}

/**
 * One UTC day of model calls. `calls` are the charges to budget.llm: one per new combination,
 * made before the model call and kept when it fails. `llm` holds the day's stat:llm:* counters
 * without the prefix; `counted` says they cover the whole day (they began part-way through their
 * first day, and a later day with none was not counted). Otherwise the failures are derived:
 * calls minus new recipes minus fizzles. A counter the day does not have reads as 0: corrected
 * began with the deploy of 2026-12-15 UTC. From FALLBACK_FROM `hedged` is a call to the fallback
 * model for a first call unanswered after 5 s, and `hedge_won` that its answer was the one used.
 */
export function llmDay(day: string, calls: number, newRecipes: number, fizzles: number, llm: ReadonlyMap<string, number>, counted: boolean) {
  const failed = counted ? sum([...llm].filter(([name]) => name.startsWith("fail:")).map(([, n]) => n)) : Math.max(0, calls - newRecipes - fizzles);
  return {
    day,
    calls,
    new_recipes: newRecipes,
    fizzles,
    failed,
    failed_pct: pct(failed, calls),
    source: counted ? "counters" : "derived",
    hedged: llm.get("hedged") ?? 0,
    hedge_won: llm.get("hedge_won") ?? 0,
    late: llm.get("late") ?? 0,
    corrected: llm.get("corrected") ?? 0,
  };
}

interface GaDay {
  day: string;
  combining_users: number;
  /** Users with a combine_failed whose code is not "fizzled". */
  error_users: number;
  error_events: number;
  /** Users a limit refused, by rule; "platform" is Netlify's per-address rule. */
  limits: { limit: string; users: number; events: number }[];
}

/** One GA day from its three reports: combining users, users with a real error, users by limit. */
export function gaDay(day: string, reports: readonly GaReport[]): GaDay {
  const [combine, errors, limits] = reports.map((r) => gaRows(r).rows);
  return {
    day,
    combining_users: Number(combine?.[0]?.totalUsers ?? 0),
    error_users: Number(errors?.[0]?.totalUsers ?? 0),
    error_events: Number(errors?.[0]?.eventCount ?? 0),
    limits: (limits ?? [])
      .map((r) => ({ limit: String(r["customEvent:limit"] ?? ""), users: Number(r.totalUsers), events: Number(r.eventCount) }))
      .filter((r) => r.limit !== "" && r.limit !== "(not set)"),
  };
}

/**
 * One arm's players with an answered combine, and their discoveries per answered combine: each
 * player's own ratio, then the mean and standard deviation across players.
 */
export interface ArmYield {
  arm: string;
  players: number;
  mean: number | null;
  /** Null for a single player. */
  sd: number | null;
}

/**
 * One arm's activated new players: their discoveries and active minutes on day 0. Medians only:
 * both are heavy-tailed, and with no treatment at all the arms' means were about a fifth apart
 * (16-29 Nov) while the medians agreed.
 */
export interface ArmDay0 {
  arm: string;
  players: number;
  found_median: number | null;
  minutes_median: number | null;
}

/**
 * Treatment minus control for the mean of a per-player value, with its 95% interval (normal
 * approximation, each arm with its own variance). Null unless both arms have two or more players.
 */
export function armDifference(control: ArmYield | null, treatment: ArmYield | null): { diff: number; low: number; high: number } | null {
  if (!control || !treatment || control.players < 2 || treatment.players < 2) return null;
  if (control.mean === null || treatment.mean === null || control.sd === null || treatment.sd === null) return null;
  const diff = treatment.mean - control.mean;
  const half = 1.96 * Math.sqrt(control.sd ** 2 / control.players + treatment.sd ** 2 / treatment.players);
  return { diff, low: diff - half, high: diff + half };
}

/**
 * One arm of "not saved": its activated new records created on a flagged network-day, and how
 * many of them hold a lab key, how many a key opened again on another browser, and how many
 * combined on a day after day 0, within 7 days of it.
 */
export interface SaveLabArm {
  arm: string;
  /** The arm of the Night Jar these records are in; absent in older fixtures (one row per arm). */
  jar?: string;
  /** Their first day, and whether their network was flagged in the December days of SAVE_LAB_PLAN; absent in older fixtures. */
  day0?: string;
  december?: boolean;
  records: number;
  keyed: number;
  opened: number;
  later: number;
}

/**
 * `y` of an arm's `n` records as armDifference reads an arm: a record counts 100 or 0, so the
 * mean is the share in percent and the spread is what stddev gives for such values.
 */
export function shareOfArm(arm: string, y: number, n: number): ArmYield {
  if (n === 0) return { arm, players: 0, mean: null, sd: null };
  const p = y / n;
  return { arm, players: n, mean: 100 * p, sd: n < 2 ? null : 100 * Math.sqrt((p * (1 - p) * n) / (n - 1)) };
}

/**
 * The Night Jar's mechanism, counted now over real treatment players, those created on a
 * flagged network-day aside (note (e) on NIGHT_JAR_PLAN). `eligible`: those who played on a
 * local day since the experiment's first and hold JAR_MIN_LIBRARY or more active elements
 * (starters included). That stands for "held that many on a day they played": the library is
 * counted as it is now, so a player who has reset it since is left out. `planted`: those of
 * them with a jar. The jars are every row of the table that such a player owns (it holds
 * nothing from before the experiment): `set` of them and `opened` of those, `openedEarly` of
 * which less than NIGHT_JAR_PLAN.tripwireHours hours after they were set (the tripwire of
 * note (d)); `later`: the jars whose owner combined on a later local day than the planting, a
 * day whose last event came NIGHT_JAR_PLAN.laterHours hours or more after the planting by the
 * server's clock, and `laterOpened` of those opened; `openers`: the players with an opened
 * jar, and `again` of them with a jar planted after it. `decidedLater` and
 * `decidedLaterOpened`: `later` and `laterOpened` of the jars set from
 * NIGHT_JAR_PLAN.decidedFrom, the January bar of the rule (absent in older fixtures). `off`: the
 * meta table holds the row 'jar:off', the switch that needs no deploy (server/game/arm.ts).
 */
export interface JarMechanism {
  eligible: number;
  planted: number;
  set: number;
  opened: number;
  openedEarly: number;
  later: number;
  laterOpened: number;
  decidedLater?: number;
  decidedLaterOpened?: number;
  openers: number;
  again: number;
  off: boolean;
}

/**
 * One cell of the Night Jar's cohort (the players of JarCohortCell, the same rule) by its
 * covariates, for the adjusted difference (adjustedGap): first day, arm of the jar, device
 * class, whether day 0's first event fell in US school hours, source class, and `net`, a number
 * for the creation network that holds only within one run of the page (the clusters of the
 * standard error; a player with no network is one of their own). `later` as in JarCohortCell.
 */
export interface JarCovariateCell {
  day0: string;
  arm: string;
  device: string;
  schoolHours: boolean;
  source: string;
  net: number;
  players: number;
  later: number;
}

/** A difference in points with its 95% interval and how its standard error was taken. */
export interface AdjustedGap {
  diff: number;
  low: number;
  high: number;
  se: number;
  /** "network": clustered by creation network (CR1); "hc1": robust, unclustered. */
  errors: "network" | "hc1";
  players: number;
  clusters: number;
  /** Columns of the model that stayed (intercept and arm included); a level no player has, or one the others already fix, drops out. */
  columns: number;
}

/**
 * One cell of the Night Jar's cohort: the real new players with first day `day0` who combined
 * on it and made NIGHT_JAR_PLAN.cohortFound or more discoveries by combining that day, in one
 * arm of the jar (`arm`) and one arm of never empty-handed (`neverEmpty`), those created on a
 * flagged network-day aside. `later`: those who combined on a day after day 0, within 7 days of
 * it, a day whose last event came NIGHT_JAR_PLAN.laterHours hours or more after day 0's first
 * event by the server's clock. `planted`: those who planted on day 0 (the control arm has no
 * jar, so 0 there).
 */
export interface JarCohortCell {
  day0: string;
  arm: string;
  neverEmpty: string;
  players: number;
  later: number;
  planted: number;
}

/**
 * One cell of Keep's outcome: the activated new players with first day `day0`, in one arm of
 * Keep (`arm`) and one arm of the Night Jar (`jar`), those created on a flagged network-day
 * aside, and `later`, those who combined on a day after day 0, within 7 days of it.
 */
export interface KeepCohortCell {
  day0: string;
  arm: string;
  jar: string;
  players: number;
  later: number;
}

/**
 * Keep's outcome over some cells: by arm the players, those with a later combining day and the
 * share, and treatment minus control in points with its 95% interval (null as in jarArms).
 */
export function keepArms(cells: readonly KeepCohortCell[]) {
  const arm = (name: string) => {
    const mine = cells.filter((c) => c.arm === name);
    const [players, later] = [sum(mine.map((c) => c.players)), sum(mine.map((c) => c.later))];
    return { players, later, later_pct: pct(later, players) };
  };
  const [control, treatment] = [arm("control"), arm("treatment")];
  const gap = armDifference(shareOfArm("control", control.later, control.players), shareOfArm("treatment", treatment.later, treatment.players));
  return { control, treatment, later_difference: gap && gap.high > gap.low ? gap : null };
}

/**
 * One arm of the jar: its activated new players, those created on a flagged network-day aside,
 * and the median of their discoveries by combining on day 0.
 */
export interface JarDay0 {
  arm: string;
  players: number;
  found_median: number | null;
}

/**
 * `cells` added up by arm of the jar: the players, those with a later combining day and those
 * who planted on day 0, with both shares, and treatment minus control of the later share in
 * points with its 95% interval. The interval is null until both arms have two players and one
 * of them a share between 0 and 100%: before that the normal approximation gives it no width.
 */
export function jarArms(cells: readonly JarCohortCell[]) {
  const arm = (name: string) => {
    const mine = cells.filter((c) => c.arm === name);
    const [players, later, planted] = [sum(mine.map((c) => c.players)), sum(mine.map((c) => c.later)), sum(mine.map((c) => c.planted))];
    return { players, later, later_pct: pct(later, players), planted_day0: planted, planted_day0_pct: pct(planted, players) };
  };
  const [control, treatment] = [arm("control"), arm("treatment")];
  const gap = armDifference(shareOfArm("control", control.later, control.players), shareOfArm("treatment", treatment.later, treatment.players));
  return { control, treatment, later_difference: gap && gap.high > gap.low ? gap : null };
}

/**
 * Least squares of a 0/1 outcome that counts 100, so the coefficients are in points, over cells
 * of players who share every column: `x` the columns (the first the intercept, the second the
 * arm), `n` players of whom `ones` had the outcome, in `cluster`. Returns the arm's coefficient
 * with its robust standard error: clustered by `cluster` (CR1) with `minClusters` clusters or
 * more, else HC1. A column that the ones before it already fix (a level no player has, a dummy
 * that another one equals) drops out, as statistics packages drop it. Null when the arm's
 * column drops out or there are no degrees of freedom left.
 */
export function olsArm(cells: readonly { x: readonly number[]; n: number; ones: number; cluster: number }[], minClusters: number) {
  const live = cells.filter((c) => c.n > 0);
  if (live.length === 0) return null;
  const k = live[0]!.x.length;
  const xtx = Array.from({ length: k }, () => Array<number>(k).fill(0));
  const xty = Array<number>(k).fill(0);
  for (const c of live) {
    for (let i = 0; i < k; i++) {
      xty[i]! += 100 * c.ones * c.x[i]!;
      for (let j = 0; j < k; j++) xtx[i]![j]! += c.n * c.x[i]! * c.x[j]!;
    }
  }
  // Cholesky, one column at a time: a column whose remainder is (nearly) nothing drops out.
  const kept: number[] = [];
  const chol: number[][] = [];
  for (let j = 0; j < k; j++) {
    // Forward substitution: chol · l = the column's products with the kept columns.
    const l: number[] = [];
    for (let r = 0; r < kept.length; r++) {
      let v = xtx[kept[r]!]![j]!;
      for (let q = 0; q < r; q++) v -= chol[r]![q]! * l[q]!;
      l.push(v / chol[r]![r]!);
    }
    const d = xtx[j]![j]! - l.reduce((a, v) => a + v * v, 0);
    if (xtx[j]![j]! <= 0 || d <= 1e-9 * xtx[j]![j]!) continue;
    kept.push(j);
    chol.push([...l, Math.sqrt(d)]);
  }
  if (kept[0] !== 0 || kept[1] !== 1) return null;
  const m = kept.length;
  // The inverse of the kept products: chol⁻ᵀ · chol⁻¹.
  const lowInv = Array.from({ length: m }, () => Array<number>(m).fill(0));
  for (let c = 0; c < m; c++) {
    for (let r = c; r < m; r++) {
      let v = r === c ? 1 : 0;
      for (let q = c; q < r; q++) v -= chol[r]![q]! * lowInv[q]![c]!;
      lowInv[r]![c] = v / chol[r]![r]!;
    }
  }
  const inv = Array.from({ length: m }, (_, i) => Array.from({ length: m }, (_, j) => {
    let v = 0;
    for (let q = Math.max(i, j); q < m; q++) v += lowInv[q]![i]! * lowInv[q]![j]!;
    return v;
  }));
  const beta = inv.map((row) => row.reduce((a, v, j) => a + v * xty[kept[j]!]!, 0));
  const xs = (c: (typeof live)[number]) => kept.map((j) => c.x[j]!);
  const fit = (c: (typeof live)[number]) => xs(c).reduce((a, v, j) => a + v * beta[j]!, 0);
  const players = sum(live.map((c) => c.n));
  const clusters = new Set(live.map((c) => c.cluster)).size;
  const clustered = clusters >= minClusters;
  if (players - m <= 0 || (clustered && clusters < 2)) return null;
  // The middle of the sandwich: by cluster, the sum of x times the residuals, squared; by
  // cell, x x' times the sum of squared residuals (`ones` of 100 - fit and the rest of -fit).
  const meat = Array.from({ length: m }, () => Array<number>(m).fill(0));
  if (clustered) {
    const scores = new Map<number, number[]>();
    for (const c of live) {
      const s = scores.get(c.cluster) ?? scores.set(c.cluster, Array<number>(m).fill(0)).get(c.cluster)!;
      const e = 100 * c.ones - c.n * fit(c);
      xs(c).forEach((v, i) => (s[i]! += v * e));
    }
    for (const s of scores.values()) for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) meat[i]![j]! += s[i]! * s[j]!;
  } else {
    for (const c of live) {
      const f = fit(c);
      const e2 = c.ones * (100 - f) ** 2 + (c.n - c.ones) * f ** 2;
      const x = xs(c);
      for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) meat[i]![j]! += x[i]! * x[j]! * e2;
    }
  }
  const scale = clustered ? (clusters / (clusters - 1)) * ((players - 1) / (players - m)) : players / (players - m);
  // The arm's variance: row 1 of inv · meat · inv.
  let variance = 0;
  for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) variance += inv[1]![i]! * meat[i]![j]! * inv[j]![1]!;
  const se = Math.sqrt(Math.max(0, scale * variance));
  return { diff: beta[1]!, se, errors: clustered ? ("network" as const) : ("hc1" as const), players, clusters, columns: m };
}

/**
 * The Night Jar's adjusted difference (NIGHT_JAR_PLAN, the rule): treatment minus control of the
 * later share, in points, from a linear probability model with the covariates of
 * JarCovariateCell, each class as dummies against its most common level (day 0's weekday is
 * one of them), and school hours as one column. 95% interval from the robust standard error
 * (olsArm). Null until both arms have two players.
 */
export function adjustedGap(cells: readonly JarCovariateCell[]): AdjustedGap | null {
  const live = cells.filter((c) => c.players > 0);
  const inArm = (arm: string) => sum(live.filter((c) => c.arm === arm).map((c) => c.players));
  if (inArm("control") < 2 || inArm("treatment") < 2) return null;
  const classes: ((c: JarCovariateCell) => string)[] = [(c) => c.device, (c) => c.source, (c) => String(weekday(c.day0))];
  // Each class's levels but its most common (the ties by name), so the intercept stands for that one.
  const dummies = classes.map((of) => {
    const players = new Map<string, number>();
    for (const c of live) players.set(of(c), (players.get(of(c)) ?? 0) + c.players);
    return [...players].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).slice(1).map(([level]) => level);
  });
  const rows = live.map((c) => ({
    x: [1, c.arm === "treatment" ? 1 : 0, c.schoolHours ? 1 : 0, ...classes.flatMap((of, i) => dummies[i]!.map((level) => (of(c) === level ? 1 : 0)))],
    n: c.players,
    ones: c.later,
    cluster: c.net,
  }));
  const fit = olsArm(rows, NIGHT_JAR_PLAN.minClusters);
  if (!fit || !(fit.se > 0)) return null;
  return { diff: fit.diff, low: fit.diff - 1.96 * fit.se, high: fit.diff + 1.96 * fit.se, se: fit.se, errors: fit.errors, players: fit.players, clusters: fit.clusters, columns: fit.columns };
}

/** School days after `through`, up to and including `stop`. */
export function schoolDaysLeft(through: string, stop: string): number {
  let n = 0;
  for (let d = addDays(through, 1); d <= stop; d = addDays(d, 1)) if (isSchoolDay(d)) n++;
  return n;
}

// ------------------------------------------------------------------ the page's data

/** What the queries return (aggregates only). */
export interface Raw {
  cohort: CohortCell[];
  /**
   * Per local day: active players (any row: a load is enough), those first seen 7 or more days
   * earlier (legacy players always are), mixing players (a combine that day; absent in older
   * fixtures), and the bootstraps and server-answered combines of every player row, crawlers
   * included.
   */
  activity: { day: string; active: number; returning: number; mixing?: number; loads: number; combines: number }[];
  /**
   * Mixing players over windows that end on the last complete local day `through`: those with a
   * combine on one of its last 7 days (WAU) and of its last 28 (MAU-28), and `one_day` of those
   * 28-day players with a combine on exactly one of the 28. Absent in older fixtures.
   */
  mixing?: { through: string; wau: number; mau28: number; one_day: number } | null;
  /** Networks with 10 or more players who combined on a weekday of the week, and those players. */
  schools: { week: string; schools: number; players: number }[];
  counters: { key: string; count: number }[];
  /** New llm recipes per UTC day. */
  recipes: { day: string; n: number }[];
  /** World-firsts per UTC day, and those painted within an hour. */
  worldFirsts: { day: string; n: number; painted: number }[];
  /**
   * Per UTC day: players who met an unpainted tile (a discovery by combining of an element with
   * no ready art then, blocked art aside), and those with one such tile painted within an hour.
   */
  artPlayers: { day: string; players: number; given: number }[];
  /** Element reports of the last 7 days. */
  reports: { name: string; status: string; reason: string | null }[];
  /** Moves to a fresh browser per UTC day, over the last 8 days (players.switched_away_at). */
  switches: { day: string; n: number }[];
  /**
   * Labs opened by lab key, by the UTC day of their latest opening, over the last 8 days
   * (players.lab_key_used_at keeps only the last use, so a lab is in one day).
   */
  keyLabs: { day: string; n: number }[];
  /**
   * Never empty-handed by arm, over the complete local days since `from`, up to `to` once it is
   * set (NEVER_EMPTY_TO); null while NEVER_EMPTY_FROM is. `reversal`: the same yields over the
   * reversal read's complete local days (NEVER_EMPTY_REVERSAL), null before its first day is
   * complete. `to` and `reversal` are absent in older fixtures.
   */
  neverEmpty: { from: string; to?: string | null; yield: ArmYield[]; day0: ArmDay0[]; reversal?: { from: string; to: string; yield: ArmYield[] } | null } | null;
  /**
   * "Not saved" by arm: the records whose day 0 is a complete local day since `from`, and the
   * networks with a flagged day since `from`. With `error` instead when its query failed (the
   * table forgetful_nets is missing until migration 0014). Null while SAVE_LAB_FROM is; absent
   * in older fixtures.
   */
  saveLab?: { from: string; networks: number; arms: SaveLabArm[] } | { from: string; error: string } | null;
  /**
   * The Night Jar: its mechanism as it is now, and the cohort cells and the day-0 medians by
   * arm over the complete local days since `from`. With `error` instead when one of its
   * queries failed (the table jars is missing until migration 0015). Null while NIGHT_JAR_FROM
   * is; absent in older fixtures. `covariates`: the cohort again by its covariates, for the
   * adjusted difference (absent in older fixtures).
   */
  nightJar?: { from: string; mechanism: JarMechanism; cohort: JarCohortCell[]; day0: JarDay0[]; covariates?: JarCovariateCell[] } | { from: string; error: string } | null;
  /** Data checks (dataChecksSql), or why they could not be read; absent in older fixtures. */
  dataChecks?: DataChecks | DataChecksUnread | null;
  /**
   * "Keep" (collectKeep): the activated Chromebook new players whose day 0 is a complete local
   * day since `from`, by arm, and `reached`, those of them with KEEP_PLAN.cardFound discoveries by
   * combining on day 0. `cohort`: the activated new players on any device, for the outcome.
   * `returns`: the complete local days after day 0 on which the players of `arms` came back
   * (`days`), and those that began from the card's bookmark (`kept`), before and from
   * KEEP_PLAN.decidedFrom (`school`); both are absent in older fixtures, and when their own query
   * failed (`cohortError`, `returnsError`). With `error` instead when the first one failed. Null while KEEP_DOOR_FROM is; absent in older fixtures.
   */
  keep?:
    | { from: string; arms: { arm: string; players: number; reached: number }[]; cohort?: KeepCohortCell[]; returns?: { arm: string; school: boolean; days: number; kept: number }[]; cohortError?: string; returnsError?: string }
    | { from: string; error: string }
    | null;
  /**
   * The Ask (collectAsk): the real players over its bar now, by arm, and how many of them have a
   * row of feedback already (were asked). With `error` instead when its query failed (the table
   * feedback is missing until migration 0018). Null while ASK_FROM is; absent in older fixtures.
   */
  ask?: { from: string; arms: { arm: string; eligible: number; asked: number }[] } | { from: string; error: string } | null;
  ga: GaDay[] | null;
  /** Why `ga` is null. */
  gaNote: string | null;
}

type Checkin = ReturnType<typeof build>;
type Week = Checkin["weeks"][number];
type SchoolDay = Checkin["days"][number];

const ART_RULE = /^(image\.|budget\.image)/;

/**
 * Everything the page and --json hold, as of `nowMs`. `imageCap` and `openaiDailyUsd` are the
 * server's IMAGE_DAILY_CAP and OPENAI_DAILY_USD.
 */
export function build(raw: Raw, nowMs: number, opts: { weeks: number; imageCap: number; openaiDailyUsd: number }) {
  const today = dayOf(nowMs);
  const through = lastLocalDay(nowMs);
  const utcThrough = addDays(today, -1);
  const plan = planWeeks(through, opts.weeks);

  const budgets = new Map<string, Record<string, number>>();
  const stats = new Map<string, Map<string, number>>();
  for (const c of raw.counters) {
    const p = parseDayCounter(c.key);
    if (!p) continue;
    if (p.kind === "budget") (budgets.get(p.day) ?? budgets.set(p.day, {}).get(p.day)!)[p.name] = c.count;
    else (stats.get(p.day) ?? stats.set(p.day, new Map()).get(p.day)!).set(p.name, c.count);
  }
  /** The day's counters of one family, keyed by the rest of the name. */
  const family = (day: string, prefix: string) =>
    new Map([...(stats.get(day) ?? [])].filter(([name]) => name.startsWith(prefix)).map(([name, n]) => [name.slice(prefix.length), n]));

  const firstLlmStat = [...stats].filter(([, m]) => [...m.keys()].some((name) => name.startsWith("llm:"))).map(([day]) => day).sort()[0];
  const recipes = new Map(raw.recipes.map((r) => [r.day, r.n]));
  const llm = [...budgets]
    .filter(([, b]) => b.llm !== undefined)
    .sort(byKey)
    .map(([day, b]) => {
      // A protected recipe that fizzles never reaches the model.
      const fizzles = sum([...family(day, "fizzle:")].filter(([reason]) => reason !== "protected_unusable").map(([, n]) => n));
      // A day of real traffic always has some hedged or late calls: none means nothing was counting.
      const counters = family(day, "llm:");
      return llmDay(day, b.llm!, recipes.get(day) ?? 0, fizzles, counters, firstLlmStat !== undefined && day > firstLlmStat && counters.size > 0);
    });
  const llmOn = new Map(llm.map((x) => [x.day, x]));
  // A second ask of never empty-handed is a model call that budget.llm does not count.
  const modelCallsOn = (day: string): number => (budgets.get(day)?.llm ?? 0) + (stats.get(day)?.get("neh:reask") ?? 0);
  // A day's calls to the fallback model: none before FALLBACK_FROM, when the two stats counted
  // identical calls to the main model.
  const fallbackCallsOn = (day: string): number => (day < FALLBACK_FROM ? 0 : sum(FALLBACK_CALLS.map((name) => stats.get(day)?.get(name) ?? 0)));
  // What `day` counts for in the image cap of `capDay`, as the server counted it then
  // (server/ratelimit.ts imageCapToday): its model calls and, in a cap from
  // FALLBACK_BUDGETED_FROM, FALLBACK_CALL_WEIGHT for each of its fallback calls.
  const capCallsOn = (day: string, capDay: string): number => modelCallsOn(day) + (capDay < FALLBACK_BUDGETED_FROM ? 0 : FALLBACK_CALL_WEIGHT * fallbackCallsOn(day));
  // A UTC day's image cap, as the server set it (server/ratelimit.ts imageCapFor): what the
  // busiest of the 7 days before it leaves of the OpenAI budget. A day with no row counts as 0.
  const busiestBefore = (day: string): number => Math.max(...[1, 2, 3, 4, 5, 6, 7].map((i) => capCallsOn(addDays(day, -i), day)));
  const imageCapOn = (day: string): number => imageCapFor(busiestBefore(day), opts.imageCap, opts.openaiDailyUsd);
  const art = raw.worldFirsts.map((x) => ({ day: x.day, world_firsts: x.n, painted_1h: x.painted, painted_1h_pct: pct(x.painted, x.n) }));
  const artOn = new Map(art.map((x) => [x.day, x]));
  const artPlayers = raw.artPlayers.map((x) => ({ day: x.day, players_needing_art: x.players, players_given_art: x.given, players_given_art_pct: pct(x.given, x.players) }));
  const artPlayersOn = new Map(artPlayers.map((x) => [x.day, x]));
  const activityOn = new Map(raw.activity.map((a) => [a.day, a]));
  const schoolsOn = new Map(raw.schools.map((x) => [x.week, x.schools]));
  const cells = raw.cohort.filter((c) => c.day0 <= through);

  const mondays: string[] = [];
  for (let w = LOCAL_DAYS_FROM; w <= through; w = addDays(w, 7)) mondays.push(w);
  const weeks = mondays.map((week) => {
    // The per-school-day and per-call figures cover the school days that are complete.
    const done = schoolDays(week).filter((d) => d <= through);
    const complete = addDays(week, 6) <= through;
    const mine = cells.filter((c) => weekOf(c.day0) === week);
    const all = cohortStats(mine, through);
    const google = cohortStats(mine.filter((c) => c.ref === "google"), through);
    const direct = cohortStats(mine.filter((c) => c.ref === "direct"), through);
    const calls = done.map((d) => llmOn.get(d)).filter(defined);
    const painted = done.map((d) => artOn.get(d)).filter(defined);
    const needing = done.map((d) => artPlayersOn.get(d)).filter(defined);
    return {
      week,
      school_days: schoolDays(week).length,
      school_days_done: done.length,
      complete,
      active_per_school_day: median(done.map((d) => activityOn.get(d)?.active ?? 0)),
      /** Players with a combine, per school day (the median); null in data without the count. */
      mixing_per_school_day: raw.activity.some((a) => a.mixing !== undefined) ? median(done.map((d) => activityOn.get(d)?.mixing ?? 0)) : null,
      returning_per_school_day: median(done.map((d) => activityOn.get(d)?.returning ?? 0)),
      ...all,
      /** Share of the new activated players who came from Google. */
      google_share_pct: pct(google.activated, all.activated),
      google_new: google.new_players,
      google_activated_pct: google.activated_pct,
      direct_new: direct.new_players,
      direct_activated_pct: direct.activated_pct,
      schools: complete ? (schoolsOn.get(week) ?? 0) : null,
      llm_calls: sum(calls.map((x) => x.calls)),
      llm_failed: sum(calls.map((x) => x.failed)),
      llm_failed_pct: pct(sum(calls.map((x) => x.failed)), sum(calls.map((x) => x.calls))),
      /** Row 8 over the week's school days: each player counts once per day they met an unpainted tile. */
      players_needing_art: sum(needing.map((x) => x.players_needing_art)),
      players_given_art_pct: pct(sum(needing.map((x) => x.players_given_art)), sum(needing.map((x) => x.players_needing_art))),
      /** Not on the page. */
      world_firsts: sum(painted.map((x) => x.world_firsts)),
      painted_1h_pct: pct(sum(painted.map((x) => x.painted_1h)), sum(painted.map((x) => x.world_firsts))),
    };
  });

  const gaOn = new Map((raw.ga ?? []).map((g) => [g.day, g]));
  const days = reportDays(nowMs).map((day) => {
    const g = gaOn.get(day);
    return {
      day,
      llm_calls: llmOn.get(day)?.calls ?? null,
      llm_failed_pct: llmOn.get(day)?.failed_pct ?? null,
      ga_error_users_pct: g ? pct(g.error_users, g.combining_users) : null,
      ga_platform_users: g ? (g.limits.find((l) => l.limit === "platform")?.users ?? 0) : null,
      /** GA keeps processing a day for about 48 hours. */
      ga_processing: day > addDays(today, -3),
      players_needing_art: artPlayersOn.get(day)?.players_needing_art ?? null,
      players_given_art_pct: artPlayersOn.get(day)?.players_given_art_pct ?? null,
      /** Not on the page. */
      world_firsts: artOn.get(day)?.world_firsts ?? null,
      painted_1h_pct: artOn.get(day)?.painted_1h_pct ?? null,
      images_used: budgets.get(day)?.image ?? null,
      image_cap: imageCapOn(day),
    };
  });

  // Hedging on the same school days, those with stat:llm:* counters. Their first day misses the
  // hours before the deploy that added them, so its shares read a little low. From FALLBACK_FROM
  // a hedged call is one that got a call to the fallback model, so a window that starts there
  // reads as fallback calls; one that holds an earlier day keeps "hedged".
  const hedgeDays = days.map((d) => llmOn.get(d.day)).filter(defined).filter((x) => family(x.day, "llm:").size > 0);
  const hedgeCalls = sum(hedgeDays.map((x) => x.calls));
  const hedged = sum(hedgeDays.map((x) => x.hedged));
  const hedging =
    hedgeDays.length === 0
      ? null
      : {
          from: hedgeDays[0]!.day,
          to: hedgeDays.at(-1)!.day,
          /** Every day of the window is a day of the fallback model: the line then says "fallback". */
          fallback: hedgeDays[0]!.day >= FALLBACK_FROM,
          hedged_pct: pct(hedged, hedgeCalls),
          hedge_won_pct: pct(sum(hedgeDays.map((x) => x.hedge_won)), hedged),
          late_pct: pct(sum(hedgeDays.map((x) => x.late)), hedgeCalls),
          /**
           * The days of the window, from FALLBACK_FROM, whose fallback calls (FALLBACK_CALLS)
           * reached the ceiling of that day (fallbackMaxOn): for the rest of such a day a slow
           * or failed call got none.
           */
          ceiling_days: hedgeDays.map((x) => x.day).filter((day) => fallbackCallsOn(day) >= fallbackMaxOn(day)),
        };

  // Denials on the same school days, art rules aside (row 8 covers art). The counters count
  // events; players per rule exist only in GA, so the order is by GA users when there are any.
  const denied = new Map<string, { rule: string; events: number; ga_users: number | null }>();
  for (const d of days) {
    for (const [rule, n] of family(d.day, "denied:")) {
      if (ART_RULE.test(rule)) continue;
      const row = denied.get(rule) ?? { rule, events: 0, ga_users: raw.ga ? 0 : null };
      row.events += n;
      if (row.ga_users !== null) row.ga_users += gaOn.get(d.day)?.limits.find((l) => l.limit === rule)?.users ?? 0;
      denied.set(rule, row);
    }
  }

  const inappropriate = raw.reports.filter((r) => r.reason === "inappropriate");

  // Sort scoring (budget.jev) is left out: server/env.ts prices it only as a range.
  const costDays = Array.from({ length: 7 }, (_, i) => addDays(utcThrough, i - 6));
  const images = sum(costDays.map((d) => budgets.get(d)?.image ?? 0));
  const modelCalls = sum(costDays.map(modelCallsOn));
  const usd = images * IMAGE_USD + modelCalls * LLM_CALL_USD;
  // A stat that does not exist reads as 0. From FALLBACK_FROM a hedged or retried call is a call
  // to the fallback model, at its own price; every other uncounted call is priced as a main call.
  const uncounted = costDays.flatMap((d) => UNCOUNTED_CALLS.map((name) => ({ n: stats.get(d)?.get(name) ?? 0, fallback: d >= FALLBACK_FROM && FALLBACK_CALLS.includes(name) })));
  const uncountedCalls = sum(uncounted.map((x) => x.n));
  const fallbackCalls = sum(uncounted.filter((x) => x.fallback).map((x) => x.n));
  const uncountedUsd = fallbackCalls * FALLBACK_CALL_USD + (uncountedCalls - fallbackCalls) * LLM_CALL_USD;
  // The image cap of every UTC day from the first with model calls through today (today's is
  // already fixed: it rests on complete days), and the shown school day with the lowest cap, the
  // latest of them, when the OpenAI budget lowered it.
  const capDays: { day: string; busiest_model_calls: number; image_cap: number }[] = [];
  for (let d = llm[0]?.day; d !== undefined && d <= today; d = addDays(d, 1)) capDays.push({ day: d, busiest_model_calls: busiestBefore(d), image_cap: imageCapOn(d) });
  const lowered = days.filter((d) => d.image_cap < opts.imageCap);
  const lowest = Math.min(...lowered.map((d) => d.image_cap));
  const lowestCap = lowered.findLast((d) => d.image_cap === lowest) ?? null;

  // Lab keys and "Your school today", from the daily stats of the same seven days; each is null
  // until one of its stats is counted.
  const lastSeven = (name: string) => costDays.map((d) => stats.get(d)?.get(name)).filter(defined);
  const keysIssued = lastSeven("labkey:issued");
  const keysRedeemed = lastSeven("labkey:redeemed");
  const keysFailed = lastSeven("labkey:failed");
  const inSeven = (x: { day: string }) => x.day >= costDays[0]! && x.day <= utcThrough;
  const moves = sum(raw.switches.filter(inSeven).map((x) => x.n));
  const keyLabs = sum(raw.keyLabs.filter(inSeven).map((x) => x.n));
  const schoolShown = lastSeven("school:shown");
  const schoolOpened = lastSeven("school:opened");

  /** A daily stat added up over every day it has. */
  const statTotal = (name: string) => sum([...stats.values()].map((counters) => counters.get(name) ?? 0));
  // Never empty-handed. Its counters are written only while it is on, so every day counts.
  const neh = (name: string) => statTotal(`neh:${name}`);
  const ofArm = <T extends { arm: string }>(rows: readonly T[] | undefined, arm: string): T | null => rows?.find((r) => r.arm === arm) ?? null;
  const yields = { control: ofArm(raw.neverEmpty?.yield, "control"), treatment: ofArm(raw.neverEmpty?.yield, "treatment") };
  const neverEmptyTo = raw.neverEmpty?.to ?? null;
  // Once it is off for good the stop dates are not read: the reversal read takes their place.
  const nextStop = neverEmptyTo === null ? (NEVER_EMPTY_STOPS.find((stop) => stop > through) ?? null) : null;
  const reversal = raw.neverEmpty?.reversal ?? null;
  const reversalYields = { control: ofArm(reversal?.yield, "control"), treatment: ofArm(reversal?.yield, "treatment") };

  // Not saved. An arm with no row has no records. Its rows are by arm and arm of the jar: the
  // arm's numbers add those up, and `by_jar` keeps them apart.
  const saveLab = raw.saveLab && !("error" in raw.saveLab) ? raw.saveLab : null;
  const saveArm = (rows: readonly SaveLabArm[], arm: string, jar?: string) => {
    const mine = rows.filter((a) => a.arm === arm && (jar === undefined || a.jar === jar));
    const [records, keyed, opened, later] = [sum(mine.map((a) => a.records)), sum(mine.map((a) => a.keyed)), sum(mine.map((a) => a.opened)), sum(mine.map((a) => a.later))];
    return { records, keyed, keyed_pct: pct(keyed, records), opened, later, later_pct: pct(later, records) };
  };
  /** Treatment minus control of the later share, and of the share holding a key, in points; null until an arm has a share between 0 and 100%. */
  const saveGaps = (a: ReturnType<typeof saveArm>, b: ReturnType<typeof saveArm>) => {
    const later = armDifference(shareOfArm("control", a.later, a.records), shareOfArm("treatment", b.later, b.records));
    const keyed = armDifference(shareOfArm("control", a.keyed, a.records), shareOfArm("treatment", b.keyed, b.records));
    return { later_difference: later && later.high > later.low ? later : null, keyed_difference: keyed && keyed.high > keyed.low ? keyed : null };
  };
  /** Every read of some records: by arm, the two differences, and the same within each arm of the jar. */
  const saveReads = (rows: readonly SaveLabArm[]) => {
    const [control, treatment] = [saveArm(rows, "control"), saveArm(rows, "treatment")];
    const byJar = rows.some((a) => a.jar !== undefined)
      ? Object.fromEntries(
          ["control", "treatment"].map((jar) => {
            const [a, b] = [saveArm(rows, "control", jar), saveArm(rows, "treatment", jar)];
            return [jar, { control: a, treatment: b, ...saveGaps(a, b) }];
          }),
        )
      : null;
    return { control, treatment, ...saveGaps(control, treatment), by_jar: byJar };
  };
  const saveAll = saveLab && saveReads(saveLab.arms);
  /**
   * Whether the 7 days after a first day are all complete local days. Until then its players have
   * had no time to come back, so they are pending in every decision read (not saved, the Night
   * Jar, Keep): they would pull both arms' later shares, and a harm stop, toward 0.
   */
  const followed = (day0: string) => addDays(day0, 7) <= through;
  /** The decision's records with a first day up to `to` (note (a) on SAVE_LAB_PLAN); null in data without first days. */
  const saveDecided = (to: string) => {
    if (!saveLab?.arms.some((a) => a.day0 !== undefined)) return null;
    const mine = saveLab.arms.filter((a) => a.december === true && a.day0 !== undefined && a.day0 >= SAVE_LAB_PLAN.decidedFrom && a.day0 <= to);
    return { to, ...saveReads(mine.filter((a) => followed(a.day0!))), pending: sum(mine.filter((a) => !followed(a.day0!)).map((a) => a.records)) };
  };

  // The Night Jar. Its counters are written only by the jar's two actions, so every day counts.
  // A refused planting stores no jar, so the plantings tried are those set and those refused.
  const jar = raw.nightJar && !("error" in raw.nightJar) ? raw.nightJar : null;
  const jarStats = { set: statTotal("jar:set"), opened: statTotal("jar:opened"), refused: statTotal("jar:refused"), short: statTotal("jar:short") };
  const jarCells = jar?.cohort ?? [];
  const jarAll = jar ? jarArms(jarCells) : null;
  // The first days the decision is read on (note (a) on NIGHT_JAR_PLAN), also within each arm of
  // never empty-handed (note (b)). A first day whose follow-up holds too few school days is read
  // apart and is not among them (the rule on NIGHT_JAR_PLAN).
  const inWindow = (day0: string) => day0 >= NIGHT_JAR_PLAN.decidedFrom && day0 <= NIGHT_JAR_PLAN.decidedTo && isSchoolDay(day0);
  const fullFollowUp = (day0: string) => followUpSchoolDays(day0) >= NIGHT_JAR_PLAN.minFollowUpSchoolDays;
  // A first day that is not `followed` yet is pending. It joins the decision on the read after
  // its 7th day.
  const jarDecided = jarCells.filter((x) => inWindow(x.day0) && followed(x.day0) && fullFollowUp(x.day0));
  const jarShort = jarCells.filter((x) => inWindow(x.day0) && followed(x.day0) && !fullFollowUp(x.day0));
  const jarPending = jarCells.filter((x) => inWindow(x.day0) && !followed(x.day0));
  const jarMedians = { control: ofArm(jar?.day0, "control"), treatment: ofArm(jar?.day0, "treatment") };
  const [jarMedian0, jarMedian1] = [jarMedians.control?.found_median ?? null, jarMedians.treatment?.found_median ?? null];
  // The rule: the adjusted difference over every first day of the line and over the decision's,
  // and the two January bars. Compared as the page prints them, to one decimal.
  const covariates = jar?.covariates ?? null;
  const jarAdjusted = covariates && adjustedGap(covariates);
  const decidedArms = jarArms(jarDecided);
  const decidedAdjusted = covariates && adjustedGap(covariates.filter((x) => inWindow(x.day0) && followed(x.day0) && fullFollowUp(x.day0)));
  const decidedPlanted = decidedArms.treatment.planted_day0_pct;
  const decidedOpened = jar ? pct(jar.mechanism.decidedLaterOpened ?? 0, jar.mechanism.decidedLater ?? 0) : null;
  const barsMet = decidedPlanted !== null && decidedPlanted >= NIGHT_JAR_PLAN.plantedGoPct && decidedOpened !== null && decidedOpened >= NIGHT_JAR_PLAN.openedBarPct;
  const oneDecimal = (v: number) => Math.round(10 * v) / 10;

  // The avoid-list draw. Its counters are written only while it is on, so every day counts.
  const avoidArm = (arm: string) => {
    const [first, corrected, fizzle] = ["first", "corrected", "fizzle"].map((what) => statTotal(`llm:avoid:${what}:${arm}`)) as [number, number, number];
    return { first, corrected, fizzle, corrected_pct: pct(corrected, first) };
  };
  const avoidArms = { control: avoidArm("control"), treatment: avoidArm("treatment") };
  const [avoidC, avoidT] = [avoidArms.control.corrected_pct, avoidArms.treatment.corrected_pct];
  // Why answers were corrected (llm:corrected:<kind>), on the latest complete UTC day that has them.
  const kindDay = [...stats.keys()].filter((day) => day <= utcThrough && [...family(day, "llm:corrected:").keys()].length > 0).sort().at(-1) ?? null;
  const kinds = kindDay === null ? [] : [...family(kindDay, "llm:corrected:")].map(([kind, n]) => ({ kind, n })).sort((a, b) => b.n - a.n || a.kind.localeCompare(b.kind));
  const kindsTotal = sum(kinds.map((k) => k.n));

  // The proof-of-work draw: pow:issued|redeemed:<bits>, browsers only. The other kind of pow
  // counter is by audience (browser | bot), so only names that are a number count. The funnel
  // adds up every day since the first; the decision only the plan's school days (POW_PLAN: the
  // first `schoolDays` complete school days from `from`), so break and weekend arrivals, mostly
  // the home core on fast devices, never dilute it.
  const powDays = [...stats.keys()].filter((day) => [...stats.get(day)!.keys()].some((name) => /^pow:(issued|redeemed):\d+$/.test(name))).sort();
  const powFrom = powDays[0] ?? null;
  const powDecisionDays: string[] = [];
  for (let d: string = POW_PLAN.from; d <= utcThrough && powDecisionDays.length < POW_PLAN.schoolDays; d = addDays(d, 1)) if (isSchoolDay(d)) powDecisionDays.push(d);
  const powDraw = (days: string[]) => {
    const byBits = new Map<number, { bits: number; issued: number; redeemed: number }>();
    for (const day of days) {
      for (const [name, n] of stats.get(day) ?? []) {
        const m = /^pow:(issued|redeemed):(\d+)$/.exec(name);
        if (!m) continue;
        const bits = Number(m[2]);
        const row = byBits.get(bits) ?? byBits.set(bits, { bits, issued: 0, redeemed: 0 }).get(bits)!;
        row[m[1] as "issued" | "redeemed"] += n;
      }
    }
    const rows = [...byBits.values()].sort((a, b) => a.bits - b.bits).map((r) => ({ ...r, redeemed_pct: pct(r.redeemed, r.issued) }));
    // Treatment is the fewest bits, control the most (env.powBits); no gap while only one is counted.
    const [low, high] = [rows[0], rows.at(-1)];
    const gap =
      low && high && low !== high
        ? armDifference(shareOfArm("control", Math.min(high.redeemed, high.issued), high.issued), shareOfArm("treatment", Math.min(low.redeemed, low.issued), low.issued))
        : null;
    return { bits: rows, difference: gap && gap.high > gap.low ? gap : null };
  };
  const powAll = powDraw(powDays);
  const powDecision = powDraw(powDecisionDays);

  // Keep: its first read, and its counters, which are written only while it is on.
  const keepRaw = raw.keep && !("error" in raw.keep) ? raw.keep : null;
  // Its outcome (KEEP_PLAN): the decision's first days, whole and within each arm of the jar, and
  // every first day since it began. The harm stop reads both, as the page prints them.
  const keepCells = keepRaw?.cohort ?? null;
  const keepOutcome = keepCells && (() => {
    const mine = keepCells.filter((x) => x.day0 >= KEEP_PLAN.decidedFrom && x.day0 <= KEEP_PLAN.decidedTo);
    const done = mine.filter((x) => followed(x.day0));
    const decided = keepArms(done);
    const all = keepArms(keepCells.filter((x) => followed(x.day0)));
    const harm = (x: typeof all) =>
      Math.min(x.control.players, x.treatment.players) >= KEEP_PLAN.harmMinPlayers && x.later_difference !== null && Number(x.later_difference.diff.toFixed(1)) <= KEEP_PLAN.harmPoints; // as points() prints it
    return {
      ...decided,
      by_jar: { control: keepArms(done.filter((x) => x.jar === "control")), treatment: keepArms(done.filter((x) => x.jar === "treatment")) },
      pending: sum(mine.filter((x) => !followed(x.day0)).map((x) => x.players)),
      harm_stop: harm(decided),
      all: { ...all, harm_stop: harm(all) },
    };
  })();
  /** The return days of one arm before (`false`) or from (`true`) KEEP_PLAN.decidedFrom, and those that began from the bookmark. */
  const keepReturns = (arm: string, school: boolean) => {
    const mine = (keepRaw?.returns ?? []).filter((x) => x.arm === arm && x.school === school);
    const [days, kept] = [sum(mine.map((x) => x.days)), sum(mine.map((x) => x.kept))];
    return { days, kept, kept_pct: pct(kept, days) };
  };
  // The Ask: its counters by arm since its start day (counters are kept 90 days), and who is over
  // its bar now. Counts only: never a word of an answer.
  const askRaw = raw.ask && !("error" in raw.ask) ? raw.ask : null;
  const askFrom = raw.ask?.from ?? null;
  const statSince = (name: string, from: string) => sum([...stats].filter(([day]) => day >= from).map(([, counters]) => counters.get(name) ?? 0));
  const askArms = ASK_ARMS.map((arm) => {
    const n = (what: string) => (askFrom === null ? 0 : statSince(`ask:${what}:${arm}`, askFrom));
    const [shown, sent, text, dismissed, timeout] = [n("shown"), n("sent"), n("text"), n("dismissed"), n("timeout")];
    const now = ofArm(askRaw?.arms, arm);
    return { arm, shown, sent, text, dismissed, timeout, answer_pct: pct(text, shown), eligible: now?.eligible ?? 0, asked: now?.asked ?? 0 };
  });
  const keepStats = { card: statTotal("keep:card"), ctrl_d: statTotal("keep:ctrl_d"), offer: statTotal("keep:offer"), installed: statTotal("keep:installed"), kept: statTotal("keep:kept") };

  // Function calls the database can count: bootstraps, answered combines, fizzled, failed and
  // refused calls, and art requests that started or were deferred. Polls for art in progress,
  // image files, /daily and sorting are not counted, yet on 2026-12-05 the count for the billing
  // period agreed with Netlify's own (648,557 calls in its first 9.7 days) within about 2%.
  // Netlify's period starts and ends at midnight Pacific time while this counts UTC days (players'
  // local days for loads and combines), so its edges are off by up to 8 hours, about 0.5% of a period.
  const functionCalls = (from: string, to: string): number => {
    const within = (day: string) => day >= from && day <= to;
    let n = sum(raw.activity.filter((a) => within(a.day)).map((a) => a.loads + a.combines));
    n += sum(llm.filter((x) => within(x.day)).map((x) => x.failed));
    for (const [day, counters] of stats) {
      if (!within(day)) continue;
      for (const [name, count] of counters) {
        if (name.startsWith("fizzle:") || name.startsWith("art:") || (name.startsWith("denied:") && !ART_RULE.test(name.slice("denied:".length)))) n += count;
      }
    }
    return n;
  };
  // The billing period's complete UTC days, then each day left, today included, at the median of
  // the last 5 school days or of the last 4 other days. No projection until there are such days.
  // Netlify's period turns at midnight Pacific, eight hours after UTC midnight: on the evening of
  // the 25th the UTC date is already the 26th, but the period has not rolled yet.
  const period = billingPeriod(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(nowMs));
  const periodToDate = functionCalls(period.from, utcThrough);
  const perDay = (ds: readonly string[]) => median(ds.map((d) => functionCalls(d, d)));
  const perSchoolDay = perDay(lastDays(utcThrough, 5, isSchoolDay));
  const perOtherDay = perDay(lastDays(utcThrough, 4, (d) => !isSchoolDay(d)));
  const perDayLeft = (d: string) => (isSchoolDay(d) ? perSchoolDay : perOtherDay);
  const daysLeft: string[] = [];
  for (let d = today; d <= period.to; d = addDays(d, 1)) daysLeft.push(d);
  const projected = daysLeft.some((d) => perDayLeft(d) === null) ? null : Math.round(periodToDate + sum(daysLeft.map((d) => perDayLeft(d)!)));

  const firstWeek = plan.reference[0] ?? plan.current ?? plan.so_far ?? through;
  const firstShown = days[0] && days[0].day < firstWeek ? days[0].day : firstWeek;
  const notes = quietDays(lastSchoolDays(through, Infinity).map((day) => ({ day, active: activityOn.get(day)?.active ?? 0 })))
    .filter((q) => q.day >= firstShown)
    .map((q) => `${named(q.day)} had ${int(q.active)} active players, ${Math.round((100 * q.active) / q.around)}% of the school days around it. If schools were closed, add it to CLOSURES in scripts/analytics/checkin.ts.`);
  // Derived days: those through the first day of the counters, and any later day they missed.
  const derived = llm.filter((x) => x.source === "derived" && x.day <= utcThrough && x.day >= firstShown);
  const early = derived.filter((x) => firstLlmStat === undefined || x.day <= firstLlmStat).at(-1);
  const missed = derived.filter((x) => firstLlmStat !== undefined && x.day > firstLlmStat).map((x) => md(x.day));
  if (early) notes.push(`Failed model calls through ${md(early.day)} are derived: calls minus new recipes minus fizzles.`);
  if (missed.length > 0) notes.push(`No stat:llm counters on ${missed.length > 3 ? `${missed.length} days from ${missed[0]} to ${missed.at(-1)}` : missed.join(", ")}, so failed model calls there are derived.`);
  if (raw.gaNote) notes.push(raw.gaNote);

  const statRows: Record<string, { day: string; name: string; n: number }[]> = {};
  for (const [day, counters] of [...stats].sort(byKey)) {
    for (const [name, n] of [...counters].sort(byKey)) (statRows[name.split(":")[0]!] ??= []).push({ day, name, n });
  }

  return {
    generated_at: new Date(nowMs).toISOString(),
    local_days_through: through,
    utc_days_through: utcThrough,
    image_daily_cap: opts.imageCap,
    image_daily_floor: IMAGE_DAILY_FLOOR,
    plan,
    weeks,
    days,
    /**
     * Mixing players: those with a combine on a local day (row 1 counts every player who loaded).
     * `school_days`: each of the last school days through the last complete local day. `wau`,
     * `mau28` and `one_day` (of mau28, those who mixed on exactly one of the 28 days) over the
     * windows that end on `through`; null where the data has none.
     */
    mixing: {
      school_days: raw.activity.some((a) => a.mixing !== undefined) ? lastSchoolDays(through, LAST_DAYS).map((day) => ({ day, players: activityOn.get(day)?.mixing ?? 0 })) : [],
      through: raw.mixing?.through ?? null,
      wau: raw.mixing?.wau ?? null,
      mau28: raw.mixing?.mau28 ?? null,
      one_day: raw.mixing?.one_day ?? null,
      one_day_pct: raw.mixing ? pct(raw.mixing.one_day, raw.mixing.mau28) : null,
    },
    hedging,
    /** The first UTC day with a stat:llm:* counter. */
    llm_counters_from: firstLlmStat ?? null,
    denials: [...denied.values()].sort((a, b) => (b.ga_users ?? 0) - (a.ga_users ?? 0) || b.events - a.events).slice(0, 4),
    reports: {
      reports: raw.reports.length,
      inappropriate: inappropriate.length,
      inappropriate_elements: [...new Map(inappropriate.map((r) => [r.name, r.status]))].map(([name, status]) => ({ name, status })),
    },
    cost: {
      from: costDays[0]!,
      to: utcThrough,
      images,
      image_usd: IMAGE_USD,
      model_calls: modelCalls,
      model_call_usd: LLM_CALL_USD,
      total_usd: Math.round(100 * usd) / 100,
      per_30_days_usd: Math.round((usd * 30) / 7),
      /**
       * Fallback calls, corrective retries and the hedges of earlier days, over the same days
       * (UNCOUNTED_CALLS), and what they add: in neither model_calls nor total_usd.
       * `fallback_calls` of them (llm:hedged and llm:retried from FALLBACK_FROM) are priced at
       * fallback_call_usd, the rest at model_call_usd. The OpenAI budget pays for those
       * fallback calls through the image cap of the days after (image_cap_by_day), and counts
       * none of the rest.
       */
      uncounted_calls: uncountedCalls,
      fallback_calls: fallbackCalls,
      fallback_call_usd: FALLBACK_CALL_USD,
      uncounted_usd: Math.round(100 * uncountedUsd) / 100,
      /** OPENAI_DAILY_USD: model calls come first and a day's images get what is left of it. */
      openai_daily_usd: opts.openaiDailyUsd,
      /** The shown school day whose image cap that budget lowered the most; null when it lowered none. */
      image_cap_lowered: lowestCap ? { day: lowestCap.day, image_cap: lowestCap.image_cap } : null,
    },
    /** Data checks (DataChecks), or the error that kept them from being read (DataChecksUnread); null when they were not collected. */
    data_checks: raw.dataChecks ?? null,
    /**
     * Netlify's billing period (billingPeriod): the calls of its complete UTC days, the medians
     * each day left is projected at (per_school_day, per_other_day; null before there is such a
     * day) and the projection for the whole period, also as a share of the allowance.
     */
    function_calls: {
      period_from: period.from,
      period_to: period.to,
      period_to_date: periodToDate,
      per_school_day: perSchoolDay,
      per_other_day: perOtherDay,
      projected,
      monthly_allowance: FUNCTION_CALLS_PER_MONTH,
      projected_pct: projected === null ? null : pct(projected, FUNCTION_CALLS_PER_MONTH),
    },
    /**
     * Lab keys issued and redeemed, and tries that opened nothing (daily stats labkey:*), over the
     * cost line's seven days, with `labs`: the labs those redemptions opened, each counted once
     * however often it was opened (players.lab_key_used_at in those days). It is a floor: the
     * column keeps only the last use, so a lab opened again since is not counted. And `moves`:
     * browsers that opened another lab, by transfer link or lab key, while their own player had
     * made nothing (players.switched_away_at). Null when no labkey stat is counted, no lab was
     * opened and no browser moved.
     */
    lab_key:
      keysIssued.length + keysRedeemed.length + keysFailed.length === 0 && moves === 0 && keyLabs === 0
        ? null
        : { from: costDays[0]!, to: utcThrough, issued: sum(keysIssued), redeemed: sum(keysRedeemed), labs: keyLabs, failed: sum(keysFailed), moves },
    /**
     * "Your school today" over the same seven days (daily stats school:*): page loads that showed
     * the chip, wall requests that passed the rule, and the opens per 100 of those loads. Both
     * count events, not players: a reload is another load and a reopened wall another open. Null
     * when neither is counted.
     */
    school_today:
      schoolShown.length + schoolOpened.length === 0
        ? null
        : { from: costDays[0]!, to: utcThrough, shown: sum(schoolShown), opened: sum(schoolOpened), opens_per_100_loads: pct(sum(schoolOpened), sum(schoolShown)) },
    never_empty: {
      enabled: NEVER_EMPTY.enabled,
      /** NEVER_EMPTY_FROM: the arms are read over the complete local days since. */
      from: raw.neverEmpty?.from ?? null,
      /** NEVER_EMPTY_TO: the last local day it was on; the reads stop there. Null while it runs. */
      to: neverEmptyTo,
      stops: NEVER_EMPTY_STOPS,
      /** The first stop date still ahead, and the school days left to it (those not yet complete); null once `to` is set. */
      next_stop: nextStop,
      school_days_left: nextStop === null ? null : schoolDaysLeft(through, nextStop),
      /** Players with an answered combine: the mean over players of discoveries per answered combine. */
      yield: { ...yields, difference: armDifference(yields.control, yields.treatment) },
      /**
       * The reversal read (NEVER_EMPTY_REVERSAL): the same yields with the feature off in both
       * arms, over its complete local days so far, `to` being the last of them. Expected near
       * zero. Null before its first day is complete, or while `to` above is.
       */
      reversal: reversal && { from: reversal.from, to: reversal.to, ...reversalYields, difference: armDifference(reversalYields.control, reversalYields.treatment) },
      /** Activated new players: the medians of discoveries and active minutes on day 0. */
      day0: { control: ofArm(raw.neverEmpty?.day0, "control"), treatment: ofArm(raw.neverEmpty?.day0, "treatment") },
      /**
       * Daily stats neh:*, every day added up: second asks made, those whose answer was used,
       * `new` of them brand-new elements (world-firsts that draw on the art budget), and owned
       * first answers that were kept, `not_asked` of them with no second ask because the first
       * answer was slow.
       */
      counters: {
        reask: neh("reask"),
        converted: neh("converted"),
        new: neh("new"),
        kept: neh("kept"),
        not_asked: Math.max(0, neh("converted") + neh("kept") - neh("reask")),
      },
    },
    /**
     * "Not saved" (server/game/forgetful.ts; SAVE_LAB in server/game/arm.ts): the activated new
     * records (real new players who combined on day 0) created on a flagged network-day, whose
     * day 0 is a complete local day since `from` (SAVE_LAB_FROM), by arm. `keyed`: they hold a
     * lab key. `opened`: a key opened them again on another browser. `later`: they combined on a
     * day after day 0, within 7 days of it. A record has those 7 days to gain one, so the share
     * of recent records is still rising, in both arms alike. `networks`: networks with a flagged
     * day since `from`. `unread`: why the records could not be read (the table forgetful_nets is
     * missing until migration 0014); the numbers are then null, as they are while `from` is.
     * `decided`: the same reads over the decision's records alone (note (a) on SAVE_LAB_PLAN):
     * first days `plan.decidedFrom` to `to` whose 7 days are over, on the networks flagged in
     * December, with `pending`, the records whose 7 days are not. `late`: the same with every
     * first day a read on `plan.lateRead` takes, from the day after `plan.read`; null before.
     */
    save_lab: {
      enabled: SAVE_LAB.enabled,
      from: raw.saveLab?.from ?? null,
      unread: raw.saveLab && "error" in raw.saveLab ? raw.saveLab.error : null,
      networks: saveLab?.networks ?? null,
      control: saveAll?.control ?? null,
      treatment: saveAll?.treatment ?? null,
      /**
       * Treatment minus control of later_pct, in points, with its 95% interval. Null until both
       * arms have two records and one of them a share between 0 and 100%: before that the
       * normal approximation gives an interval of no width.
       */
      later_difference: saveAll?.later_difference ?? null,
      /** The same for keyed_pct: the key-share gap of the small-feature branch of the rule. */
      keyed_difference: saveAll?.keyed_difference ?? null,
      /**
       * The same reads within each arm of the Night Jar (`control`, `treatment`): each holds both
       * arms of not saved and the two differences. Null in data without the jar's arm.
       */
      by_jar: saveAll?.by_jar ?? null,
      decided: saveDecided(SAVE_LAB_PLAN.decidedTo),
      late: through >= SAVE_LAB_PLAN.read ? saveDecided(addDays(SAVE_LAB_PLAN.hardStop, -7)) : null,
      /** The experiment's record: the first week's read of the mechanism, then the decision. */
      plan: SAVE_LAB_PLAN,
    },
    /**
     * The Night Jar (server/game/jar.ts; NIGHT_JAR in server/game/arm.ts). Every read but
     * `counters` leaves out the players created on a flagged network-day, and a later day
     * counts only `plan.laterHours` hours on by the server's clock (notes (d) and (e) on
     * NIGHT_JAR_PLAN). `mechanism`: counted
     * as it is now over real treatment players (JarMechanism), with three shares: planted of
     * eligible, opened of the jars whose owner combined on a later day, and players who planted
     * again of those who opened a jar; `opened_early` is the tripwire, the jars opened less than
     * `plan.tripwireHours` hours after they were set. `counters`: the daily stats jar:*, every day added up.
     * A refused planting stores no jar, so `refused_pct` is of the plantings tried, `set` +
     * `refused`; `short_pct` is of `opened` (an opening that found fewer than three). `control`
     * and `treatment`: the cohort (JarCohortCell) over the complete local days since `from`
     * (NIGHT_JAR_FROM), added up by arm of the jar. A player has 7 days to gain a later day, so
     * the share of recent players is still rising, in both arms alike. `day0`: the activated
     * new players of the same days, whatever they found, with the median of their discoveries
     * by combining on day 0, and `median_gap_pct`: treatment against control, in percent (the
     * harm screen). `decided`: the cohort over the first days the decision is read on (the
     * plan's school days whose follow-up holds plan.minFollowUpSchoolDays school days), also
     * within each arm of never empty-handed, with the adjusted difference and the first days
     * read apart. `later_adjusted`: the line's difference adjusted for the covariates
     * (adjustedGap). `rule`: below. `cohort_days`: the
     * cells themselves. `switched_off`: the meta row 'jar:off' exists. `unread`: why it could
     * not be read (the table jars is missing until migration 0015); every read is then null,
     * as it is while `from` is.
     */
    night_jar: {
      enabled: NIGHT_JAR.enabled,
      from: raw.nightJar?.from ?? null,
      unread: raw.nightJar && "error" in raw.nightJar ? raw.nightJar.error : null,
      switched_off: jar?.mechanism.off ?? null,
      mechanism: jar && {
        eligible: jar.mechanism.eligible,
        planted: jar.mechanism.planted,
        planted_pct: pct(jar.mechanism.planted, jar.mechanism.eligible),
        jars_set: jar.mechanism.set,
        jars_opened: jar.mechanism.opened,
        opened_early: jar.mechanism.openedEarly,
        later: jar.mechanism.later,
        later_opened: jar.mechanism.laterOpened,
        later_opened_pct: pct(jar.mechanism.laterOpened, jar.mechanism.later),
        openers: jar.mechanism.openers,
        again: jar.mechanism.again,
        again_pct: pct(jar.mechanism.again, jar.mechanism.openers),
      },
      counters: { ...jarStats, refused_pct: pct(jarStats.refused, jarStats.set + jarStats.refused), short_pct: pct(jarStats.short, jarStats.opened) },
      control: jarAll?.control ?? null,
      treatment: jarAll?.treatment ?? null,
      /** Treatment minus control of later_pct, in points, with its 95% interval (jarArms). */
      later_difference: jarAll?.later_difference ?? null,
      /** The same, adjusted for the covariates (adjustedGap); null without them. */
      later_adjusted: jarAdjusted ?? null,
      day0: {
        ...jarMedians,
        median_gap_pct: jarMedian0 !== null && jarMedian1 !== null && jarMedian0 > 0 ? Math.round((1000 * (jarMedian1 - jarMedian0)) / jarMedian0) / 10 : null,
      },
      decided: jar && {
        ...decidedArms,
        later_adjusted: decidedAdjusted ?? null,
        never_empty_control: jarArms(jarDecided.filter((x) => x.neverEmpty === "control")),
        never_empty_treatment: jarArms(jarDecided.filter((x) => x.neverEmpty === "treatment")),
        /** The first days of the window whose follow-up holds too few school days: read apart, not in the decision. */
        short_follow_up: { days: [...new Set(jarShort.map((x) => x.day0))].sort(), ...jarArms(jarShort) },
        /** The first days of the window whose 7 days of follow-up are not over yet: not in the decision until they are. */
        pending: { days: [...new Set(jarPending.map((x) => x.day0))].sort(), players: sum(jarPending.map((x) => x.players)) },
      },
      /**
       * The rule as it reads on the decision's cohort so far (NIGHT_JAR_PLAN): the January bars
       * (`planted_pct`: treatment players of the cohort who planted on day 0; `opened_pct`: of
       * the jars set from decidedFrom whose owner combined on a later day, those opened), whether
       * both are met, `keep` (the adjusted difference at keepPoints or more with both bars met;
       * null without an adjusted difference; it decides only on `read`), and `harm_stop` (from
       * harmStopFrom, the adjusted difference at harmStopPoints or lower).
       */
      rule: jar && {
        planted_pct: decidedPlanted,
        opened_pct: decidedOpened,
        bars_met: barsMet,
        keep: decidedAdjusted ? oneDecimal(decidedAdjusted.diff) >= NIGHT_JAR_PLAN.keepPoints && barsMet : null,
        harm_stop: today >= NIGHT_JAR_PLAN.harmStopFrom && decidedAdjusted !== null && oneDecimal(decidedAdjusted.diff) <= NIGHT_JAR_PLAN.harmStopPoints,
      },
      cohort_days: jar && jarCells.map((x) => ({ day0: x.day0, arm: x.arm, never_empty: x.neverEmpty, players: x.players, later: x.later, planted_day0: x.planted })),
      /** The experiment's record: the first week's read of the mechanism, the futility read, then the decision. */
      plan: NIGHT_JAR_PLAN,
    },
    /**
     * The avoid-list draw (AVOID_DRAW in server/game/arm.ts), per model call. By arm, its daily
     * stats llm:avoid:first|corrected|fizzle:<arm>, every day added up, and `corrected_pct`:
     * corrective retries per 100 first questions. `corrected_change_pct`: treatment's rate
     * against control's, in percent (negative is fewer retries); null until both have one.
     * `kinds`: llm:corrected:<kind> of the latest complete UTC day that has them (`day`), with
     * their total and the subset_collision share of it; null before the first such day.
     */
    avoid_draw: {
      enabled: AVOID_DRAW.enabled,
      ...avoidArms,
      corrected_change_pct: avoidC !== null && avoidT !== null && avoidC > 0 ? Math.round((1000 * (avoidT - avoidC)) / avoidC) / 10 : null,
      kinds:
        kindDay === null
          ? null
          : { day: kindDay, corrected: kindsTotal, by_kind: kinds, subset_collision_pct: pct(kinds.find((k) => k.kind === "subset_collision")?.n ?? 0, kindsTotal) },
      plan: AVOID_PLAN,
    },
    /**
     * The proof-of-work draw (POW_DRAW in server/pow.ts), per challenge to a browser. `from`: the
     * first UTC day with a pow:issued|redeemed:<bits> counter. `bits`: each difficulty's
     * challenges issued and solutions redeemed since, and the share redeemed (the funnel, every
     * day, break and weekends too). `difference`: the fewest bits minus the most, of that share,
     * in points with its 95% interval (a solution is read as one of its challenges, so a
     * redeemed count above the issued one is capped); null while one difficulty is counted.
     * `decision`: the same, on the plan's days only (`days`: the complete school days from
     * POW_PLAN.from, at most POW_PLAN.schoolDays of them); the rule reads this one.
     */
    pow_draw: {
      from: powFrom,
      ...powAll,
      decision: { days: powDecisionDays, ...powDecision },
      plan: POW_PLAN,
    },
    /**
     * "Keep" (KEEP_DOOR in server/game/arm.ts). `arms`: the activated Chromebook new players whose
     * day 0 is a complete local day since `from` (KEEP_DOOR_FROM), those created on a flagged
     * network-day aside, by arm, with `reached`: those with plan.cardFound discoveries by
     * combining on day 0, the card's moment. `counters`: the daily stats keep:*, every day added
     * up. `returns`: the treatment arm's return days from plan.decidedFrom and those that began
     * from the card's bookmark; `returns_before` the same before that day, and `returns_control`
     * the control arm's from it (it never sees the card, so a 'kept' day there is a passed-on
     * link). `outcome`: later combining days by arm over the decision's first days whose 7 days
     * are over, the same within each arm of the Night Jar (`by_jar`), the players `pending`,
     * `harm_stop`, and `all`, the same over every first day since `from`, with its own
     * `harm_stop`. Both are null in older fixtures, and when their query failed
     * (`outcome_unread`, `returns_unread`). `unread`: why the first query failed. Null while
     * KEEP_DOOR_FROM is.
     */
    keep: raw.keep
      ? {
          enabled: KEEP_DOOR.enabled,
          from: raw.keep.from,
          unread: "error" in raw.keep ? raw.keep.error : null,
          outcome_unread: keepRaw?.cohortError ?? null,
          returns_unread: keepRaw?.returnsError ?? null,
          control: keepRaw && (ofArm(keepRaw.arms, "control") ?? { arm: "control", players: 0, reached: 0 }),
          treatment: keepRaw && (ofArm(keepRaw.arms, "treatment") ?? { arm: "treatment", players: 0, reached: 0 }),
          returns: keepRaw?.returns ? keepReturns("treatment", true) : null,
          returns_before: keepRaw?.returns ? keepReturns("treatment", false) : null,
          returns_control: keepRaw?.returns ? keepReturns("control", true) : null,
          outcome: keepOutcome,
          counters: { ...keepStats, ctrl_d_pct: pct(keepStats.ctrl_d, keepStats.card), installed_pct: pct(keepStats.installed, keepStats.offer) },
          plan: KEEP_PLAN,
        }
      : null,
    /**
     * The Ask (ASK in server/game/arm.ts). `arms`: by arm, the daily stats ask:* added up since
     * `from` (ASK_FROM): shown, sent, text (an answer with text, not only a chip), dismissed,
     * timeout; `answer_pct` = text per shown; `eligible`, the real players over the bar now, and
     * `asked`, those of them with a row already.
     * `unread`: why its query failed. Null while ASK_FROM is. Never any text.
     */
    ask: raw.ask
      ? {
          enabled: ASK.enabled,
          from: raw.ask.from,
          unread: "error" in raw.ask ? raw.ask.error : null,
          arms: askArms,
          bar: ASK_MIN,
        }
      : null,
    notes,
    cohorts_by_day: cohortTable(cells, through, (c) => ({ day0: c.day0 })),
    cohorts_by_ref_class: cohortTable(cells, through, (c) => ({ week: weekOf(c.day0), ref: c.ref })),
    cohorts_by_device: cohortTable(cells, through, (c) => ({ week: weekOf(c.day0), device: c.device })),
    daily_activity: raw.activity.map((a) => ({ ...a, complete: a.day <= through })),
    schools_by_week: raw.schools.filter((x) => addDays(x.week, 6) <= through),
    llm_by_day: llm,
    /** Row 8 by UTC day. */
    art_players_by_day: artPlayers,
    /** World-firsts painted within an hour, by UTC day: here only, no longer on the page. */
    art_by_day: art,
    budgets_by_day: [...budgets].sort(byKey).map(([day, used]) => ({ day, ...used })),
    /**
     * The image cap of each UTC day through today (server/ratelimit.ts imageCapFor), with the
     * model calls it comes from: the most of any of the 7 days before it. For a cap from
     * FALLBACK_BUDGETED_FROM that number holds FALLBACK_CALL_WEIGHT for each fallback call.
     */
    image_cap_by_day: capDays,
    /** The server's stat counters by family (the name's first part): denied, fizzle, art, pow, llm. */
    stats: statRows,
    ga_by_day: raw.ga,
  };
}

// ------------------------------------------------------------------ the page

const int = (v: number): string => Math.round(v).toLocaleString("en-US");
const pc0 = (v: number): string => `${Math.round(v)}%`;
const pc1 = (v: number): string => `${v.toFixed(1)}%`;
const count = (n: number, noun: string): string => `${int(n)} ${noun}${n === 1 ? "" : "s"}`;
const md = (day: string): string => day.slice(5);
const named = (day: string): string => `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][weekday(day)]} ${md(day)}`;

/** One printed row over columns of `T` (weeks or school days). */
interface Line<T> {
  label: string;
  value: (x: T) => number | null;
  show: (v: number) => string;
  /** The normal range, given the median of the reference columns (null when there are none). */
  normal?: (reference: number | null) => NormalRange | null;
  /** How the range reads in the Normal column, when not as rangeText gives it. */
  normalText?: string;
  /** Columns whose value may be marked; every column when absent. */
  marks?: (x: T) => boolean;
  /** Columns shown with "~". */
  partial?: (x: T) => boolean;
}
interface Cell {
  text: string;
  mark?: boolean;
}

function rangeText(r: NormalRange, show: (v: number) => string): string {
  const end = (v: number) => show(v).replace(".0%", "%");
  return r.min !== undefined && r.max !== undefined ? `${end(r.min)} to ${end(r.max)}` : r.min !== undefined ? `at least ${end(r.min)}` : `up to ${end(r.max!)}`;
}

/** The number a cell prints: marks compare it, so a mark agrees with what the page shows. */
const printed = (text: string): number => Number(text.replace(/[,%]/g, ""));

/** A line's cells: its label, one value per column (marked when `fresh` and outside the range) and the range. */
function cellsOf<T>(line: Line<T>, columns: readonly T[], reference: readonly T[], fresh: (x: T) => boolean): Cell[] {
  const range = line.normal?.(median(reference.slice(-4).map(line.value).filter((v) => v !== null))) ?? null;
  const values = columns.map((x): Cell => {
    const v = line.value(x);
    if (v === null) return { text: "-" };
    const text = line.show(v);
    return { text: text + (line.partial?.(x) ? "~" : ""), mark: range !== null && fresh(x) && (line.marks?.(x) ?? true) && outside(printed(text), range) };
  });
  return [{ text: line.label }, ...values, { text: range ? (line.normalText ?? rangeText(range, line.show)) : line.normal ? "no reference yet" : "" }];
}

/** Align rows of cells: the first and last columns to the left, the values to the right with a slot for "!". */
function align(rows: readonly Cell[][]): string[] {
  const label = Math.max(...rows.map((r) => r[0]!.text.length));
  const value = Math.max(...rows.flatMap((r) => r.slice(1, -1).map((c) => c.text.length)));
  return rows.map((r) =>
    r
      .map((c, i) => (i === 0 ? c.text.padEnd(label) : i === r.length - 1 ? `  ${c.text}` : `  ${c.text.padStart(value)}${c.mark ? " !" : "  "}`))
      .join("")
      .trimEnd(),
  );
}

/** Row 8's label, by week and by school day. */
const GIVEN_ART = "8 Players given art (of those who met an unpainted tile)";
const againstReference = (range: (ref: number) => NormalRange) => (ref: number | null) => (ref === null ? null : range(ref));
const fullWeek = (w: Week): boolean => w.complete && w.school_days === 5;
const threeDays = (w: Week): boolean => w.school_days_done >= 3;
const WEEK_LINES: readonly Line<Week>[] = [
  { label: "1 Players who loaded, per school day", value: (w) => w.active_per_school_day, show: int, normal: againstReference((ref) => ({ min: Math.round(NORMAL.playersFloor * ref) })), marks: threeDays },
  // Players who combined: about one in five who load a school day never mixes. No range of its own yet.
  { label: "    who mixed (1+ combine)", value: (w) => w.mixing_per_school_day, show: int },
  { label: "2 New activated players", value: (w) => w.activated, show: int, normal: againstReference((ref) => ({ min: Math.round((1 - NORMAL.newPlayersBand) * ref), max: Math.round((1 + NORMAL.newPlayersBand) * ref) })), marks: fullWeek },
  { label: "    all new players", value: (w) => w.new_players, show: int },
  { label: "    Google-referred share", value: (w) => w.google_share_pct, show: pc0 },
  { label: "3 Day-0 activation, Google-referred", value: (w) => w.google_activated_pct, show: pc0, normal: () => NORMAL.activationGoogle, marks: (w) => w.google_new >= MIN_RATE_N },
  { label: "    direct", value: (w) => w.direct_activated_pct, show: pc0, normal: () => NORMAL.activationDirect, marks: (w) => w.direct_new >= MIN_RATE_N },
  { label: "4 Any return in days 1-7", value: (w) => w.any7_pct, show: pc1, normal: () => NORMAL.anyReturn, marks: (w) => w.any7_n >= MIN_RATE_N, partial: (w) => !w.any7_complete },
  { label: "5 Returning players per school day", value: (w) => w.returning_per_school_day, show: int, normal: againstReference((ref) => ({ min: Math.round(NORMAL.playersFloor * ref) })), marks: threeDays },
  { label: "6 Schools active (10+ combining)", value: (w) => w.schools, show: int, normal: againstReference((ref) => ({ min: Math.floor(ref - NORMAL.schoolsDrop) + 1 })), marks: fullWeek },
  { label: "7 Failed model calls", value: (w) => w.llm_failed_pct, show: pc1, normal: () => NORMAL.failedCalls },
  { label: GIVEN_ART, value: (w) => w.players_given_art_pct, show: pc0, normal: () => NORMAL.playersGivenArt, marks: (w) => w.players_needing_art >= MIN_RATE_N },
];

const dayLines = (c: Checkin): Line<SchoolDay>[] => [
  { label: "7 Model calls", value: (d) => d.llm_calls, show: int },
  { label: "    failed", value: (d) => d.llm_failed_pct, show: pc1, normal: () => NORMAL.failedCalls },
  ...(c.ga_by_day
    ? [
        { label: "    GA users with a real error", value: (d: SchoolDay) => d.ga_error_users_pct, show: pc0, normal: () => NORMAL.gaErrorUsers, partial: (d: SchoolDay) => d.ga_processing },
        { label: "    GA platform-limited users", value: (d: SchoolDay) => d.ga_platform_users, show: int, normal: () => NORMAL.platformLimitedUsers, partial: (d: SchoolDay) => d.ga_processing },
      ]
    : []),
  { label: GIVEN_ART, value: (d) => d.players_given_art_pct, show: pc0, normal: () => NORMAL.playersGivenArt, marks: (d) => (d.players_needing_art ?? 0) >= MIN_RATE_N },
  // The images used, of the day's cap. While no shown day's cap is below IMAGE_DAILY_CAP that is
  // one line; once the OpenAI budget has lowered one, the caps get a line of their own, marked
  // on a day at the floor.
  ...(c.days.some((d) => d.image_cap < c.image_daily_cap)
    ? [
        { label: "    images used", value: (d: SchoolDay) => d.images_used, show: int },
        { label: "    of the day's image cap", value: (d: SchoolDay) => d.image_cap, show: int, normal: () => ({ min: c.image_daily_floor + 1 }), normalText: `above ${int(c.image_daily_floor)}` },
      ]
    : [{ label: `    images used of ${int(c.image_daily_cap)}`, value: (d: SchoolDay) => d.images_used, show: int }]),
];

/** A count, a median or a rate to one decimal, without a trailing ".0"; "-" for no data. */
const num1 = (v: number | null | undefined): string => (v == null ? "-" : v.toFixed(1).replace(/\.0$/, ""));
const ratio = (v: number | null | undefined): string => (v == null ? "-" : v.toFixed(3));
const signed = (v: number): string => `${v < 0 ? "-" : "+"}${Math.abs(v).toFixed(3)}`;

/** Never empty-handed: one line until it has run, then its reads by arm. */
function neverEmptyLines(c: Checkin): string[] {
  const e = c.never_empty;
  const n = e.counters;
  if (e.from === null) {
    return [
      e.enabled
        ? "Experiment: never empty-handed is switched on, but NEVER_EMPTY_FROM in scripts/analytics/checkin.ts is not set."
        : "Experiment: never empty-handed is built and switched off.",
    ];
  }
  const y = e.yield;
  const d = e.day0;
  const gap = y.difference;
  const perCombine = (x: { control: ArmYield | null; treatment: ArmYield | null; difference: ReturnType<typeof armDifference> }) =>
    `${ratio(x.control?.mean)} control, ${ratio(x.treatment?.mean)} treatment${x.difference ? `, difference ${signed(x.difference.diff)} (95% interval ${signed(x.difference.low)} to ${signed(x.difference.high)})` : ""}`;
  // Once it is off for good (NEVER_EMPTY_TO) the block is its final read and the reversal read.
  const rev = NEVER_EMPTY_REVERSAL;
  const r = e.reversal;
  const span = e.to === null ? `Since ${md(e.from)}` : `${md(e.from)} to ${md(e.to < c.local_days_through ? e.to : c.local_days_through)}`;
  return [
    e.to === null
      ? `Experiment: never empty-handed (stop ${e.stops[0]}, then ${e.stops[1]})`
      : `Experiment: never empty-handed (off for everyone after ${md(e.to)}; final read ${md(e.from)} to ${md(e.to)}, reversal read ${md(rev.from)} to ${md(rev.to)})`,
    `  ${span}, on complete local days: ${y.control ? int(y.control.players) : "-"} control and ${y.treatment ? int(y.treatment.players) : "-"} treatment players combined.`,
    `  Discoveries per answered combine, mean over players: ${perCombine({ ...y, difference: gap })}.`,
    `  Day 0 of activated new players (${d.control ? int(d.control.players) : "-"} control, ${d.treatment ? int(d.treatment.players) : "-"} treatment): ` +
      `discoveries median ${num1(d.control?.found_median)} and ${num1(d.treatment?.found_median)}; ` +
      `active minutes median ${num1(d.control?.minutes_median)} and ${num1(d.treatment?.minutes_median)}.`,
    n.reask + n.kept === 0
      ? "  Second asks: none counted yet."
      : `  Second asks: ${int(n.reask)} made, ${int(n.converted)} of them used${n.reask > 0 ? ` (${pc0((100 * n.converted) / n.reask)})` : ""}, ${int(n.new)} of those for a brand-new element; ${count(n.kept, "first answer")} kept, ${int(n.not_asked)} of them with no second ask (a slow first answer).`,
    e.to !== null
      ? `  Reversal read, digit 30 with the feature off (expected near zero): ${r === null ? "no complete local day yet" : `${md(r.from)} to ${md(r.to)}, ${perCombine(r)}`}.`
      : e.next_stop === null
        ? "  Both stop dates have passed."
        : `  ${count(e.school_days_left ?? 0, "school day")} left to ${md(e.next_stop)}.`,
    ...(e.enabled ? [] : ["  It is switched off now (NEVER_EMPTY.enabled in server/game/arm.ts)."]),
  ];
}

/** A share in percent to one decimal; "-" for an arm with no records. */
const share = (v: number | null): string => (v === null ? "-" : pc1(v));
/** A difference in percentage points to one decimal, always with its sign. */
function points(v: number): string {
  const text = Math.abs(v).toFixed(1);
  return `${v < 0 && text !== "0.0" ? "-" : "+"}${text}`;
}

/**
 * Not saved: one line until its records can be read, then a block. With no record yet the block
 * is its title and the flagged networks; with records, their reads by arm.
 */
function saveLabLines(c: Checkin): string[] {
  const e = c.save_lab;
  if (e.from === null) {
    return [
      e.enabled
        ? "Experiment: not saved is switched on, but SAVE_LAB_FROM in scripts/analytics/checkin.ts is not set."
        : "Experiment: not saved is built and switched off.",
    ];
  }
  if (e.control === null || e.treatment === null) return [`Experiment: not saved is not yet readable${e.unread === null ? "" : ` (${e.unread})`}.`];
  const plan = e.plan;
  const [a, b] = [e.control, e.treatment];
  const title = `Experiment: not saved (computers that forget the player; decided on records of ${md(plan.decidedFrom)} to ${md(plan.decidedTo)}, read ${named(plan.read)}; hard stop ${plan.hardStop})`;
  const since = `  Since ${md(e.from)} on ${count(e.networks ?? 0, "flagged network")}:`;
  const off = e.enabled ? [] : ["  It is switched off now (SAVE_LAB.enabled in server/game/arm.ts)."];
  if (a.records + b.records === 0) return [title, `${since} no records yet.`, ...off];
  // The bar is for the read of the first week, the Saturday `keyRead`.
  const bar = c.local_days_through <= plan.keyRead ? `this week's bar: ${plan.keyBarPct}% in treatment` : `the first week's bar was ${plan.keyBarPct}% in treatment`;
  const later = (x: typeof a) => `${share(x.later_pct)} (${int(x.later)} of ${int(x.records)})`;
  const difference = (gap: { diff: number; low: number; high: number } | null) =>
    gap ? `, difference ${points(gap.diff)} points (95% interval ${points(gap.low)} to ${points(gap.high)})` : "";
  const keyGap = e.keyed_difference ? `, gap ${points(e.keyed_difference.diff)} points` : "";
  // Within each arm of the jar: the returning treatment records of December were mostly jar-treatment records.
  const byJar = (reads: typeof e.by_jar, of = "Within") =>
    reads
      ? (["control", "treatment"] as const).map((jar) => {
          const x = reads[jar]!;
          return `  ${of} the jar's ${jar} arm: holding a lab key ${share(x.control.keyed_pct)} and ${share(x.treatment.keyed_pct)}${difference(x.keyed_difference)}; later day ${later(x.control)} control, ${later(x.treatment)} treatment${difference(x.later_difference)}.`;
        })
      : [];
  // The decision's own records; nothing in data without first days.
  const decision = (d: typeof e.decided, name: string) => {
    if (d === null) return [];
    const which = `  ${name} (first days ${md(plan.decidedFrom)} to ${md(d.to)}, networks flagged ${md(plan.flaggedFrom)} to ${md(plan.flaggedTo)})`;
    const pending = d.pending > 0 ? `${count(d.pending, "record")} not followed for 7 days yet` : "";
    if (d.control.records + d.treatment.records === 0) return [`${which}: none yet${pending && `, ${pending}`}.`];
    return [
      `${which}: ${int(d.control.records)} control and ${int(d.treatment.records)} treatment followed for 7 days${pending && `, ${pending}`}; ` +
        `holding a lab key ${share(d.control.keyed_pct)} and ${share(d.treatment.keyed_pct)}${difference(d.keyed_difference)}; ` +
        `later day ${later(d.control)} control, ${later(d.treatment)} treatment${difference(d.later_difference)}.`,
      ...byJar(d.by_jar, `${name} within`),
    ];
  };
  return [
    title,
    `${since} ${int(a.records)} control and ${int(b.records)} treatment activated new records.`,
    `  Holding a lab key: ${share(a.keyed_pct)} control, ${share(b.keyed_pct)} treatment${keyGap} (${bar}).`,
    `  Opened again by key: ${int(a.opened)} control, ${int(b.opened)} treatment.`,
    `  Played on a later day within 7 days: ${later(a)} control, ${later(b)} treatment${difference(e.later_difference)}.`,
    ...byJar(e.by_jar),
    ...decision(e.decided, "Decision records"),
    ...decision(e.late, "Late read"),
    `  Rule on ${named(plan.read)}, on the decision records: with under ${plan.minRecords} records in an arm decide nothing, run on to ${md(plan.hardStop)} and read the late read on ${named(plan.lateRead)}. ` +
      `Else keep at +${plan.keepPoints} points or more; below that, keep it as a small feature on flagged networks if the key-share gap is +${plan.smallKeyPoints} points or more with ${plan.smallMinRecords}+ records an arm; otherwise remove it.`,
    `  With the jar: if the gap that passes is under its bar within the jar's control arm, decide both on ${named(plan.lateRead)} (by the pooled gaps if the jar is kept, by those within its control arm if it is removed). ` +
      `If the jar is off by the day of a read, only its control arm decides, by the same rule and record counts. On ${named(plan.lateRead)} nothing waits any longer: too few records means remove.`,
    ...off,
  ];
}

/**
 * The Night Jar: one line until it can be read, then a block: the mechanism (treatment players
 * who planted, the jars with their tripwire, and the counters), the cohort's later days by arm
 * and the day-0 medians. The players created on a flagged network-day are in none of it but the
 * counters (refused, short), and a later day is one the server's clock agrees with: notes (d)
 * and (e) on NIGHT_JAR_PLAN.
 */
function nightJarLines(c: Checkin): string[] {
  const e = c.night_jar;
  if (e.from === null) {
    return [
      e.enabled
        ? "Experiment: night jar is switched on, but NIGHT_JAR_FROM in scripts/analytics/checkin.ts is not set."
        : "Experiment: night jar is built and switched off.",
    ];
  }
  const m = e.mechanism;
  if (m === null || e.control === null || e.treatment === null) return [`Experiment: night jar is not yet readable${e.unread === null ? "" : ` (${e.unread})`}.`];
  const plan = e.plan;
  const n = e.counters;
  const [a, b] = [e.control, e.treatment];
  // The bar is for the read of the first week, the Saturday `mechanismRead`.
  const bar = c.local_days_through <= plan.mechanismRead ? `this week's bar ${plan.plantedGoPct}%` : `the first week's bar was ${plan.plantedGoPct}%`;
  const gap = e.later_difference;
  const d = e.day0;
  const interval = (g: { diff: number; low: number; high: number }) => `${points(g.diff)} points (95% interval ${points(g.low)} to ${points(g.high)})`;
  const adjusted = (g: AdjustedGap | null) => (g ? `, adjusted ${interval(g)}${g.errors === "hc1" ? " (HC1 errors)" : ""}` : "");
  // The decision's cohort so far, and the first days read apart; nothing before its first day.
  const k = e.decided;
  const r = e.rule;
  const decision =
    k === null || r === null || k.control.players + k.treatment.players === 0
      ? [`  Decision cohort: no first day of ${md(plan.decidedFrom)} to ${md(plan.decidedTo)} yet.`]
      : [
          `  Decision cohort so far (${int(k.control.players)} control, ${int(k.treatment.players)} treatment): later day ${share(k.control.later_pct)} and ${share(k.treatment.later_pct)}` +
            `${k.later_difference ? `, raw ${interval(k.later_difference)}` : ""}${adjusted(k.later_adjusted)}${r.harm_stop ? " !" : ""}; ` +
            `planted on day 0 ${share(r.planted_pct)} (bar ${plan.plantedGoPct}%), returning owners opened ${share(r.opened_pct)} (bar ${plan.openedBarPct}%).`,
        ];
  const short = k?.short_follow_up;
  const apart =
    short && short.control.players + short.treatment.players > 0
      ? [
          `  Read apart (under ${plan.minFollowUpSchoolDays} school days in the 7 after day 0: ${short.days.map(md).join(", ")}): later day ${share(short.control.later_pct)} control, ` +
            `${share(short.treatment.later_pct)} treatment (${int(short.control.players)} and ${int(short.treatment.players)} players).`,
        ]
      : [];
  const pending = k?.pending;
  if (pending && pending.days.length > 0) {
    apart.push(`  Not yet followed (the 7 days after day 0 are not over: ${pending.days.map(md).join(", ")}): ${count(pending.players, "player")}, not in the decision yet.`);
  }
  const [h0, h1] = plan.schoolHoursUtc;
  return [
    `Experiment: night jar (decided on new players of ${md(plan.decidedFrom)} to ${md(plan.decidedTo)}, read ${named(plan.read)}; futility read ${named(plan.futilityRead)})`,
    `  Since ${md(e.from)}: ${count(m.eligible, "treatment player")} with ${JAR_MIN_LIBRARY}+ elements, ${int(m.planted)} planted (${share(m.planted_pct)}; ${bar}).`,
    `  Jars: ${int(m.jars_set)} set, ${int(m.jars_opened)} opened (opened within ${plan.tripwireHours} hours: ${int(m.opened_early)}); ` +
      `of ${int(m.later)} whose owner combined on a later day, ${int(m.later_opened)} opened (${share(m.later_opened_pct)}; bar ${plan.openedBarPct}%); ` +
      `${count(m.again, "player")} planted again after opening (${share(m.again_pct)} of ${int(m.openers)} who opened; bar ${plan.againBarPct}%); ` +
      `refused ${int(n.refused)} of ${count(n.set + n.refused, "planting")} (${share(n.refused_pct)}; bar under ${plan.refusedMaxPct}%), ` +
      `short ${int(n.short)} of ${count(n.opened, "opening")} (${share(n.short_pct)}).`,
    `  New players with ${plan.cohortFound}+ discoveries on day 0 (${int(a.players)} control, ${int(b.players)} treatment): ` +
      `a later combining day within 7 days ${share(a.later_pct)} and ${share(b.later_pct)}` +
      `${gap ? `, difference ${interval(gap)}` : ""}${adjusted(e.later_adjusted)}.`,
    `  Day 0 discoveries by combining, median: ${num1(d.control?.found_median)} control, ${num1(d.treatment?.found_median)} treatment` +
      `${d.median_gap_pct === null ? "" : ` (treatment ${points(d.median_gap_pct)}%; harm screen: within ${plan.harmMedianPct}%)`}.`,
    ...decision,
    ...apart,
    `  Rule on ${named(plan.read)}: keep at an adjusted difference of +${plan.keepPoints.toFixed(1)} points or more, if ${plan.plantedGoPct}%+ of treatment players planted on day 0 ` +
      `and ${plan.openedBarPct}%+ of returning owners opened; otherwise remove it. Harm stop from ${named(plan.harmStopFrom)}, each Saturday: stop at ${points(plan.harmStopPoints)} or lower. ` +
      `Adjusted for device, a first day begun in US school hours (${h0}-${h1} UTC), source (search, classroom platform, direct, other) and weekday; ` +
      `least squares, errors clustered by creation network (HC1 under ${plan.minClusters} networks). First days with under ${plan.minFollowUpSchoolDays} school days of follow-up are read apart.`,
    ...(e.enabled ? [] : ["  It is switched off now (NIGHT_JAR.enabled in server/game/arm.ts)."]),
    ...(e.switched_off ? ["  It is switched off now (the row 'jar:off' in the meta table)."] : []),
  ];
}

/**
 * The avoid-list draw: first questions and corrective retries by arm, and the change; then why
 * answers were corrected on the latest UTC day that has the kinds. Nothing before either is counted.
 */
function avoidDrawLines(c: Checkin): string[] {
  const e = c.avoid_draw;
  const [a, b] = [e.control, e.treatment];
  const k = e.kinds;
  const settle = md(e.plan.settleBy);
  const kinds = k
    ? [
        `  Why answers were corrected, UTC ${md(k.day)}: ${k.by_kind.map((x) => `${x.kind} ${int(x.n)}`).join(", ")}, of ${int(k.corrected)}; ` +
          `subset_collision ${share(k.subset_collision_pct)}.`,
      ]
    : [];
  // Still a draw once its settling day is over: both arms of the jar's January cohort would mix two prompts.
  const unsettled = e.enabled && c.local_days_through >= e.plan.settleBy ? [`  ! Still drawn after ${settle}: switch it off, or ship it to every call, before 01-04.`] : [];
  if (a.first + b.first === 0) {
    if (k === null) return [];
    return [`Avoid-list draw (per model call): ${e.enabled ? "no first question counted yet" : `settled ${md(e.plan.settled)}: off for every call, leave it off`}.`, ...kinds, ...unsettled];
  }
  const change = e.corrected_change_pct === null ? "" : ` (treatment ${e.corrected_change_pct < 0 ? "" : "+"}${e.corrected_change_pct.toFixed(1)}% relative; ship at -${e.plan.shipDropPct}% or better, names no worse)`;
  return [
    `Avoid-list draw (per model call): first questions ${int(a.first)} control, ${int(b.first)} treatment; corrective retries ${num1(a.corrected_pct)} and ${num1(b.corrected_pct)} per 100${change}; ` +
      `fizzles ${int(a.fizzle)} and ${int(b.fizzle)}.${e.enabled ? "" : ` Settled ${md(e.plan.settled)}: off for every call, leave it off.`}`,
    ...kinds,
    ...unsettled,
  ];
}

/**
 * The proof-of-work draw: challenges and solutions by bits since its first day (the funnel, every
 * day), then the decision on the plan's school days alone, and the rule; nothing before.
 */
function powDrawLines(c: Checkin): string[] {
  const e = c.pow_draw;
  if (e.from === null) return [];
  const p = e.plan;
  const d = e.decision;
  const bits = (rows: typeof e.bits) => rows.map((x) => `${x.bits} bits ${int(x.issued)} issued, ${int(x.redeemed)} redeemed (${share(x.redeemed_pct)})`).join("; ");
  const gap = (g: typeof e.difference) => (g ? `; fewest bits minus most ${points(g.diff)} points (95% interval ${points(g.low)} to ${points(g.high)})` : "");
  return [
    `Proof-of-work draw since ${md(e.from)} (browsers, every day: the funnel, not the decision): ${bits(e.bits)}${gap(e.difference)}.`,
    d.days.length === 0 || d.bits.length === 0
      ? `  Decision: no school day from ${md(p.from)} counted yet.`
      : `  Decision, ${d.days.length} of ${p.schoolDays} school days from ${md(p.from)} (through ${md(d.days.at(-1)!)}): ${bits(d.bits)}${gap(d.difference)}.`,
    `  Rule on ${named(p.read)}, after ${p.schoolDays} school days from ${md(p.from)}: the fewest bits for everyone if the decision's gap is ${p.lowFromPoints} points or more and that arm brings in no more duplicate records (by hand: the query in register entry 7); ` +
      `otherwise the most bits. Change the code after ${md(NIGHT_JAR_PLAN.decidedTo)}; more duplicates or a complaint end the draw at once.`,
  ];
}

/**
 * Keep: the Chromebook players who reach the card's moment, its counters, the 'kept' share of the
 * treatment arm's return days, the outcome, whole and since its first day, and the rule.
 * Nothing without a read.
 */
function keepLines(c: Checkin): string[] {
  const e = c.keep;
  // Nothing while the data has no read of it (older fixtures, or a run without its query).
  if (e === null) return KEEP_DOOR_FROM === null && KEEP_DOOR.enabled ? ["Experiment: keep is switched on, but KEEP_DOOR_FROM in scripts/analytics/checkin.ts is not set."] : [];
  if (e.control === null || e.treatment === null) return [`Experiment: keep is not yet readable${e.unread === null ? "" : ` (${e.unread})`}.`];
  const [a, b, n, p] = [e.control, e.treatment, e.counters, e.plan];
  // Until the jar's frozen first days are over a decision is only noted; the code changes after.
  const frozenTo = NIGHT_JAR_PLAN.decidedTo;
  const takeOut = `take the card out${c.local_days_through <= frozenTo ? ` after ${md(frozenTo)}` : ""}`;
  const r = e.returns;
  const r0 = e.returns_before;
  const kept = (x: { days: number; kept: number; kept_pct: number | null }) => `${int(x.kept)} of ${int(x.days)} (${share(x.kept_pct)})`;
  const returns =
    r && r0
      ? [
          `  'kept' on the treatment arm's return days (Chromebooks) from ${md(p.decidedFrom)}: ${r.days === 0 ? "no such day yet" : kept(r)}; ` +
            `go at ${p.keptGoPct}% on ${named(p.keptGoRead)}, stop under ${p.keptStopPct}% on ${named(p.keptStopRead)}. Before that day: ${kept(r0)}.`,
        ]
      : e.returns_unread === null
        ? []
        : [`  The 'kept' share is not yet readable (${e.returns_unread}).`];
  const o = e.outcome;
  const later = (x: ReturnType<typeof keepArms>) =>
    `${share(x.control.later_pct)} (${int(x.control.later)} of ${int(x.control.players)}) control, ${share(x.treatment.later_pct)} (${int(x.treatment.later)} of ${int(x.treatment.players)}) treatment` +
    `${x.later_difference ? `, difference ${points(x.later_difference.diff)} points (95% interval ${points(x.later_difference.low)} to ${points(x.later_difference.high)})` : ""}`;
  const some = (x: ReturnType<typeof keepArms>) => x.control.players + x.treatment.players > 0;
  const outcome = o
    ? [
        `  Played on a later day within 7 days (new players on any device, first days ${md(p.decidedFrom)} to ${md(p.decidedTo)}): ${some(o) ? later(o) : "no first day followed for 7 days yet"}${o.harm_stop ? " !" : ""}` +
          `${o.pending > 0 ? `; ${count(o.pending, "player")} not followed for 7 days yet` : ""}.`,
        ...(some(o) ? (["control", "treatment"] as const).map((jar) => `  Within the jar's ${jar} arm: ${later(o.by_jar[jar])}.`) : []),
        ...(some(o.all) ? [`  Every first day since ${md(e.from)}, the break too: ${later(o.all)}${o.all.harm_stop ? " !" : ""}.`] : []),
        `  Rule: outcome read ${named(p.read)} inside the jar's arms; harm stop each Saturday at ${points(p.harmPoints)} points or lower with ${p.harmMinPlayers}+ players an arm, on the first days from ${md(p.decidedFrom)} or on every one. ` +
          `Decide on these dates, change the code after ${md(frozenTo)}; a harm stop or a complaint at once.`,
      ]
    : e.outcome_unread === null
      ? []
      : [`  The outcome and its harm stop are not yet readable (${e.outcome_unread}).`];
  return [
    `Experiment: keep (digit ${KEEP_DOOR.digit}), since ${md(e.from)}: Chromebook new players who reached ${p.cardFound} discoveries on day 0, ` +
      `${int(a.reached)} of ${int(a.players)} control and ${int(b.reached)} of ${int(b.players)} treatment.${e.enabled ? "" : " It is switched off now (KEEP_DOOR.enabled in server/game/arm.ts)."}`,
    `  Cards ${int(n.card)}, Ctrl + D on ${int(n.ctrl_d)} (${share(n.ctrl_d_pct)}; after ${int(p.cardsRead)} cards go at ${p.ctrlDGoPct}%, stop under ${p.ctrlDStopPct}%; stop early at ${int(p.earlyCards)} cards with ${p.earlyPresses} presses or fewer${n.card >= p.earlyCards && n.card < p.cardsRead && n.ctrl_d <= p.earlyPresses ? `: MET, ${takeOut}` : ""}); ` +
      `install offers ${int(n.offer)}, installed ${int(n.installed)} (${num1(n.installed_pct)} per 100; go at ${p.installGoPct}, stop under ${p.installStopPct}, in between leave it on until ${md(p.read)}); 'kept' loads ${int(n.kept)}.`,
    ...returns,
    ...outcome,
  ];
}

/** The Ask: its counters by arm and who is over the bar now. Counts only; the answers are read with npm run feedback. */
function askLines(c: Checkin): string[] {
  const e = c.ask;
  if (e === null) return ASK_FROM === null && ASK.enabled ? ["Experiment: the Ask is switched on, but ASK_FROM in scripts/analytics/checkin.ts is not set."] : [];
  const arms = e.arms
    .filter((a) => ASK.wording === null || a.arm === ASK.wording || a.shown > 0)
    .map((a) => `${a.arm} ${int(a.shown)} shown, ${int(a.sent)} sent (${int(a.text)} with text, ${share(a.answer_pct)}), ${int(a.dismissed)} closed, ${int(a.timeout)} timed out`)
    .join("; ");
  const now = e.unread === null ? `Real players over the bar now (${e.bar.discoveries}+ discoveries, ${e.bar.days}+ days, ${e.bar.activeSecs / 60}+ active minutes): ${int(sum(e.arms.map((a) => a.eligible)))} (${int(sum(e.arms.map((a) => a.asked)))} asked)` : `Who is over the bar is not yet readable (${e.unread})`;
  return [
    `The Ask (${ASK.wording === null ? `four wordings by digit ${ASK.digit}` : `wording ${ASK.wording} for everyone since 12-21`}), since ${md(e.from)}: ${arms}.${e.enabled ? "" : " It is switched off now (ASK.enabled in server/game/arm.ts)."}`,
    `  Not a test: read the answers each Sunday (npm run feedback). A tapped chip counts as sent. ${now}.`,
  ];
}

/** The page, as plain text. */
export function render(c: Checkin): string {
  const out = [
    `Infinite Alchemy check-in, ${c.generated_at.slice(0, 16).replace("T", " ")} UTC`,
    `Local days are complete through ${named(c.local_days_through)}, UTC days through ${named(c.utc_days_through)}.`,
    `"!" is outside the normal range, "~" is still filling in, "-" is no data.`,
    "",
  ];
  const week = (w: string) => c.weeks.find((x) => x.week === w)!;
  const reference = c.plan.reference.map(week);
  const fresh = [c.plan.current, c.plan.so_far].filter((w) => w !== null).map(week);
  const columns = [...reference, ...fresh];
  if (columns.length > 0) {
    const role = (w: Week) => (w.week === c.plan.so_far ? "so far" : w.week === c.plan.current ? "latest" : "reference");
    // A row that fills in after its week ends (row 4) is also marked in its newest filled-in
    // week, which by then is a reference column.
    const judged = ({ partial }: Line<Week>) => {
      const filled = partial && columns.filter((w) => !partial(w)).at(-1);
      return (w: Week) => fresh.includes(w) || w === filled;
    };
    out.push(
      ...align([
        [{ text: "Week of" }, ...columns.map((w) => ({ text: md(w.week) })), { text: "Normal" }],
        [{ text: "" }, ...columns.map((w) => ({ text: role(w) })), { text: "" }],
        [{ text: "School days" }, ...columns.map((w) => ({ text: w.complete ? String(w.school_days) : `${w.school_days_done} of ${w.school_days}` })), { text: "" }],
        ...WEEK_LINES.map((line) => cellsOf(line, columns, reference, judged(line))),
      ]),
      "",
    );
  }
  const span = c.days.length > 0 ? `${md(c.days[0]!.day)} to ${md(c.days.at(-1)!.day)}` : null;
  if (span) out.push(...align([[{ text: "School day (UTC)" }, ...c.days.map((d) => ({ text: md(d.day) })), { text: "Normal" }], ...dayLines(c).map((line) => cellsOf(line, c.days, [], () => true))]), "");

  // Mixing players, the scorecard's own count: a player-day with a combine. Row 1 counts loads.
  const mix = c.mixing;
  if (mix.school_days.length > 0 || mix.mau28 !== null) {
    const daily = mix.school_days.map((d) => `${named(d.day)} ${int(d.players)}`).join(", ");
    const windows =
      mix.through !== null && mix.wau !== null && mix.mau28 !== null
        ? `${daily ? "; " : ""}through ${named(mix.through)}: WAU ${int(mix.wau)}, MAU-28 ${int(mix.mau28)}, ${share(mix.one_day_pct)} of whom mixed on one day only`
        : "";
    out.push(`Mixing players (1+ combine, local days)${daily ? `: ${daily}` : ""}${windows}.`);
  }
  const h = c.hedging;
  const began = c.llm_counters_from;
  // The same three shares under two wordings: a window of fallback days alone says what a hedged
  // call is there (FALLBACK_AFTER_S), a window that holds an earlier day keeps "hedged".
  const shares = h && [pc1(h.hedged_pct ?? 0), pc0(h.hedge_won_pct ?? 0), pc1(h.late_pct ?? 0)];
  // Marked: a shown day that reached the ceiling had slow and failed calls with no fallback call.
  // One sentence for each ceiling that held on such a day: 6,000 through 12-17, 12,000 since.
  const reached = h?.ceiling_days ?? [];
  const ceiling = [...new Set(reached.map(fallbackMaxOn))]
    .map((max) => ` The fallback ceiling of ${int(max)} a day was reached ! on ${reached.filter((day) => fallbackMaxOn(day) === max).map(md).join(", ")}.`)
    .join("");
  out.push(
    h && shares
      ? (h.fallback
          ? `Model fallback, ${md(h.from)} to ${md(h.to)}: ${shares[0]} of calls got a fallback call at ${FALLBACK_AFTER_S} s, the fallback won ${shares[1]} of those, ${shares[2]} answered after 5 s.`
          : `Model hedging, ${md(h.from)} to ${md(h.to)}: ${shares[0]} of calls hedged, the hedge won ${shares[1]} of those, ${shares[2]} answered after 5 s.`) + ceiling
      : began !== null && began > c.utc_days_through
        ? `Model hedging: counters began ${md(began)}; that UTC day is not over yet.`
        : began !== null && span
          ? `Model hedging, ${span}: no stat:llm counters (they began ${md(began)}).`
          : "Model hedging: no stat:llm counters yet.",
  );
  const rules = c.denials.map((r) => `${r.rule} ${count(r.events, "event")}${r.ga_users === null ? "" : `, ${count(r.ga_users, "user")}`}`);
  const users = c.ga_by_day ? " (users from GA, added up over the days)" : "";
  out.push(span ? `Server denials, ${span}${users}: ${rules.join("; ") || "none"}. Art rules are in row 8.` : "Server denials: no school day yet.");
  const r = c.reports;
  const names = r.inappropriate_elements.map((e) => (e.status === "active" ? e.name : `${e.name} (${e.status})`)).join(", ");
  out.push(`Element reports, last 7 days: ${r.reports === 0 ? "none" : r.inappropriate === 0 ? `${r.reports}, none marked inappropriate` : `${r.reports}, ${r.inappropriate} marked inappropriate: ${names}`}.`);
  const k = c.cost;
  const low = k.image_cap_lowered;
  out.push(
    `Cost, ${md(k.from)} to ${md(k.to)}: ${int(k.images)} images at $${k.image_usd} and ${int(k.model_calls)} model calls at about $${k.model_call_usd} come to $${k.total_usd.toFixed(2)}, about $${int(k.per_30_days_usd)} per 30 days, excluding sort scoring.` +
      (k.uncounted_calls > 0
        ? ` Extra model calls: ${int(k.uncounted_calls)} (fallback calls from ${md(FALLBACK_FROM)}, which the image cap counts from ${md(FALLBACK_BUDGETED_FROM)}; corrective retries from 12-15; hedges before), about $${k.uncounted_usd.toFixed(2)}.`
        : "") +
      (low ? ` OpenAI budget $${k.openai_daily_usd.toFixed(2)} a day: model calls come first, so the image cap was ${int(low.image_cap)} on ${md(low.day)}.` : ""),
  );
  const f = c.function_calls;
  // "!" only on a projection above the allowance, which is billed as an overage: short of that,
  // Netlify costs are not a worry (the owner, 2026-12-05).
  const course =
    f.projected === null || f.projected_pct === null
      ? ""
      : `, on course for about ${(f.projected / 1e6).toFixed(2)} million (${pc0(f.projected_pct)}${f.projected > f.monthly_allowance ? " !" : ""} of ${int(f.monthly_allowance)})`;
  const through = c.utc_days_through >= f.period_from ? `through ${md(c.utc_days_through)}` : "so far";
  out.push(`Function calls (database count): ${int(f.period_to_date)} this billing period (${md(f.period_from)} to ${md(f.period_to)}) ${through}${course}.`);
  if (c.data_checks) out.push(dataChecksLine(c.data_checks));
  const keys = c.lab_key;
  // "95 redeemed" alone read as 95 children: it was 25 labs, opened again and again.
  const into = keys && keys.redeemed + keys.labs > 0 ? ` into ${count(keys.labs, "lab")}` : "";
  out.push(
    `Lab key, last 7 days: ${keys ? `${int(keys.issued)} issued, ${int(keys.redeemed)} redeemed${into}, ${int(keys.failed)} failed ${keys.failed === 1 ? "try" : "tries"}; ${count(keys.moves, "move")} to a fresh browser (link or key)` : "none yet"}.`,
  );
  const school = c.school_today;
  out.push(
    `Your school today, last 7 days: ${school ? `${count(school.shown, "load")} showed the chip, ${count(school.opened, "wall open")} (${num1(school.opens_per_100_loads)} per 100 loads)` : "none yet"}.`,
  );
  // An experiment's reads are a block of their own, after a blank line. While an experiment has
  // one line, that line joins the list above, or stands alone after another experiment's block.
  let afterBlock = false;
  for (const experiment of [neverEmptyLines(c), saveLabLines(c), nightJarLines(c), keepLines(c), askLines(c), avoidDrawLines(c), powDrawLines(c)].filter((x) => x.length > 0)) {
    const block = experiment.length > 1;
    out.push(...(block || afterBlock ? ["", ...experiment] : experiment));
    afterBlock = block;
  }
  if (c.notes.length > 0) out.push("", ...c.notes.map((n) => `Note: ${n}`));
  return out.join("\n");
}

// ------------------------------------------------------------------ queries

/**
 * Data checks, added 2026-12-08 after corrupt negative steps spread unseen for weeks: counts that
 * must be 0, and the largest value in an INT4 column that grows. elements.steps, which doubles
 * with each depth, saturates at its cap instead and is counted apart from 2026-12-19.
 */
export interface DataChecks {
  /** Elements with an impossible depth/steps: negative, steps < depth, starters not 0/0, non-starters below 1, or only one of the two NULL. */
  corrupt_cost: number;
  /** Active recipes with an ingredient or result that is missing or not active. */
  broken_recipes: number;
  /** Bad image states, stuck leases, future timestamps, negative or stale counters, impossible player_days rows. */
  bad_state: number;
  /** Of the next 7 challenge days, those missing, uncosted or without three targets that are each an active, costed element. */
  challenge_gaps: number;
  /**
   * The largest value in a growing INT4 column that could overflow: recent player_days counts,
   * challenge steps, image_attempts. Not elements.steps, which saturates (steps_at_cap).
   */
  int4_max: number;
  /**
   * Elements whose steps sit at the designed cap (STEPS_MAX in server/game/dto.ts): combine
   * saturates a cost that would overflow, so these rows are no overflow and are counted apart
   * (absent in older fixtures). Six rows from one player's chain held the INT4 check at "!"
   * every day before 2026-12-19, which would have hidden a real overflow.
   */
  steps_at_cap?: number;
}
/** The data checks could not be read: the query's error message, in place of the counts. */
export interface DataChecksUnread {
  error: string;
}
/** An INT4 value above a tenth of the type's range is marked. */
const INT4_WARN = 214_748_364;

/**
 * One statement, one row. The elements table is read once (`el`): its counts and its largest
 * value each had a scan of their own. elements.steps is not among the INT4 values: combine
 * saturates it at STEPS_MAX by design, so it cannot overflow, and its rows at the cap are
 * counted apart (`steps_at_cap`). The recipe check and the challenge check still
 * look elements up by id. A challenge day is complete only with three target rows that are
 * active and costed: a target id with no element row at all is a gap too.
 */
const dataChecksSql = (s: string) => `
  SELECT corrupt_cost, broken_recipes, bad_state, challenge_gaps, int4_max, steps_at_cap FROM (SELECT
    el.corrupt_cost::INT8 AS corrupt_cost,
    (SELECT count(DISTINCT u.rid) FROM (
        SELECT r.id AS rid, unnest(r.ingredient_ids || r.result_id) AS eid FROM ${s}.recipes r WHERE r.status = 'active'
      ) AS u LEFT JOIN ${s}.elements e ON e.id = u.eid WHERE e.id IS NULL OR e.status <> 'active')::INT8 AS broken_recipes,
    (el.bad_images
     + (SELECT count(*) FROM ${s}.counters WHERE count < 0 OR expires_at > now() + INTERVAL '92 days' OR expires_at < now() - INTERVAL '3 hours')
     + (SELECT count(*) FROM ${s}.player_days
         WHERE day >= current_date - 2 AND (loads < 0 OR combines < 0 OR active_secs < 0 OR last_at > now() + INTERVAL '5 minutes' OR day > current_date + 1)))::INT8 AS bad_state,
    (7 - (SELECT count(*) FROM ${s}.challenges c
       WHERE c.day BETWEEN current_date AND current_date + 6
         AND c.easy_steps IS NOT NULL AND c.hard_steps IS NOT NULL AND c.expert_steps IS NOT NULL
         AND (SELECT count(*) FROM ${s}.elements e WHERE e.id IN (c.easy_id, c.hard_id, c.expert_id) AND e.status = 'active' AND e.steps IS NOT NULL) = 3))::INT8 AS challenge_gaps,
    el.steps_at_cap::INT8 AS steps_at_cap,
    greatest(
      (SELECT max(greatest(loads, combines, sessions, active_secs)) FROM ${s}.player_days WHERE day >= current_date - 2),
      (SELECT max(greatest(easy_steps, hard_steps, expert_steps)) FROM ${s}.challenges WHERE day >= current_date - 1),
      el.max_image_attempts)::INT8 AS int4_max
    FROM (SELECT
        count(*) FILTER (WHERE depth < 0 OR steps < 0 OR steps < depth
           OR (is_starter AND (depth IS DISTINCT FROM 0 OR steps IS DISTINCT FROM 0))
           OR (NOT is_starter AND (depth < 1 OR steps < 1))
           OR (depth IS NULL) <> (steps IS NULL)) AS corrupt_cost,
        count(*) FILTER (WHERE image_status NOT IN ('none', 'pending', 'ready', 'blocked', 'failed')
           OR (image_status = 'ready' AND image_key IS NULL)
           OR (image_status = 'pending' AND (image_lease_until IS NULL OR image_lease_until < now() - INTERVAL '10 minutes'))
           OR image_attempts < 0 OR created_at > now() + INTERVAL '5 minutes') AS bad_images,
        count(*) FILTER (WHERE steps = ${STEPS_MAX}) AS steps_at_cap,
        max(image_attempts) AS max_image_attempts
      FROM ${s}.elements) AS el) AS d`;

/**
 * One line: each check that must be 0, marked "!" when it is not, and the INT4 headroom. When
 * the checks could not be read the line says so, marked "!", with the error.
 */
export function dataChecksLine(d: DataChecks | DataChecksUnread): string {
  if ("error" in d) return `Data checks: could not be read ! (${d.error}).`;
  const n = (v: number, what: string) => `${what} ${int(v)}${v > 0 ? " !" : ""}`;
  return (
    `Data checks: ${n(d.corrupt_cost, "corrupt element costs")}, ${n(d.broken_recipes, "active recipes with a missing part")}, ` +
    `${n(d.bad_state, "bad states")}, ${n(d.challenge_gaps, "incomplete challenge days in the next 7")}; ` +
    `largest INT4 value ${int(d.int4_max)}${d.int4_max > INT4_WARN ? " !" : ""} (limit 2,147,483,647)` +
    `${d.steps_at_cap === undefined ? "" : `; steps at the cap: ${count(d.steps_at_cap, "row")}`}.`
  );
}

/**
 * `through`: the last complete local day (lastLocalDay), the end of the experiments' reads.
 * `neverEmptyFrom`: the first day of never empty-handed; null skips its two queries.
 * `saveLabFrom`: the first day of not saved; null skips its query.
 * `nightJarFrom`: the first day of the Night Jar; null skips its four queries.
 * `neverEmptyTo`: the last day never empty-handed was on (NEVER_EMPTY_TO): its reads stop there,
 * and from the first day of NEVER_EMPTY_REVERSAL that is complete its yields are read again
 * over the reversal's days, one more query.
 */
export async function collect(
  db: pg.PoolClient,
  s: string,
  internal: string[],
  through: string,
  neverEmptyFrom: string | null = NEVER_EMPTY_FROM,
  saveLabFrom: string | null = SAVE_LAB_FROM,
  nightJarFrom: string | null = NIGHT_JAR_FROM,
  neverEmptyTo: string | null = NEVER_EMPTY_TO,
): Promise<Omit<Raw, "ga" | "gaNote">> {
  const query = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  const real = "coalesce(p.acq_ua_class, '') <> 'bot' AND p.switched_away_at IS NULL AND NOT (p.public_id::STRING = ANY($1::STRING[]))";
  const params = [internal, LOCAL_DAYS_FROM];

  // One row per real new player: the first player_days day is day 0. A player whose first row
  // comes long after creation is an old player returning, not a new one.
  const cohort = await query<CohortCell>(
    `WITH c AS (
       SELECT p.id, p.acq_referrer, p.acq_ua_class, p.acq_touch, min(d.day) AS day0
         FROM ${s}.players p JOIN ${s}.player_days d ON d.player_id = p.id
        WHERE p.legacy_user_id IS NULL AND ${real}
        GROUP BY p.id, p.created_at, p.acq_referrer, p.acq_ua_class, p.acq_touch
       HAVING min(d.day) >= $2::DATE AND p.created_at >= min(d.day)::TIMESTAMPTZ - INTERVAL '2 days'
     ), k AS (
       SELECT c.day0,
              CASE WHEN c.acq_referrer IS NULL THEN 'direct' WHEN c.acq_referrer LIKE '%google.%' THEN 'google' ELSE 'other' END AS ref,
              -- iPadOS reports itself as a Mac; the touch hint tells them apart.
              CASE WHEN c.acq_ua_class = 'mac' AND c.acq_touch THEN 'ipad' ELSE coalesce(c.acq_ua_class, 'unknown') END AS device,
              d0.combines > 0 AS activated,
              EXISTS (SELECT 1 FROM ${s}.player_days x WHERE x.player_id = c.id AND x.day > c.day0 AND x.day <= c.day0 + 7) AS ret7
         FROM c JOIN ${s}.player_days d0 ON d0.player_id = c.id AND d0.day = c.day0
     )
     SELECT day0::STRING AS day0, ref, device, count(*)::INT4 AS n, count(*) FILTER (WHERE activated)::INT4 AS activated,
            count(*) FILTER (WHERE ret7)::INT4 AS ret7
       FROM k GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
    params,
  );
  const activity = await query<Raw["activity"][number]>(
    `SELECT d.day::STRING AS day,
            count(*) FILTER (WHERE ${real})::INT4 AS active,
            count(*) FILTER (WHERE ${real} AND (p.legacy_user_id IS NOT NULL OR f.day0 <= d.day - 7))::INT4 AS "returning",
            count(*) FILTER (WHERE ${real} AND d.combines > 0)::INT4 AS mixing,
            sum(d.loads)::INT4 AS loads, sum(d.combines)::INT4 AS combines
       FROM ${s}.player_days d JOIN ${s}.players p ON p.id = d.player_id
       JOIN (SELECT player_id, min(day) AS day0 FROM ${s}.player_days GROUP BY 1) f ON f.player_id = d.player_id
      WHERE d.day >= $2::DATE GROUP BY 1 ORDER BY 1`,
    params,
  );
  const schools = await query<Raw["schools"][number]>(
    `SELECT week, count(*) FILTER (WHERE players >= 10)::INT4 AS schools, coalesce(sum(players) FILTER (WHERE players >= 10), 0)::INT4 AS players
       FROM (
         SELECT (d.day - ((extract(dow FROM d.day)::INT4 + 6) % 7))::STRING AS week, count(DISTINCT d.player_id) AS players
           FROM ${s}.player_days d JOIN ${s}.players p ON p.id = d.player_id
          WHERE d.day >= $2::DATE AND d.combines > 0 AND extract(dow FROM d.day) BETWEEN 1 AND 5
            AND p.created_ip_hash IS NOT NULL AND ${real}
          GROUP BY 1, p.created_ip_hash
       ) GROUP BY 1 ORDER BY 1`,
    params,
  );
  // Budget rows and daily stats are kept 90 days past their day.
  const counters = await query<{ key: string; count: string }>(`SELECT key, count FROM ${s}.counters WHERE key LIKE 'stat:%' OR key LIKE 'rl:budget.%'`);
  const recipes = await query<Raw["recipes"][number]>(
    `SELECT created_at::DATE::STRING AS day, count(*)::INT4 AS n FROM ${s}.recipes
      WHERE source = 'llm' AND created_at >= now() - INTERVAL '91 days' GROUP BY 1`,
  );
  // Every new element is a world-first. The last hour is left out: it has not had its hour yet.
  const worldFirsts = await query<Raw["worldFirsts"][number]>(
    `SELECT created_at::DATE::STRING AS day, count(*)::INT4 AS n,
            count(*) FILTER (WHERE image_ready_at <= created_at + INTERVAL '1 hour')::INT4 AS painted
       FROM ${s}.elements
      WHERE source = 'llm' AND discovered_by IS NOT NULL AND created_at >= greatest($1::TIMESTAMPTZ, now() - INTERVAL '91 days')
        AND created_at < now() - INTERVAL '1 hour'
      GROUP BY 1 ORDER BY 1`,
    [ART_TIMES_FROM],
  );
  // One row per real player and UTC day with an unpainted tile: a discovery by combining of an
  // element whose art was not ready then (art from before image_ready_at existed has no time and
  // counts as ready) and is not blocked. `painted` counts those painted within an hour of the
  // discovery. The last hour is left out, as above.
  const artPlayers = await query<Raw["artPlayers"][number]>(
    `WITH need AS (
       SELECT d.discovered_at::DATE AS day, d.player_id,
              count(*) FILTER (WHERE e.image_ready_at <= d.discovered_at + INTERVAL '1 hour') AS painted
         FROM ${s}.discoveries d JOIN ${s}.elements e ON e.id = d.element_id JOIN ${s}.players p ON p.id = d.player_id
        WHERE d.source = 'combine' AND d.discovered_at >= greatest($2::TIMESTAMPTZ, now() - INTERVAL '91 days')
          AND d.discovered_at < now() - INTERVAL '1 hour'
          AND NOT (e.image_status = 'ready' AND (e.image_ready_at IS NULL OR e.image_ready_at <= d.discovered_at))
          AND e.image_status <> 'blocked' AND ${real}
        GROUP BY 1, 2
     )
     SELECT day::STRING AS day, count(*)::INT4 AS players, count(*) FILTER (WHERE painted > 0)::INT4 AS given
       FROM need GROUP BY 1 ORDER BY 1`,
    [internal, ART_TIMES_FROM],
  );
  // Element names only, never who reported.
  const reports = await query<Raw["reports"][number]>(
    `SELECT e.name, e.status, r.reason FROM ${s}.element_reports r JOIN ${s}.elements e ON e.id = r.element_id
      WHERE r.created_at >= now() - INTERVAL '7 days' ORDER BY r.created_at`,
  );
  // Moves to a fresh browser, by UTC day: players left empty when their browser opened another
  // lab by transfer link or lab key (markSwitchedAway in server/game/player.ts). Eight days hold
  // the lab key line's seven.
  const switches = await query<Raw["switches"][number]>(
    `SELECT switched_away_at::DATE::STRING AS day, count(*)::INT4 AS n FROM ${s}.players
      WHERE switched_away_at >= now() - INTERVAL '8 days' GROUP BY 1 ORDER BY 1`,
  );
  // Labs opened by lab key, by the UTC day of their latest opening: redeemLabKey
  // (server/game/labKey.ts) stamps the lab's row each time, so a lab is in one day only, the
  // last. Eight days hold the lab key line's seven.
  const keyLabs = await query<Raw["keyLabs"][number]>(
    `SELECT lab_key_used_at::DATE::STRING AS day, count(*)::INT4 AS n FROM ${s}.players
      WHERE lab_key_used_at >= now() - INTERVAL '8 days' GROUP BY 1 ORDER BY 1`,
  );
  // Mixing players over the 7 and the 28 local days that end on `through`, in one statement:
  // each real player's days with a combine are counted first, then the players, so no
  // count(DISTINCT) is needed.
  const [windows] = await query<{ wau: number; mau28: number; one_day: number }>(
    `WITH m AS (
       SELECT d.player_id, count(*) AS days, bool_or(d.day > $2::DATE - 7) AS week
         FROM ${s}.player_days d JOIN ${s}.players p ON p.id = d.player_id
        WHERE d.day > $2::DATE - 28 AND d.day <= $2::DATE AND d.combines > 0 AND ${real}
        GROUP BY 1
     )
     SELECT count(*) FILTER (WHERE week)::INT4 AS wau, count(*)::INT4 AS mau28, count(*) FILTER (WHERE days = 1)::INT4 AS one_day FROM m`,
    [internal, through],
  );
  const mixing = { through, wau: Number(windows?.wau ?? 0), mau28: Number(windows?.mau28 ?? 0), one_day: Number(windows?.one_day ?? 0) };
  // A failed data check must not take the page with it: its line then says so. Each statement
  // is its own transaction, so the queries after it still run.
  let dataChecks: Raw["dataChecks"];
  try {
    const [checks] = await query<Record<keyof DataChecks, string | null>>(dataChecksSql(s));
    dataChecks = checks
      ? {
          corrupt_cost: Number(checks.corrupt_cost ?? 0),
          broken_recipes: Number(checks.broken_recipes ?? 0),
          bad_state: Number(checks.bad_state ?? 0),
          challenge_gaps: Number(checks.challenge_gaps ?? 0),
          int4_max: Number(checks.int4_max ?? 0),
          steps_at_cap: Number(checks.steps_at_cap ?? 0),
        }
      : null;
  } catch (e) {
    dataChecks = { error: (e as Error).message.replace(/\s+/g, " ").trim() };
  }

  let neverEmpty: Raw["neverEmpty"] = null;
  if (neverEmptyFrom !== null) {
    // Its reads stop on the last day it was on, once that is set.
    const end = neverEmptyTo !== null && neverEmptyTo < through ? neverEmptyTo : through;
    const span = [internal, neverEmptyFrom, end];
    // One row per arm. Each real player's discoveries per answered combine over the span (the
    // discoveries between the first and the latest counted event of those days), then the mean
    // and standard deviation across players: a pooled ratio would mostly follow the heaviest players.
    const yieldsSql = `WITH pd AS (
         SELECT d.player_id, ${NEVER_EMPTY_ARM} AS arm, sum(d.combines)::FLOAT8 AS combines, min(d.first_at) AS first_at, max(d.last_at) AS last_at
           FROM ${s}.player_days d JOIN ${s}.players p ON p.id = d.player_id
          WHERE d.day >= $2::DATE AND d.day <= $3::DATE AND d.combines > 0 AND d.first_at IS NOT NULL AND ${real}
          GROUP BY 1, 2
       ), x AS (
         SELECT pd.arm, count(v.element_id)::FLOAT8 / pd.combines AS r
           FROM pd LEFT JOIN ${s}.discoveries v ON v.player_id = pd.player_id AND v.source = 'combine'
                AND v.discovered_at >= pd.first_at - INTERVAL '2 minutes' AND v.discovered_at <= pd.last_at + INTERVAL '2 minutes'
          GROUP BY pd.player_id, pd.arm, pd.combines
       )
       SELECT arm, count(*)::INT4 AS players, avg(r)::FLOAT8 AS mean, stddev(r)::FLOAT8 AS sd FROM x GROUP BY 1 ORDER BY 1`;
    const yields = await query<ArmYield>(yieldsSql, span);
    // One row per arm: the real new players whose day 0 is in the span and who combined on it
    // (the cohort rule above), with the medians of that day's discoveries and active minutes.
    const day0 = await query<ArmDay0>(
      `WITH c AS (
         SELECT p.id, ${NEVER_EMPTY_ARM} AS arm, min(d.day) AS day0
           FROM ${s}.players p JOIN ${s}.player_days d ON d.player_id = p.id
          WHERE p.legacy_user_id IS NULL AND ${real}
          GROUP BY p.id, p.public_id, p.created_at
         HAVING min(d.day) >= $2::DATE AND min(d.day) <= $3::DATE AND p.created_at >= min(d.day)::TIMESTAMPTZ - INTERVAL '2 days'
       ), a AS (
         SELECT c.arm, d0.active_secs::FLOAT8 / 60 AS minutes, count(v.element_id)::FLOAT8 AS found
           FROM c JOIN ${s}.player_days d0 ON d0.player_id = c.id AND d0.day = c.day0
           LEFT JOIN ${s}.discoveries v ON v.player_id = c.id AND v.source = 'combine'
                AND v.discovered_at >= d0.first_at - INTERVAL '2 minutes' AND v.discovered_at <= d0.last_at + INTERVAL '2 minutes'
          WHERE d0.combines > 0 AND d0.first_at IS NOT NULL
          GROUP BY c.id, c.arm, d0.active_secs
       )
       SELECT arm, count(*)::INT4 AS players,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY found) AS found_median,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY minutes) AS minutes_median
         FROM a GROUP BY 1 ORDER BY 1`,
      span,
    );
    // The reversal read: the same statement over its own days, once the first is complete.
    const rev = NEVER_EMPTY_REVERSAL;
    let reversal: { from: string; to: string; yield: ArmYield[] } | null = null;
    if (neverEmptyTo !== null && through >= rev.from) {
      const last = through < rev.to ? through : rev.to;
      reversal = { from: rev.from, to: last, yield: await query<ArmYield>(yieldsSql, [internal, rev.from, last]) };
    }
    neverEmpty = { from: neverEmptyFrom, to: neverEmptyTo, yield: yields, day0, reversal };
  }

  let saveLab: Raw["saveLab"] = null;
  if (saveLabFrom !== null) {
    // Not saved, in one statement. The real new players (the cohort rule above) created on a
    // flagged network-day: forgetful_nets holds the network and the UTC day, as the server
    // noted them when it told a new player there that the computer forgets (migration 0014).
    // Those whose day 0 is in the span and who combined on it are the records, counted by arm
    // (`a`), and by arm of the Night Jar (`jar`), so the gap can be read within each of its arms,
    // and by first day and whether the network was flagged in December (`december`), so build
    // can pick out the decision's records (note (a) on SAVE_LAB_PLAN) from the same rows.
    // `later` is a day after day 0 with a combine, within 7 days. `n` counts the
    // networks flagged since the first day in a SELECT of its own, and the arms hang on its
    // one row, so the networks are read before there is a record: the arm is then NULL.
    // The table is missing until its migration is applied, and this must not take the page with
    // it: the block then says it is not yet readable, with the error.
    // The cohort holds a few records that were never told: note (b) on SAVE_LAB_PLAN.
    try {
      const rows = await query<{ networks: number; arm: string | null; jar: string | null; day0: string | null; december: boolean | null; records: number | null; keyed: number | null; opened: number | null; later: number | null }>(
        `WITH c AS (
           SELECT p.id, ${SAVE_LAB_ARM} AS arm, ${NIGHT_JAR_ARM} AS jar, p.lab_key IS NOT NULL AS keyed, p.lab_key_used_at IS NOT NULL AS opened, min(d.day) AS day0,
                  EXISTS (SELECT 1 FROM ${s}.forgetful_nets e WHERE e.net = p.created_ip_hash AND e.day >= '${SAVE_LAB_PLAN.flaggedFrom}'::DATE AND e.day <= '${SAVE_LAB_PLAN.flaggedTo}'::DATE) AS december
             FROM ${s}.forgetful_nets f
             JOIN ${s}.players p ON p.created_ip_hash IS NOT NULL AND p.created_ip_hash = f.net AND (p.created_at AT TIME ZONE 'UTC')::DATE = f.day
             JOIN ${s}.player_days d ON d.player_id = p.id
            WHERE p.legacy_user_id IS NULL AND ${real}
            GROUP BY p.id, p.public_id, p.created_at, p.created_ip_hash, p.lab_key, p.lab_key_used_at
           HAVING min(d.day) >= $2::DATE AND min(d.day) <= $3::DATE AND p.created_at >= min(d.day)::TIMESTAMPTZ - INTERVAL '2 days'
         ), k AS (
           SELECT c.arm, c.jar, c.day0, c.december, c.keyed, c.opened,
                  EXISTS (SELECT 1 FROM ${s}.player_days x WHERE x.player_id = c.id AND x.combines > 0 AND x.day > c.day0 AND x.day <= c.day0 + 7) AS later
             FROM c JOIN ${s}.player_days d0 ON d0.player_id = c.id AND d0.day = c.day0
            WHERE d0.combines > 0
         ), a AS (
           SELECT arm, jar, day0, december, count(*) AS records, count(*) FILTER (WHERE keyed) AS keyed, count(*) FILTER (WHERE opened) AS opened, count(*) FILTER (WHERE later) AS later
             FROM k GROUP BY 1, 2, 3, 4
         ), n AS (
           SELECT count(DISTINCT net) AS networks FROM ${s}.forgetful_nets WHERE day >= $2::DATE
         )
         SELECT n.networks::INT4 AS networks, a.arm, a.jar, a.day0::STRING AS day0, a.december, a.records::INT4 AS records, a.keyed::INT4 AS keyed, a.opened::INT4 AS opened, a.later::INT4 AS later
           FROM n LEFT JOIN a ON true ORDER BY 2, 3, 4, 5`,
        [internal, saveLabFrom, through],
      );
      const arms = rows.flatMap((r) =>
        r.arm === null ? [] : [{ arm: r.arm, jar: r.jar ?? "control", ...(r.day0 == null ? {} : { day0: r.day0, december: r.december === true }), records: Number(r.records ?? 0), keyed: Number(r.keyed ?? 0), opened: Number(r.opened ?? 0), later: Number(r.later ?? 0) }],
      );
      saveLab = { from: saveLabFrom, networks: Number(rows[0]?.networks ?? 0), arms };
    } catch (e) {
      saveLab = { from: saveLabFrom, error: (e as Error).message.replace(/\s+/g, " ").trim() };
    }
  }

  let nightJar: Raw["nightJar"] = null;
  if (nightJarFrom !== null) {
    // The Night Jar, in four statements. The table jars is missing until its migration is
    // applied, and that must not take the page with it: the statement that reads the mechanism
    // runs first, and when one fails the block says it is not yet readable, with the error.
    // Two rules hold in all three (notes (d) and (e) on NIGHT_JAR_PLAN). The players created
    // on a flagged network-day are left out (`unflagged`): the jar is not shown on a computer
    // that forgets the lab until the lab is saved. And a later day counts only when the
    // server's clock agrees: its last event came NIGHT_JAR_PLAN.laterHours hours or more after
    // day 0's first event, or after the jar was set. The device's date alone, which a child
    // can move, is not enough.
    const unflagged = `NOT ${flaggedSql(s)}`;
    try {
      // The mechanism, one row of counts as they are now (JarMechanism). `t`: the real
      // treatment players with a day of play since the first day; `big`: those of them whose
      // library holds JAR_MIN_LIBRARY elements or more, starters included, counting active
      // elements only, as the game and the jar's own check do. `j`: every jar of a real
      // treatment player, with whether it was opened, whether that was less than
      // NIGHT_JAR_PLAN.tripwireHours hours after it was set (`early`: no value for a jar that
      // is still growing, which the count's "opened AND early" leaves out), whether its owner
      // combined on a later local day than the planting, by the rule above, and whether the
      // same player planted again after it (a later seq: a jar must be opened before the next
      // is planted). `o`: the players with an opened jar. Every count is of rows grouped
      // beforehand, never count(DISTINCT). `decided_later` and `decided_later_opened` are the
      // same two counts over the jars set from NIGHT_JAR_PLAN.decidedFrom: the January bar.
      const [m] = await query<
        Record<"eligible" | "planted" | "jars_set" | "jars_opened" | "opened_early" | "later" | "later_opened" | "decided_later" | "decided_later_opened" | "openers" | "again" | "off", number | null>
      >(
        `WITH t AS (
           SELECT p.id
             FROM ${s}.player_days d JOIN ${s}.players p ON p.id = d.player_id
            WHERE d.day >= $2::DATE AND ${real} AND ${NIGHT_JAR_ARM} = 'treatment' AND ${unflagged}
            GROUP BY p.id
         ), big AS (
           SELECT t.id
             FROM t JOIN ${s}.discoveries v ON v.player_id = t.id JOIN ${s}.elements e ON e.id = v.element_id AND e.status = 'active'
            GROUP BY t.id HAVING count(*) >= ${JAR_MIN_LIBRARY}
         ), j AS (
           SELECT r.player_id, r.set_day, r.opened_at IS NOT NULL AS opened,
                  r.opened_at < r.set_at + INTERVAL '${NIGHT_JAR_PLAN.tripwireHours} hours' AS early,
                  EXISTS (SELECT 1 FROM ${s}.player_days x WHERE x.player_id = r.player_id AND x.combines > 0 AND x.day > r.set_day
                             AND x.last_at >= r.set_at + INTERVAL '${NIGHT_JAR_PLAN.laterHours} hours') AS later,
                  EXISTS (SELECT 1 FROM ${s}.jars n WHERE n.player_id = r.player_id AND n.seq > r.seq) AS again
             FROM ${s}.jars r JOIN ${s}.players p ON p.id = r.player_id
            WHERE ${real} AND ${NIGHT_JAR_ARM} = 'treatment' AND ${unflagged}
         ), o AS (
           SELECT player_id, bool_or(again) AS again FROM j WHERE opened GROUP BY 1
         )
         SELECT m.eligible::INT4 AS eligible, m.planted::INT4 AS planted, m.jars_set::INT4 AS jars_set, m.jars_opened::INT4 AS jars_opened,
                m.opened_early::INT4 AS opened_early, m.later::INT4 AS later, m.later_opened::INT4 AS later_opened,
                m.decided_later::INT4 AS decided_later, m.decided_later_opened::INT4 AS decided_later_opened, m.openers::INT4 AS openers,
                m.again::INT4 AS again, m.off::INT4 AS off
           FROM (SELECT
               (SELECT count(*) FROM big) AS eligible,
               (SELECT count(*) FROM big WHERE EXISTS (SELECT 1 FROM j WHERE j.player_id = big.id)) AS planted,
               (SELECT count(*) FROM j) AS jars_set,
               (SELECT count(*) FROM j WHERE opened) AS jars_opened,
               (SELECT count(*) FROM j WHERE opened AND early) AS opened_early,
               (SELECT count(*) FROM j WHERE later) AS later,
               (SELECT count(*) FROM j WHERE later AND opened) AS later_opened,
               (SELECT count(*) FROM j WHERE later AND set_day >= '${NIGHT_JAR_PLAN.decidedFrom}'::DATE) AS decided_later,
               (SELECT count(*) FROM j WHERE later AND opened AND set_day >= '${NIGHT_JAR_PLAN.decidedFrom}'::DATE) AS decided_later_opened,
               (SELECT count(*) FROM o) AS openers,
               (SELECT count(*) FROM o WHERE again) AS again,
               (SELECT count(*) FROM ${s}.meta WHERE key = 'jar:off') AS off) AS m`,
        [internal, nightJarFrom],
      );
      const span = [internal, nightJarFrom, through];
      // The real new players whose day 0 is in the span and who combined on it (the cohort rule
      // above), those created on a flagged network-day aside, each with that day's first event
      // and its discoveries by combining, counted as the day-0 query of never empty-handed
      // counts them: what the jar gives has source 'jar' and is left out.
      const activated = `c AS (
           SELECT p.id, ${NIGHT_JAR_ARM} AS arm, ${NEVER_EMPTY_ARM} AS neh, min(d.day) AS day0
             FROM ${s}.players p JOIN ${s}.player_days d ON d.player_id = p.id
            WHERE p.legacy_user_id IS NULL AND ${real} AND ${unflagged}
            GROUP BY p.id, p.public_id, p.created_at
           HAVING min(d.day) >= $2::DATE AND min(d.day) <= $3::DATE AND p.created_at >= min(d.day)::TIMESTAMPTZ - INTERVAL '2 days'
         ), a AS (
           SELECT c.id, c.arm, c.neh, c.day0, d0.first_at, count(v.element_id)::FLOAT8 AS found
             FROM c JOIN ${s}.player_days d0 ON d0.player_id = c.id AND d0.day = c.day0
             LEFT JOIN ${s}.discoveries v ON v.player_id = c.id AND v.source = 'combine'
                  AND v.discovered_at >= d0.first_at - INTERVAL '2 minutes' AND v.discovered_at <= d0.last_at + INTERVAL '2 minutes'
            WHERE d0.combines > 0 AND d0.first_at IS NOT NULL
            GROUP BY c.id, c.arm, c.neh, c.day0, d0.first_at
         )`;
      // The cohort: those of them with NIGHT_JAR_PLAN.cohortFound discoveries or more, counted
      // by first day, arm of the jar and arm of never empty-handed (JarCohortCell). `later` is
      // a day after day 0 with a combine, within 7 days, whose last event came
      // NIGHT_JAR_PLAN.laterHours hours or more after day 0's first event (the rule above, for
      // both arms alike); `planted` a jar planted on day 0.
      // The arm of never empty-handed is here for note (b) on NIGHT_JAR_PLAN alone: when that
      // experiment is removed, `neh` goes from these statements and from `decided` in build.
      const cohort = await query<{ day0: string; arm: string; never_empty: string; players: number; later: number; planted: number }>(
        `WITH ${activated}, k AS (
           SELECT a.day0, a.arm, a.neh,
                  EXISTS (SELECT 1 FROM ${s}.player_days x WHERE x.player_id = a.id AND x.combines > 0 AND x.day > a.day0 AND x.day <= a.day0 + 7
                             AND x.last_at >= a.first_at + INTERVAL '${NIGHT_JAR_PLAN.laterHours} hours') AS later,
                  EXISTS (SELECT 1 FROM ${s}.jars r WHERE r.player_id = a.id AND r.set_day = a.day0) AS planted
             FROM a WHERE a.found >= ${NIGHT_JAR_PLAN.cohortFound}
         )
         SELECT day0::STRING AS day0, arm, neh AS never_empty, count(*)::INT4 AS players, count(*) FILTER (WHERE later)::INT4 AS later, count(*) FILTER (WHERE planted)::INT4 AS planted
           FROM k GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
        span,
      );
      // The harm screen, in a SELECT of its own: one row per arm of the jar, every activated
      // new player of the span whatever they found (the same players the cohort starts from,
      // so without those of a flagged network-day), with the median of those discoveries.
      const day0 = await query<JarDay0>(
        `WITH ${activated}
         SELECT arm, count(*)::INT4 AS players, percentile_cont(0.5) WITHIN GROUP (ORDER BY found) AS found_median
           FROM a GROUP BY 1 ORDER BY 1`,
        span,
      );
      // The cohort again, by the covariates of the rule (JarCovariateCell), for the adjusted
      // difference: the cohort's players and later days, a cell for each first day, arm of the
      // jar, device class, school hours, source class and creation network. The network leaves
      // the statement only as a number that holds within this run (`net`, by dense_rank), never
      // its hash; a player with no network is a network of their own. US school hours are
      // NIGHT_JAR_PLAN.schoolHoursUtc by the server's clock of day 0's first event.
      const [h0, h1] = NIGHT_JAR_PLAN.schoolHoursUtc;
      const covariates = await query<{ day0: string; arm: string; device: string; school_hours: boolean; source: string; net: number; players: number; later: number }>(
        `WITH ${activated}, k AS (
           SELECT a.day0, a.arm, ${DEVICE_CLASS_SQL} AS device,
                  extract(hour FROM a.first_at AT TIME ZONE 'UTC') >= ${h0} AND extract(hour FROM a.first_at AT TIME ZONE 'UTC') < ${h1} AS school_hours,
                  ${SOURCE_CLASS_SQL} AS source,
                  dense_rank() OVER (ORDER BY coalesce(p.created_ip_hash, p.id::STRING)) AS net,
                  EXISTS (SELECT 1 FROM ${s}.player_days x WHERE x.player_id = a.id AND x.combines > 0 AND x.day > a.day0 AND x.day <= a.day0 + 7
                             AND x.last_at >= a.first_at + INTERVAL '${NIGHT_JAR_PLAN.laterHours} hours') AS later
             FROM a JOIN ${s}.players p ON p.id = a.id WHERE a.found >= ${NIGHT_JAR_PLAN.cohortFound}
         )
         SELECT day0::STRING AS day0, arm, device, school_hours, source, net::INT4 AS net, count(*)::INT4 AS players, count(*) FILTER (WHERE later)::INT4 AS later
           FROM k GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY 1, 2, 3, 4, 5, 6`,
        span,
      );
      nightJar = {
        from: nightJarFrom,
        mechanism: {
          eligible: Number(m?.eligible ?? 0),
          planted: Number(m?.planted ?? 0),
          set: Number(m?.jars_set ?? 0),
          opened: Number(m?.jars_opened ?? 0),
          openedEarly: Number(m?.opened_early ?? 0),
          later: Number(m?.later ?? 0),
          laterOpened: Number(m?.later_opened ?? 0),
          decidedLater: Number(m?.decided_later ?? 0),
          decidedLaterOpened: Number(m?.decided_later_opened ?? 0),
          openers: Number(m?.openers ?? 0),
          again: Number(m?.again ?? 0),
          off: Number(m?.off ?? 0) > 0,
        },
        cohort: cohort.map((r) => ({ day0: r.day0, arm: r.arm, neverEmpty: r.never_empty, players: Number(r.players), later: Number(r.later), planted: Number(r.planted) })),
        day0: day0.map((r) => ({ arm: r.arm, players: Number(r.players), found_median: r.found_median === null ? null : Number(r.found_median) })),
        covariates: covariates.map((r) => ({
          day0: r.day0,
          arm: r.arm,
          device: r.device,
          schoolHours: r.school_hours === true,
          source: r.source,
          net: Number(r.net),
          players: Number(r.players),
          later: Number(r.later),
        })),
      };
    } catch (e) {
      nightJar = { from: nightJarFrom, error: (e as Error).message.replace(/\s+/g, " ").trim() };
    }
  }
  return { cohort, activity, mixing, schools, counters: counters.map((r) => ({ key: r.key, count: Number(r.count) })), recipes, worldFirsts, artPlayers, reports, switches, keyLabs, neverEmpty, saveLab, nightJar, dataChecks };
}

/**
 * "Keep", in three statements of its own (Raw.keep). The first: the real new players on a
 * Chromebook (the cohort rule of collect) whose day 0 is in the span and who combined on it, those created on a
 * flagged network-day aside (the server offers them nothing in either arm), by the arm of
 * KEEP_DOOR's digit, with how many made KEEP_PLAN.cardFound discoveries by combining on day 0,
 * counted as the jar's day-0 query counts them. The second (`cohort`): the same new players on
 * any device, by first day, arm and arm of the Night Jar, with how many combined on a day after
 * day 0, within 7 days of it. The third (`returns`): the complete local days after day 0 on which
 * the first statement's players have a row, and those whose first load came by the card's
 * bookmark (player_days.entry, the day's first), before and from KEEP_PLAN.decidedFrom. Null
 * while `from` is; when a statement fails (forgetful_nets missing, a timeout) the line says what
 * is not yet readable, with the error. The second and third fail alone: the first read, the
 * counters and their early stop stay on the page.
 */
export async function collectKeep(db: pg.PoolClient, s: string, internal: string[], through: string, from: string | null = KEEP_DOOR_FROM): Promise<Raw["keep"]> {
  if (from === null) return null;
  const real = "coalesce(p.acq_ua_class, '') <> 'bot' AND p.switched_away_at IS NULL AND NOT (p.public_id::STRING = ANY($1::STRING[]))";
  // The new players of the span, on `device` alone when it is given.
  const firstDays = (device = "") => `c AS (
         SELECT p.id, ${KEEP_ARM} AS arm, ${NIGHT_JAR_ARM} AS jar, min(d.day) AS day0
           FROM ${s}.players p JOIN ${s}.player_days d ON d.player_id = p.id
          WHERE p.legacy_user_id IS NULL AND ${real}${device && ` AND p.acq_ua_class = '${device}'`} AND NOT ${flaggedSql(s)}
          GROUP BY p.id, p.public_id, p.created_at
         HAVING min(d.day) >= $2::DATE AND min(d.day) <= $3::DATE AND p.created_at >= min(d.day)::TIMESTAMPTZ - INTERVAL '2 days'
       )`;
  const span = [internal, from, through];
  const why = (e: unknown) => (e as Error).message.replace(/\s+/g, " ").trim();
  let arms: { arm: string; players: number; reached: number }[];
  try {
    const { rows } = await db.query<{ arm: string; players: number; reached: number }>(
      `WITH ${firstDays("chromeos")}, a AS (
         SELECT c.id, c.arm, count(v.element_id) AS found
           FROM c JOIN ${s}.player_days d0 ON d0.player_id = c.id AND d0.day = c.day0
           LEFT JOIN ${s}.discoveries v ON v.player_id = c.id AND v.source = 'combine'
                AND v.discovered_at >= d0.first_at - INTERVAL '2 minutes' AND v.discovered_at <= d0.last_at + INTERVAL '2 minutes'
          WHERE d0.combines > 0 AND d0.first_at IS NOT NULL
          GROUP BY c.id, c.arm
       )
       SELECT arm, count(*)::INT4 AS players, count(*) FILTER (WHERE found >= ${KEEP_PLAN.cardFound})::INT4 AS reached
         FROM a GROUP BY 1 ORDER BY 1`,
      span,
    );
    arms = rows.map((r) => ({ arm: r.arm, players: Number(r.players), reached: Number(r.reached) }));
  } catch (e) {
    return { from, error: why(e) };
  }
  const read: Exclude<NonNullable<Raw["keep"]>, { error: string }> = { from, arms };
  try {
    const { rows } = await db.query<KeepCohortCell>(
      `WITH ${firstDays()}, k AS (
         SELECT c.day0, c.arm, c.jar,
                EXISTS (SELECT 1 FROM ${s}.player_days x WHERE x.player_id = c.id AND x.combines > 0 AND x.day > c.day0 AND x.day <= c.day0 + 7) AS later
           FROM c JOIN ${s}.player_days d0 ON d0.player_id = c.id AND d0.day = c.day0
          WHERE d0.combines > 0
       )
       SELECT day0::STRING AS day0, arm, jar, count(*)::INT4 AS players, count(*) FILTER (WHERE later)::INT4 AS later
         FROM k GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
      span,
    );
    read.cohort = rows.map((r) => ({ day0: r.day0, arm: r.arm, jar: r.jar, players: Number(r.players), later: Number(r.later) }));
  } catch (e) {
    read.cohortError = why(e);
  }
  try {
    const { rows } = await db.query<{ arm: string; school: boolean; days: number; kept: number }>(
      `WITH ${firstDays("chromeos")}
       SELECT c.arm, x.day >= '${KEEP_PLAN.decidedFrom}'::DATE AS school, count(*)::INT4 AS days, count(*) FILTER (WHERE x.entry = 'kept')::INT4 AS kept
         FROM c JOIN ${s}.player_days d0 ON d0.player_id = c.id AND d0.day = c.day0 AND d0.combines > 0
         JOIN ${s}.player_days x ON x.player_id = c.id AND x.day > c.day0 AND x.day <= $3::DATE
        GROUP BY 1, 2 ORDER BY 1, 2`,
      span,
    );
    read.returns = rows.map((r) => ({ arm: r.arm, school: r.school === true, days: Number(r.days), kept: Number(r.kept) }));
  } catch (e) {
    read.returnsError = why(e);
  }
  return read;
}

/**
 * The Ask, in one statement of its own (Raw.ask): the real players (the cohort rule of collect)
 * who are over the Ask's bar now (ASK_MIN in server/game/feedback.ts: player_days rows, their
 * active seconds and discoveries beyond the starters), by the arm of ASK's digit, with how many
 * of them have a row of feedback already. The bar is applied as the server applies it, so the
 * owner can tune it from the counts. Null while `from` is; when the statement fails (feedback
 * missing before migration 0018, a timeout) the line says so, with the error.
 */
export async function collectAsk(db: pg.PoolClient, s: string, internal: string[], from: string | null = ASK_FROM): Promise<Raw["ask"]> {
  if (from === null) return null;
  const real = "coalesce(p.acq_ua_class, '') <> 'bot' AND p.switched_away_at IS NULL AND NOT (p.public_id::STRING = ANY($1::STRING[]))";
  try {
    const { rows } = await db.query<{ arm: string; eligible: number; asked: number }>(
      `WITH d AS (
         SELECT player_id FROM ${s}.player_days GROUP BY player_id
         HAVING count(*) >= ${ASK_MIN.days} AND sum(active_secs) >= ${ASK_MIN.activeSecs}
       ), f AS (
         SELECT d.player_id FROM d JOIN ${s}.discoveries x ON x.player_id = d.player_id AND x.source <> 'starter'
          GROUP BY d.player_id HAVING count(*) >= ${ASK_MIN.discoveries}
       )
       SELECT ${ASK_ARM} AS arm, count(*)::INT4 AS eligible,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ${s}.feedback fb WHERE fb.player_id = p.id))::INT4 AS asked
         FROM f JOIN ${s}.players p ON p.id = f.player_id
        WHERE ${real}
        GROUP BY 1 ORDER BY 1`,
      [internal],
    );
    return { from, arms: rows.filter((r) => r.arm !== null).map((r) => ({ arm: r.arm, eligible: Number(r.eligible), asked: Number(r.asked) })) };
  } catch (e) {
    return { from, error: (e as Error).message.replace(/\s+/g, " ").trim() };
  }
}

/** GA4, one request of three reports per day: combining users, users with a real error, users by limit. */
async function gaDays(days: readonly string[]): Promise<GaDay[]> {
  const post = await googleClient();
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${process.env.GA4_PROPERTY_ID}:batchRunReports`;
  const metrics = [{ name: "totalUsers" }, { name: "eventCount" }];
  const event = (name: string) => ({ filter: { fieldName: "eventName", stringFilter: { value: name } } });
  const notFizzled = { notExpression: { filter: { fieldName: "customEvent:code", stringFilter: { value: "fizzled" } } } };
  const out: GaDay[] = [];
  for (const day of days) {
    const dateRanges = [{ startDate: day, endDate: day }];
    const r = await post(url, {
      requests: [
        { dateRanges, metrics, dimensionFilter: event("combine") },
        { dateRanges, metrics, dimensionFilter: { andGroup: { expressions: [event("combine_failed"), notFizzled] } } },
        { dateRanges, dimensions: [{ name: "customEvent:limit" }], metrics, dimensionFilter: event("combine_failed") },
      ],
    });
    if (r.error) throw new Error(r.error);
    out.push(gaDay(day, (r.reports ?? []) as GaReport[]));
  }
  return out;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { schema: { type: "string" }, json: { type: "string" }, weeks: { type: "string" } } });
  const weeks = Number(values.weeks ?? 4);
  if (!Number.isInteger(weeks) || weeks < 4) throw new Error("--weeks takes a whole number of reference weeks, 4 or more");
  const s = resolveSchema(values.schema);
  const nowMs = Date.now();
  const internal = (process.env.ANALYTICS_INTERNAL_PLAYERS ?? "").split(",").map((x) => x.trim()).filter(Boolean);

  const pool = createPool(1);
  const db = await pool.connect();
  let fromDb: Awaited<ReturnType<typeof collect>>;
  let places: Awaited<ReturnType<typeof placesReport>>;
  try {
    await db.query("SET default_transaction_read_only = on");
    await db.query("SET TIME ZONE 'UTC'"); // created_at::DATE is then a UTC day, as the counters are
    fromDb = {
      ...(await collect(db, s, internal, lastLocalDay(nowMs))),
      keep: await collectKeep(db, s, internal, lastLocalDay(nowMs)),
      ask: await collectAsk(db, s, internal),
    };
    places = await placesReport(db, s, internal, lastLocalDay(nowMs), isSchoolDay); // scripts/analytics/places.ts
  } finally {
    db.release();
    await pool.end();
  }

  let ga: GaDay[] | null = null;
  let gaNote: string | null = "No Google key, so the two GA rows are left out.";
  if (hasGoogleKey() && process.env.GA4_PROPERTY_ID) {
    try {
      ga = await gaDays(reportDays(nowMs));
      gaNote = null;
    } catch (e) {
      gaNote = `GA did not answer (${(e as Error).message.trim()}), so its two rows are left out.`;
    }
  }

  const checkin = build({ ...fromDb, ga, gaNote }, nowMs, { weeks, imageCap: env.imageDailyCap, openaiDailyUsd: env.openaiDailyUsd });
  console.log(render(checkin));
  console.log(["", ...placesLines(places)].join("\n"));
  if (values.json) {
    const file = path.resolve(values.json);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ schema: s, internal_players_excluded: internal.length, ...checkin, places }, null, 1));
    console.log(`\nwrote ${file}`);
  }
}

if (isMain(import.meta.url)) runMain(main);
