import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { HEDGE_AFTER_MS } from "../../server/ai/llm.ts";
import { LLM_CALL_USD } from "../../server/env.ts";
import { ASK, AVOID_DRAW, KEEP_DOOR, NEVER_EMPTY, NIGHT_JAR, SAVE_LAB, armOf, variantOf } from "../../server/game/arm.ts";
import { ASK_ARMS } from "../../src/shared/api.ts";
import { FALLBACK_DAILY_MAX as SERVER_FALLBACK_DAILY_MAX } from "../../server/game/combine.ts";
import { FALLBACK_CALL_WEIGHT as SERVER_FALLBACK_CALL_WEIGHT, FALLBACK_COUNTED_FROM, imageCapToday } from "../../server/ratelimit.ts";
import {
  addDays,
  adjustedGap,
  ASK_FROM,
  type ArmDay0,
  armDifference,
  type ArmYield,
  billingPeriod,
  dataChecksLine,
  build,
  type CohortCell,
  cohortStats,
  collect,
  collectAsk,
  collectKeep,
  FALLBACK_AFTER_S,
  FALLBACK_BUDGETED_FROM,
  FALLBACK_CALL_USD,
  FALLBACK_CALL_WEIGHT,
  FALLBACK_DAILY_MAX,
  FALLBACK_FROM,
  fallbackMaxOn,
  followUpSchoolDays,
  gaDay,
  isSchoolDay,
  jarArms,
  KEEP_DOOR_FROM,
  type JarCohortCell,
  type JarCovariateCell,
  type JarDay0,
  type JarMechanism,
  lastLocalDay,
  lastSchoolDays,
  llmDay,
  median,
  olsArm,
  NEVER_EMPTY_FROM,
  NEVER_EMPTY_REVERSAL,
  NEVER_EMPTY_TO,
  NIGHT_JAR_FROM,
  outside,
  parseDayCounter,
  planWeeks,
  quietDays,
  type Raw,
  render,
  reportDays,
  SAVE_LAB_FROM,
  type KeepCohortCell,
  type SaveLabArm,
  schoolDays,
  schoolDaysLeft,
  shareOfArm,
  variantSql,
  weekOf,
} from "./checkin.ts";

/** The rows of the table counters that the server's own image cap read finds (imageCapToday); the one test that asks it sets them. */
const serverDb = vi.hoisted(() => ({ counters: [] as { key: string; count: string }[] }));
// The server's `q` answers that one statement from those rows: the rows of the keys it names.
// The check-in reads through a client it is handed, and the tests hand it a fake one, so
// nothing in this file reaches a database.
vi.mock("../../server/db.ts", async (orig) => ({
  ...(await orig<typeof import("../../server/db.ts")>()),
  q: async (_sql: string, params: unknown[] = []) => serverDb.counters.filter((row) => (params[0] as string[]).includes(row.key)),
}));

const DAY = 86_400_000;
const at = (iso: string) => Date.parse(iso);
/** Whether never empty-handed ships switched on, read before any test sets the flag. */
const SHIPPED_ON = NEVER_EMPTY.enabled;
/** The same for not saved. */
const SAVE_SHIPPED_ON = SAVE_LAB.enabled;
/** The same for the Night Jar. */
const JAR_SHIPPED_ON = NIGHT_JAR.enabled;

describe("days and weeks", () => {
  it("labels school days: weekdays outside the listed closures", () => {
    const school = ["2026-11-11", "2026-11-24", "2027-01-04", "2027-02-16"];
    const closed = ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-12-21", "2027-01-01", "2027-01-18", "2027-02-15"];
    expect(school.filter(isSchoolDay)).toEqual(school);
    expect(closed.filter(isSchoolDay)).toEqual([]);
    expect(schoolDays("2026-11-23")).toEqual(["2026-11-23", "2026-11-24"]);
    expect(schoolDays("2026-12-28")).toEqual([]);
    expect(lastSchoolDays("2026-11-30", 3)).toEqual(["2026-11-23", "2026-11-24", "2026-11-30"]);
    expect(lastSchoolDays("2026-11-10", 5)).toEqual(["2026-11-09", "2026-11-10"]); // nothing before the first local day
  });

  it("runs Netlify's billing period from the 26th to the 25th", () => {
    expect(billingPeriod("2026-12-05")).toEqual({ from: "2026-11-26", to: "2026-12-25" });
    expect(billingPeriod("2026-12-25")).toEqual({ from: "2026-11-26", to: "2026-12-25" });
    expect(billingPeriod("2026-12-26")).toEqual({ from: "2026-12-26", to: "2027-01-25" });
    expect(billingPeriod("2027-01-05")).toEqual({ from: "2026-12-26", to: "2027-01-25" });
    expect(billingPeriod("2027-02-26")).toEqual({ from: "2027-02-26", to: "2027-03-25" });
  });

  it("starts weeks on Monday", () => {
    expect(weekOf("2026-11-22")).toBe("2026-11-16");
    expect(weekOf("2026-11-16")).toBe("2026-11-16");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("counts a local day as over once every time zone has left it", () => {
    expect(lastLocalDay(at("2026-12-02T01:44:00Z"))).toBe("2026-11-30");
    expect(lastLocalDay(at("2026-12-02T12:00:00Z"))).toBe("2026-12-01");
    expect(reportDays(at("2026-12-02T01:44:00Z"))).toEqual(["2026-11-20", "2026-11-23", "2026-11-24", "2026-11-30", "2026-12-01"]);
  });

  it("picks the latest complete week, full school weeks as its reference and the week in progress", () => {
    expect(planWeeks("2026-11-30", 4)).toEqual({ reference: ["2026-11-09", "2026-11-16"], current: "2026-11-23", so_far: "2026-11-30" });
    expect(planWeeks("2026-11-29", 4)).toEqual({ reference: ["2026-11-09", "2026-11-16"], current: "2026-11-23", so_far: null });
    expect(planWeeks("2026-11-12", 4)).toEqual({ reference: [], current: null, so_far: "2026-11-09" });
    // Over the winter break the last school week stays the latest; Thanksgiving week is never a reference.
    expect(planWeeks("2027-01-03", 4)).toEqual({ reference: ["2026-11-09", "2026-11-16", "2026-11-30", "2026-12-07"], current: "2026-12-14", so_far: null });
    // Martin Luther King Jr. Day: the week in progress starts on its Tuesday. The first week back
    // after the winter break runs low and is never a reference week, though it is a full one.
    expect(planWeeks("2027-01-18", 2)).toEqual({ reference: ["2026-12-07", "2026-12-14"], current: "2027-01-11", so_far: null });
    expect(planWeeks("2027-01-20", 2)).toEqual({ reference: ["2026-12-07", "2026-12-14"], current: "2027-01-11", so_far: "2027-01-18" });
    expect(planWeeks("2027-01-10", 4)).toMatchObject({ reference: ["2026-11-16", "2026-11-30", "2026-12-07", "2026-12-14"], current: "2027-01-04" });
    // The re-baseline of 01-30 reads 01-11 and 01-25 (the MLK week has four school days).
    expect(planWeeks("2027-01-31", 4).reference).toEqual(["2026-11-30", "2026-12-07", "2026-12-14", "2027-01-11"]);
  });
});

describe("arithmetic", () => {
  it("takes medians and tests ranges", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(outside(1, { max: 1 })).toBe(false);
    expect(outside(1.1, { max: 1 })).toBe(true);
    expect(outside(20.9, { min: 21, max: 35 })).toBe(true);
    expect(outside(35, { min: 21, max: 35 })).toBe(false);
  });

  it("counts a return only for cohorts whose window is over", () => {
    const cell = (day0: string, n: number, activated: number, ret7: number): CohortCell => ({ day0, ref: "google", device: "chromeos", n, activated, ret7 });
    const cells = [cell("2026-11-09", 100, 80, 30), cell("2026-11-20", 50, 30, 10), cell("2026-11-24", 50, 40, 5)];
    expect(cohortStats(cells, "2026-11-30")).toEqual({
      new_players: 200,
      activated: 150,
      activated_pct: 75,
      any7_n: 150, // 11-24 + 7 is after 11-30
      any7_y: 40,
      any7_pct: 26.7,
      any7_complete: false,
    });
    expect(cohortStats(cells.slice(0, 2), "2026-11-27")).toMatchObject({ any7_n: 150, any7_y: 40, any7_complete: true });
    expect(cohortStats([], "2026-11-30")).toMatchObject({ new_players: 0, activated_pct: null, any7_pct: null, any7_complete: false });
  });

  it("flags school days far below the school days around them", () => {
    const days = ["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-30"].map((day, i) => ({ day, active: i === 4 ? 145 : 300 + 10 * i }));
    expect(quietDays(days)).toEqual([{ day: "2026-11-24", active: 145, around: 330 }]); // median of 320, 330, 350
    expect(quietDays([{ day: "2026-11-09", active: 100 }, { day: "2026-11-10", active: 10 }])).toEqual([]); // one neighbour is not enough
  });

  it("reads daily counters and skips everything else", () => {
    expect(parseDayCounter("stat:denied:llm.player:20789")).toEqual({ kind: "stat", name: "denied:llm.player", day: "2026-12-02" });
    expect(parseDayCounter("stat:llm:fail:timeout:20789")).toEqual({ kind: "stat", name: "llm:fail:timeout", day: "2026-12-02" });
    expect(parseDayCounter("rl:budget.llm:all:20789")).toEqual({ kind: "budget", name: "llm", day: "2026-12-02" });
    expect(parseDayCounter("rl:budget.image.month:all:692")).toBeNull(); // a 30-day window, not a day
    expect(parseDayCounter("rl:llm.player:123:20789")).toBeNull();
    expect(parseDayCounter("stat:nope")).toBeNull();
  });

  it("derives failed model calls until the counters cover a whole day", () => {
    expect(llmDay("2026-12-01", 44_598, 41_844, 971, new Map(), false)).toMatchObject({ failed: 1_783, failed_pct: 4, source: "derived" });
    expect(llmDay("2026-12-01", 100, 120, 0, new Map(), false)).toMatchObject({ failed: 0, failed_pct: 0 });
    const counters = new Map([["fail:timeout", 120], ["fail:late_invalid", 30], ["hedged", 600], ["hedge_won", 300], ["late", 360], ["retried", 5]]);
    expect(llmDay("2026-12-04", 10_000, 9_700, 250, counters, true)).toEqual({
      day: "2026-12-04",
      calls: 10_000,
      new_recipes: 9_700,
      fizzles: 250,
      failed: 150,
      failed_pct: 1.5,
      source: "counters",
      hedged: 600,
      hedge_won: 300,
      late: 360,
      // Counted from the 2026-12-15 deploy: a day without it reads 0.
      corrected: 0,
    });
    expect(llmDay("2026-12-04", 10_000, 9_700, 250, counters, false)).toMatchObject({ failed: 50, source: "derived" });
    // The third call and the uncached answers were counted on 2026-12-15 alone: a day of the
    // model call has no field for them.
    const later = new Map([...counters, ["third", 40], ["third_won", 10], ["corrected", 700], ["uncached", 400]]);
    const day = llmDay("2026-12-15", 10_000, 9_700, 250, later, true);
    expect(day).toMatchObject({ failed: 150, hedged: 600, hedge_won: 300, late: 360, corrected: 700 });
    expect(Object.keys(day)).toEqual(["day", "calls", "new_recipes", "fizzles", "failed", "failed_pct", "source", "hedged", "hedge_won", "late", "corrected"]);
  });

  it("reads a GA day from its three reports", () => {
    const report = (dims: string[], rows: (string | number)[][]) => ({
      dimensionHeaders: dims.map((name) => ({ name })),
      metricHeaders: [{ name: "totalUsers" }, { name: "eventCount" }],
      rows: rows.map((r) => ({ dimensionValues: r.slice(0, dims.length).map((v) => ({ value: String(v) })), metricValues: r.slice(dims.length).map((v) => ({ value: String(v) })) })),
    });
    const limits = report(["customEvent:limit"], [["platform", 58, 1197], ["llm.player", 11, 80], ["(not set)", 120, 900]]);
    expect(gaDay("2026-12-01", [report([], [[286, 50_000]]), report([], [[161, 2_959]]), limits])).toEqual({
      day: "2026-12-01",
      combining_users: 286,
      error_users: 161,
      error_events: 2_959,
      limits: [{ limit: "platform", users: 58, events: 1_197 }, { limit: "llm.player", users: 11, events: 80 }],
    });
    expect(gaDay("2026-12-06", [{}, {}, {}])).toEqual({ day: "2026-12-06", combining_users: 0, error_users: 0, error_events: 0, limits: [] });
  });
});

describe("the page", () => {
  // Wednesday 2026-12-09, 15:00 UTC: local days are complete through Tuesday 12-08.
  const now = at("2026-12-09T15:00:00Z");
  const index = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY;
  const activeOn = (day: string) => (day === "2026-11-18" ? 40 : day < "2026-11-16" ? 100 : day < "2026-11-23" ? 120 : day < "2026-11-30" ? 110 : day < "2026-12-07" ? 80 : 130);
  const returningOn = (day: string) => (day < "2026-11-16" ? 10 : day < "2026-11-30" ? 20 : day < "2026-12-07" ? 30 : 40);
  const cell = (day0: string, ref: string, device: string, n: number, activated: number, ret7: number): CohortCell => ({ day0, ref, device, n, activated, ret7 });
  const stat = (name: string, day: string, count: number) => ({ key: `stat:${name}:${index(day)}`, count });
  const budget = (name: string, day: string, count: number) => ({ key: `rl:budget.${name}:all:${index(day)}`, count });
  const firstWeek = lastSchoolDays("2026-12-04", 5); // 11-30..12-04
  const raw: Raw = {
    cohort: [
      cell("2026-11-09", "google", "chromeos", 200, 180, 60),
      cell("2026-11-09", "direct", "windows", 100, 70, 20),
      cell("2026-11-16", "google", "chromeos", 220, 190, 66),
      cell("2026-11-16", "direct", "windows", 110, 70, 22),
      cell("2026-11-30", "google", "chromeos", 150, 135, 30),
      cell("2026-11-30", "direct", "windows", 120, 60, 18),
      cell("2026-12-02", "google", "ipad", 50, 45, 5), // days 1-7 end 12-09: not over yet
      cell("2026-12-07", "google", "chromeos", 60, 54, 0),
      cell("2026-12-07", "direct", "windows", 20, 10, 0),
      cell("2026-12-09", "google", "chromeos", 99, 99, 0), // today: left out
    ],
    // One player in ten who loads does not mix.
    activity: lastSchoolDays("2026-12-08", 100).map((day) => ({ day, active: activeOn(day), returning: returningOn(day), mixing: 0.9 * activeOn(day), loads: 2 * activeOn(day), combines: 100 * activeOn(day) })),
    mixing: { through: "2026-12-08", wau: 300, mau28: 900, one_day: 600 },
    schools: [
      { week: "2026-11-09", schools: 5, players: 80 },
      { week: "2026-11-16", schools: 8, players: 120 },
      { week: "2026-11-30", schools: 3, players: 40 },
      { week: "2026-12-07", schools: 2, players: 25 }, // week in progress: not shown
    ],
    counters: [
      ...firstWeek.flatMap((day) => [budget("llm", day, 10_000), budget("image", day, 2_000), stat("fizzle:validation", day, 250)]),
      stat("llm:fail:timeout", "2026-12-03", 5), // the counters' first day: still derived
      stat("llm:fail:timeout", "2026-12-04", 120),
      stat("llm:fail:late_invalid", "2026-12-04", 30),
      budget("llm", "2026-12-07", 12_000),
      budget("image", "2026-12-07", 2_000),
      stat("llm:fail:timeout", "2026-12-07", 240),
      stat("llm:hedged", "2026-12-07", 600),
      stat("llm:hedge_won", "2026-12-07", 300),
      stat("llm:late", "2026-12-07", 360),
      stat("denied:llm.player", "2026-12-07", 40),
      stat("denied:budget.image", "2026-12-07", 500),
      budget("llm", "2026-12-08", 8_000),
      budget("image", "2026-12-08", 1_500),
      stat("llm:fail:http_5xx", "2026-12-08", 40),
      stat("llm:hedged", "2026-12-08", 200),
      stat("llm:hedge_won", "2026-12-08", 100),
      stat("llm:late", "2026-12-08", 40),
      stat("denied:llm.player.day", "2026-12-08", 90),
      { key: "rl:budget.image.month:all:692", count: 49_725 },
      { key: `rl:llm.player:770011:${index("2026-12-08")}`, count: 7 }, // a per-player key: never read
    ],
    recipes: firstWeek.map((day) => ({ day, n: 9_700 })),
    worldFirsts: [...firstWeek.map((day) => ({ day, n: 1_000, painted: 500 })), { day: "2026-12-07", n: 1_000, painted: 300 }, { day: "2026-12-08", n: 500, painted: 250 }],
    // 12-08: under 100 players met an unpainted tile, so its rate is shown and never marked.
    artPlayers: [...firstWeek.map((day) => ({ day, players: 400, given: 380 })), { day: "2026-12-07", players: 500, given: 440 }, { day: "2026-12-08", players: 90, given: 45 }],
    neverEmpty: null,
    reports: [
      { name: "Mud Pie", status: "active", reason: "inappropriate" },
      { name: "Mud Pie", status: "active", reason: "inappropriate" },
      { name: "Steam", status: "active", reason: "wrong" },
    ],
    switches: [],
    keyLabs: [],
    ga: [
      { day: "2026-12-02", combining_users: 200, error_users: 20, error_events: 60, limits: [] },
      { day: "2026-12-03", combining_users: 200, error_users: 30, error_events: 90, limits: [] },
      { day: "2026-12-04", combining_users: 200, error_users: 40, error_events: 120, limits: [] },
      { day: "2026-12-07", combining_users: 200, error_users: 80, error_events: 400, limits: [{ limit: "platform", users: 12, events: 300 }, { limit: "llm.player", users: 6, events: 30 }] },
      { day: "2026-12-08", combining_users: 200, error_users: 44, error_events: 150, limits: [{ limit: "llm.player.day", users: 1, events: 80 }] },
    ],
    gaNote: null,
  };
  const opts = { weeks: 4, imageCap: 2_000, openaiDailyUsd: 16.5 };
  const checkin = build(raw, now, opts);
  const lines = (page: string) => page.split("\n").map((l) => l.replace(/\s+/g, " ").trim());
  const empty: Raw = { cohort: [], activity: [], schools: [], counters: [], recipes: [], worldFirsts: [], artPlayers: [], reports: [], switches: [], keyLabs: [], neverEmpty: null, ga: null, gaNote: null };

  it("builds the weeks, the school days and the lines", () => {
    expect(checkin.plan).toEqual({ reference: ["2026-11-09", "2026-11-16"], current: "2026-11-30", so_far: "2026-12-07" });
    expect(checkin.weeks.map((w) => [w.week, w.school_days, w.school_days_done, w.complete])).toEqual([
      ["2026-11-09", 5, 5, true],
      ["2026-11-16", 5, 5, true],
      ["2026-11-23", 2, 2, true],
      ["2026-11-30", 5, 5, true],
      ["2026-12-07", 5, 2, false],
    ]);
    expect(checkin.weeks[3]).toMatchObject({ new_players: 320, activated: 240, google_share_pct: 75, any7_n: 270, any7_y: 48, any7_complete: false, schools: 3, llm_calls: 50_000, llm_failed: 350 });
    expect(checkin.weeks[4]).toMatchObject({ new_players: 80, schools: null, llm_calls: 20_000, llm_failed: 280, llm_failed_pct: 1.4 });
    // Row 8 adds up the players of the week's school days: 5 × 380 of 5 × 400, then 440 + 45 of 500 + 90.
    expect(checkin.weeks.slice(3).map((w) => [w.players_needing_art, w.players_given_art_pct])).toEqual([[2_000, 95], [590, 82.2]]);
    expect(checkin.weeks[0]).toMatchObject({ players_needing_art: 0, players_given_art_pct: null }); // before art had times
    expect(checkin.days.map((d) => [d.day.slice(5), d.players_needing_art, d.players_given_art_pct])).toEqual([
      ["12-02", 400, 95],
      ["12-03", 400, 95],
      ["12-04", 400, 95],
      ["12-07", 500, 88],
      ["12-08", 90, 50],
    ]);
    expect(checkin.art_players_by_day.at(-1)).toEqual({ day: "2026-12-08", players_needing_art: 90, players_given_art: 45, players_given_art_pct: 50 });
    // World-firsts painted within an hour stay in the data, off the page.
    expect(checkin.weeks.slice(3).map((w) => [w.world_firsts, w.painted_1h_pct])).toEqual([[5_000, 50], [1_500, 36.7]]);
    expect(checkin.art_by_day.at(-1)).toEqual({ day: "2026-12-08", world_firsts: 500, painted_1h: 250, painted_1h_pct: 50 });
    expect(checkin.days.at(-2)).toMatchObject({ world_firsts: 1_000, painted_1h_pct: 30 });
    expect(render(checkin)).not.toMatch(/world-first/i);
    expect(checkin.llm_by_day.map((x) => [x.day.slice(5), x.failed, x.source])).toEqual([
      ["11-30", 50, "derived"],
      ["12-01", 50, "derived"],
      ["12-02", 50, "derived"],
      ["12-03", 50, "derived"],
      ["12-04", 150, "counters"],
      ["12-07", 240, "counters"],
      ["12-08", 40, "counters"],
    ]);
    // From the counters' first day: days of the identical second call, so not a fallback window.
    expect(checkin.hedging).toEqual({ from: "2026-12-03", to: "2026-12-08", fallback: false, hedged_pct: 2, hedge_won_pct: 50, late_pct: 1, ceiling_days: [] });
    expect(checkin.denials).toEqual([
      { rule: "llm.player", events: 40, ga_users: 6 },
      { rule: "llm.player.day", events: 90, ga_users: 1 },
    ]);
    expect(checkin.cost).toMatchObject({ from: "2026-12-02", to: "2026-12-08", images: 9_500, model_calls: 50_000, total_usd: 55.35, per_30_days_usd: 237 });
    // The hedge calls of 12-07 and 12-08, days before the fallback model: at the price of a main call.
    expect(checkin.cost).toMatchObject({ uncounted_calls: 800, fallback_calls: 0, fallback_call_usd: 0.0005, uncounted_usd: 0.08 });
    // 11-26 to 12-08, then 8 school days left at the median of 12-02..12-08 (8,460, 8,460, 8,560,
    // 13,540, 13,390); the weekends had no calls and the winter break starts 12-21.
    expect(checkin.function_calls).toEqual({
      period_from: "2026-11-26",
      period_to: "2026-12-25",
      period_to_date: 69_330,
      per_school_day: 8_560,
      per_other_day: 0,
      projected: 137_810,
      monthly_allowance: 2_000_000,
      projected_pct: 6.9,
    });
    expect(checkin.cohorts_by_ref_class.find((r) => r.week === "2026-11-30" && r.ref === "direct")).toMatchObject({ new_players: 120, activated_pct: 50, any7_pct: 15 });
    expect(checkin.cohorts_by_device.filter((r) => r.week === "2026-11-30").map((r) => [r.device, r.new_players])).toEqual([["chromeos", 150], ["ipad", 50], ["windows", 120]]);
    expect(checkin.cohorts_by_day.at(-1)).toMatchObject({ day0: "2026-12-07", new_players: 80 });
    expect(Object.keys(checkin.stats).sort()).toEqual(["denied", "fizzle", "llm"]);
    expect(checkin.stats.denied).toEqual([
      { day: "2026-12-07", name: "denied:budget.image", n: 500 },
      { day: "2026-12-07", name: "denied:llm.player", n: 40 },
      { day: "2026-12-08", name: "denied:llm.player.day", n: 90 },
    ]);
    expect(checkin.budgets_by_day.at(-1)).toEqual({ day: "2026-12-08", llm: 8_000, image: 1_500 });
    // 12,000 model calls on the busiest day leave more than 2,000 images: no day's cap is lowered.
    expect(checkin.days.map((d) => d.image_cap)).toEqual(Array(5).fill(2_000));
    expect(checkin.cost).toMatchObject({ openai_daily_usd: 16.5, image_cap_lowered: null });
    expect([checkin.image_daily_cap, checkin.image_daily_floor]).toEqual([2_000, 500]);
    expect(checkin.image_cap_by_day.map((x) => x.day.slice(5))).toEqual(["11-30", "12-01", "12-02", "12-03", "12-04", "12-05", "12-06", "12-07", "12-08", "12-09"]);
    expect(checkin.image_cap_by_day.at(-1)).toEqual({ day: "2026-12-09", busiest_model_calls: 12_000, image_cap: 2_000 }); // today's cap is already fixed
    expect(JSON.stringify(checkin)).not.toContain("770011"); // the per-player counter key
  });

  it("prints one page and marks only what is outside its normal range", () => {
    expect(lines(render(checkin))).toEqual([
      "Infinite Alchemy check-in, 2026-12-09 15:00 UTC",
      "Local days are complete through Tue 12-08, UTC days through Tue 12-08.",
      '"!" is outside the normal range, "~" is still filling in, "-" is no data.',
      "",
      "Week of 11-09 11-16 11-30 12-07 Normal",
      "reference reference latest so far",
      "School days 5 5 5 2 of 5",
      "1 Players who loaded, per school day 100 120 80 ! 130 at least 83",
      "who mixed (1+ combine) 90 108 72 117", // no range of its own yet
      "2 New activated players 250 260 240 64 204 to 306",
      "all new players 300 330 320 80",
      "Google-referred share 72% 73% 75% 84%",
      "3 Day-0 activation, Google-referred 90% 86% 90% 90% 78% to 93%",
      "direct 70% 64% 50% ! 50% 57% to 76%",
      "4 Any return in days 1-7 26.7% 26.7% 17.8%~ ! - 21% to 35%",
      "5 Returning players per school day 10 20 30 40 at least 11",
      "6 Schools active (10+ combining) 5 8 3 ! - at least 4",
      "7 Failed model calls - - 0.7% 1.4% ! up to 1%",
      "8 Players given art (of those who met an unpainted tile) - - 95% 82% ! at least 90%",
      "",
      "School day (UTC) 12-02 12-03 12-04 12-07 12-08 Normal",
      "7 Model calls 10,000 10,000 10,000 12,000 8,000",
      "failed 0.5% 0.5% 1.5% ! 2.0% ! 0.5% up to 1%",
      "GA users with a real error 10% 15% 20% 40%~ ! 22%~ up to 35%",
      "GA platform-limited users 0 0 0 12~ ! 0~ up to 9",
      "8 Players given art (of those who met an unpainted tile) 95% 95% 95% 88% ! 50% at least 90%",
      "images used of 2,000 2,000 2,000 2,000 2,000 1,500",
      "",
      // By local day, as row 1: 90% of 80 and of 130 players who loaded.
      "Mixing players (1+ combine, local days): Wed 12-02 72, Thu 12-03 72, Fri 12-04 72, Mon 12-07 117, Tue 12-08 117; through Tue 12-08: WAU 300, MAU-28 900, 66.7% of whom mixed on one day only.",
      "Model hedging, 12-03 to 12-08: 2.0% of calls hedged, the hedge won 50% of those, 1.0% answered after 5 s.",
      "Server denials, 12-02 to 12-08 (users from GA, added up over the days): llm.player 40 events, 6 users; llm.player.day 90 events, 1 user. Art rules are in row 8.",
      "Element reports, last 7 days: 3, 2 marked inappropriate: Mud Pie.",
      "Cost, 12-02 to 12-08: 9,500 images at $0.0053 and 50,000 model calls at about $0.0001 come to $55.35, about $237 per 30 days, excluding sort scoring. Extra model calls: 800 (fallback calls from 12-16, which the image cap counts from 12-18; corrective retries from 12-15; hedges before), about $0.08.",
      "Function calls (database count): 69,330 this billing period (11-26 to 12-25) through 12-08, on course for about 0.14 million (7% of 2,000,000).",
      "Lab key, last 7 days: none yet.",
      "Your school today, last 7 days: none yet.",
      // The data of this page has no start day for any experiment; their blocks are tested below.
      SHIPPED_ON
        ? "Experiment: never empty-handed is switched on, but NEVER_EMPTY_FROM in scripts/analytics/checkin.ts is not set."
        : "Experiment: never empty-handed is built and switched off.",
      SAVE_SHIPPED_ON
        ? "Experiment: not saved is switched on, but SAVE_LAB_FROM in scripts/analytics/checkin.ts is not set."
        : "Experiment: not saved is built and switched off.",
      JAR_SHIPPED_ON
        ? "Experiment: night jar is switched on, but NIGHT_JAR_FROM in scripts/analytics/checkin.ts is not set."
        : "Experiment: night jar is built and switched off.",
      "",
      "Note: Wed 11-18 had 40 active players, 33% of the school days around it. If schools were closed, add it to CLOSURES in scripts/analytics/checkin.ts.",
      "Note: Failed model calls through 12-03 are derived: calls minus new recipes minus fizzles.",
    ]);
  });

  describe("the image cap under the OpenAI budget", () => {
    /** The two lines under row 8 of the school days. */
    const artLines = (page: string[]) => {
      const row8 = page.findLastIndex((l) => l.startsWith("8 Players given art"));
      return page.slice(row8 + 1, row8 + 3);
    };
    const costLine = (page: string[]) => page.find((l) => l.startsWith("Cost, "))!;
    /** What the extra model calls are, as the cost line says it. */
    const EXTRA = "(fallback calls from 12-16, which the image cap counts from 12-18; corrective retries from 12-15; hedges before)";
    const plain = `Cost, 12-02 to 12-08: 9,500 images at $0.0053 and 50,000 model calls at about $0.0001 come to $55.35, about $237 per 30 days, excluding sort scoring. Extra model calls: 800 ${EXTRA}, about $0.08.`;

    it("shows each day's cap once model calls have lowered one, and says so on the cost line", () => {
      // 75,000 model calls on 12-03 leave 1,698 images a day from 12-04. On 12-07, 90,000 charged
      // calls and 10,000 second asks leave 1,226 from 12-08.
      const busy: Raw = {
        ...raw,
        counters: [
          ...raw.counters,
          budget("llm", "2026-12-03", 75_000),
          budget("llm", "2026-12-07", 90_000),
          stat("neh:reask", "2026-12-07", 10_000),
          budget("image", "2026-12-04", 1_698),
          budget("image", "2026-12-07", 1_698),
          budget("image", "2026-12-08", 1_200),
        ],
      };
      const c = build(busy, now, opts);
      expect(c.days.map((d) => [d.day.slice(5), d.images_used, d.image_cap])).toEqual([
        ["12-02", 2_000, 2_000],
        ["12-03", 2_000, 2_000],
        ["12-04", 1_698, 1_698],
        ["12-07", 1_698, 1_698],
        ["12-08", 1_200, 1_226],
      ]);
      expect(c.image_cap_by_day.map((x) => [x.day.slice(5), x.busiest_model_calls, x.image_cap])).toEqual([
        ["11-30", 0, 2_000], // no earlier day has a row
        ["12-01", 10_000, 2_000],
        ["12-02", 10_000, 2_000],
        ["12-03", 10_000, 2_000],
        ["12-04", 75_000, 1_698],
        ["12-05", 75_000, 1_698],
        ["12-06", 75_000, 1_698],
        ["12-07", 75_000, 1_698],
        ["12-08", 100_000, 1_226],
        ["12-09", 100_000, 1_226],
      ]);
      expect(c.cost.image_cap_lowered).toEqual({ day: "2026-12-08", image_cap: 1_226 });
      const page = lines(render(c));
      expect(artLines(page)).toEqual(["images used 2,000 2,000 1,698 1,698 1,200", "of the day's image cap 2,000 2,000 1,698 1,698 1,226 above 500"]);
      expect(costLine(page)).toMatch(/ excluding sort scoring\. Extra model calls: 800 \([^.]+\), about \$0\.08\. OpenAI budget \$16\.50 a day: model calls come first, so the image cap was 1,226 on 12-08\.$/);
    });

    it("marks a day whose cap is at the floor", () => {
      // 138,448 calls leave 500.98 images: the floor of 500. One call fewer leaves 501.
      const withCalls = (calls: number) => build({ ...raw, counters: [...raw.counters, budget("llm", "2026-12-07", calls), budget("image", "2026-12-08", 480)] }, now, opts);
      const page = lines(render(withCalls(138_448)));
      expect(artLines(page)).toEqual(["images used 2,000 2,000 2,000 2,000 480", "of the day's image cap 2,000 2,000 2,000 2,000 500 ! above 500"]);
      expect(costLine(page)).toMatch(/ so the image cap was 500 on 12-08\.$/);
      expect(lines(render(withCalls(900_000)))).toContain("of the day's image cap 2,000 2,000 2,000 2,000 500 ! above 500");
      expect(lines(render(withCalls(138_447)))).toContain("of the day's image cap 2,000 2,000 2,000 2,000 501 above 500");
      // The mark sits in the day's column, like every other.
      const table = render(withCalls(138_448)).split("\n");
      const capLine = table.find((l) => l.startsWith("    of the day's image cap"))!;
      expect(capLine.indexOf(" !")).toBe(table.find((l) => l.startsWith("School day (UTC)"))!.indexOf("12-08") + 5);
    });

    it("looks at the 7 days before each day, and names the latest day with the lowest cap", () => {
      // A busy 11-30 lowers the caps of 12-01 to 12-07. From 12-08 it is more than 7 days back.
      const past = build({ ...raw, counters: [...raw.counters, budget("llm", "2026-11-30", 75_000)] }, now, opts);
      expect(past.days.map((d) => d.image_cap)).toEqual([1_698, 1_698, 1_698, 1_698, 2_000]);
      expect(past.cost.image_cap_lowered).toEqual({ day: "2026-12-07", image_cap: 1_698 });
      expect(costLine(lines(render(past)))).toMatch(/ so the image cap was 1,698 on 12-07\.$/);
      // The lowest cap is named, not the latest lowered one.
      const both = build({ ...raw, counters: [...raw.counters, budget("llm", "2026-11-26", 100_000), budget("llm", "2026-12-04", 75_000)] }, now, opts);
      expect(both.days.map((d) => d.image_cap)).toEqual([1_226, 1_226, 2_000, 1_698, 1_698]);
      expect(both.cost.image_cap_lowered).toEqual({ day: "2026-12-03", image_cap: 1_226 });
    });

    it("leaves the page as it was while no shown day's cap is lowered", () => {
      const page = lines(render(checkin));
      expect(artLines(page)).toEqual(["images used of 2,000 2,000 2,000 2,000 2,000 1,500", ""]);
      expect(costLine(page)).toBe(plain);
      // A day with no earlier model calls at all has the whole cap.
      expect(build(empty, now, opts).days.map((d) => d.image_cap)).toEqual(Array(5).fill(2_000));
      expect(build(empty, now, opts).image_cap_by_day).toEqual([]);
      // Today's cap (12-09) is not a shown day: 100,000 calls on 12-08 change nothing on the page.
      const today = build({ ...raw, counters: [...raw.counters, budget("llm", "2026-12-08", 100_000)] }, now, opts);
      expect(today.image_cap_by_day.at(-1)).toEqual({ day: "2026-12-09", busiest_model_calls: 100_000, image_cap: 1_226 });
      expect(today.cost.image_cap_lowered).toBeNull();
      expect(lines(render(today))).toContain("images used of 2,000 2,000 2,000 2,000 2,000 1,500");
    });

    it("uses the cap and the budget it is given", () => {
      // $8 a day: 10,000 calls leave (8 − 1.00) / 0.0053 = 1,320 images, 12,000 leave 1,283.
      const tight = build(raw, now, { ...opts, openaiDailyUsd: 8 });
      expect(tight.days.map((d) => d.image_cap)).toEqual([1_320, 1_320, 1_320, 1_320, 1_283]);
      expect(costLine(lines(render(tight)))).toBe(`${plain} OpenAI budget $8.00 a day: model calls come first, so the image cap was 1,283 on 12-08.`);
      // IMAGE_DAILY_CAP 1,000: nothing is lowered, and 1,000 is the cap the line names.
      const small = build(raw, now, { ...opts, imageCap: 1_000 });
      expect(small.days.map((d) => d.image_cap)).toEqual(Array(5).fill(1_000));
      expect(small.cost.image_cap_lowered).toBeNull();
      expect(lines(render(small))).toContain("images used of 1,000 2,000 2,000 2,000 2,000 1,500");
    });

    it("says how many extra model calls there were beside the total, and what they add", () => {
      // 800 hedge calls are in the page's data; with 150 third calls and 16,682 corrective retries
      // the seven days hold 17,632. A day before them and today are not counted. These days are
      // all before the fallback model, so every call is priced as a main call.
      const more = [stat("llm:third", "2026-12-08", 150), stat("llm:corrected", "2026-12-07", 16_682), stat("llm:third", "2026-12-01", 999), stat("llm:corrected", "2026-12-09", 77)];
      const c = build({ ...raw, counters: [...raw.counters, ...more] }, now, opts);
      expect(c.cost).toMatchObject({ uncounted_calls: 17_632, fallback_calls: 0, uncounted_usd: 1.76 });
      expect(costLine(lines(render(c)))).toBe(plain.replace(`Extra model calls: 800 ${EXTRA}, about $0.08.`, `Extra model calls: 17,632 ${EXTRA}, about $1.76.`));
      // The clause no longer says what the budget leaves out: fallback calls are in it.
      expect(costLine(lines(render(c)))).not.toMatch(/not counted/i);
      // Hedges and corrective retries change neither the cost nor any day's image cap: 100,000
      // of them on 12-07 would lower the cap of 12-08 if they counted as model calls.
      expect(c.cost).toMatchObject({ model_calls: 50_000, total_usd: 55.35, per_30_days_usd: 237, image_cap_lowered: null });
      const many = build({ ...raw, counters: [...raw.counters, stat("llm:corrected", "2026-12-07", 100_000)] }, now, opts);
      expect(many.image_cap_by_day).toEqual(checkin.image_cap_by_day);
      expect(many.cost).toMatchObject({ model_calls: 50_000, total_usd: 55.35, uncounted_calls: 100_800, uncounted_usd: 10.08 });
      // No clause while the seven days count none: stats that do not exist read as 0.
      const hedges = (n: number) => build({ ...raw, counters: [...raw.counters.filter((x) => !x.key.startsWith("stat:llm:hedged:")), ...(n > 0 ? [stat("llm:hedged", "2026-12-08", n)] : [])] }, now, opts);
      expect(hedges(0).cost).toMatchObject({ uncounted_calls: 0, uncounted_usd: 0 });
      expect(costLine(lines(render(hedges(0))))).toMatch(/, excluding sort scoring\.$/);
      expect(costLine(lines(render(hedges(1))))).toMatch(/ excluding sort scoring\. Extra model calls: 1 \(fallback calls from 12-16, which the image cap counts from 12-18; corrective retries from 12-15; hedges before\), about \$0\.00\.$/);
    });

    it("prices a hedged or retried call as a fallback call from 12-16, and every other extra call as a main call", () => {
      expect([FALLBACK_FROM, FALLBACK_CALL_USD]).toEqual(["2026-12-16", 0.0005]);
      // Friday 12-18, 15:00 UTC: UTC days are complete through 12-17, so the cost line reads 12-11 to 12-17.
      const friday = at("2026-12-18T15:00:00Z");
      const calls = [budget("llm", "2026-12-15", 20_000), budget("llm", "2026-12-16", 20_000), budget("llm", "2026-12-17", 10_000)];
      const extra = [
        // 12-15, the last day of the identical calls: hedges, retries and third calls, all to the main model.
        stat("llm:hedged", "2026-12-15", 1_544),
        stat("llm:retried", "2026-12-15", 30),
        stat("llm:third", "2026-12-15", 278),
        stat("llm:corrected", "2026-12-15", 4_000),
        // From 12-16 a hedged or a retried call is one call to the fallback model.
        stat("llm:hedged", "2026-12-16", 400),
        stat("llm:retried", "2026-12-16", 20),
        stat("llm:corrected", "2026-12-16", 3_800),
        stat("llm:hedged", "2026-12-17", 170),
        stat("llm:retried", "2026-12-17", 10),
        stat("llm:corrected", "2026-12-17", 2_000),
        // Today is not one of the seven days.
        stat("llm:hedged", "2026-12-18", 9_999),
      ];
      const c = build({ ...empty, counters: [...calls, ...extra] }, friday, opts);
      // 600 fallback calls at $0.0005 are $0.30. The other 11,652 (the 1,852 identical calls of
      // 12-15 and 9,800 corrective retries) at $0.0001 are $1.17. At one price all 12,252 would read $1.23.
      expect(c.cost).toMatchObject({ from: "2026-12-11", to: "2026-12-17", uncounted_calls: 12_252, fallback_calls: 600, fallback_call_usd: 0.0005, uncounted_usd: 1.47 });
      expect(costLine(lines(render(c)))).toBe(
        `Cost, 12-11 to 12-17: 0 images at $0.0053 and 50,000 model calls at about $0.0001 come to $5.00, about $21 per 30 days, excluding sort scoring. Extra model calls: 12,252 ${EXTRA}, about $1.47.`,
      );
      // The model calls and the total are as without them: the line gives them beside its total.
      const bare = build({ ...empty, counters: calls }, friday, opts);
      expect(c.cost).toMatchObject({ model_calls: 50_000, model_call_usd: 0.0001, total_usd: 5, per_30_days_usd: 21, image_cap_lowered: null });
      expect(bare.cost).toMatchObject({ model_calls: 50_000, total_usd: 5, uncounted_calls: 0, fallback_calls: 0, uncounted_usd: 0 });
      // The image caps through 12-17 are as without them too. Today's, 12-18, counts the fallback
      // calls: 12-16 is its busiest day, 20,000 calls and 5 for each of 420 fallback calls.
      expect(c.image_cap_by_day.slice(0, -1)).toEqual(bare.image_cap_by_day.slice(0, -1));
      expect(bare.image_cap_by_day.at(-1)).toEqual({ day: "2026-12-18", busiest_model_calls: 20_000, image_cap: 2_000 });
      expect(c.image_cap_by_day.at(-1)).toEqual({ day: "2026-12-18", busiest_model_calls: 22_100, image_cap: 2_000 });
      // One stat on one day at a time, 1,000 calls each: the day and the stat decide the price.
      const usd = (name: string, day: string) => build({ ...empty, counters: [...calls, stat(name, day, 1_000)] }, friday, opts).cost;
      expect(usd("llm:hedged", "2026-12-15")).toMatchObject({ uncounted_calls: 1_000, fallback_calls: 0, uncounted_usd: 0.1 });
      expect(usd("llm:hedged", "2026-12-16")).toMatchObject({ uncounted_calls: 1_000, fallback_calls: 1_000, uncounted_usd: 0.5 });
      expect(usd("llm:retried", "2026-12-15")).toMatchObject({ fallback_calls: 0, uncounted_usd: 0.1 });
      expect(usd("llm:retried", "2026-12-17")).toMatchObject({ fallback_calls: 1_000, uncounted_usd: 0.5 });
      // A corrective retry is priced as a main call on every day, and so is a third call.
      expect(usd("llm:corrected", "2026-12-17")).toMatchObject({ uncounted_calls: 1_000, fallback_calls: 0, uncounted_usd: 0.1 });
      expect(usd("llm:third", "2026-12-15")).toMatchObject({ uncounted_calls: 1_000, fallback_calls: 0, uncounted_usd: 0.1 });
      // Counters that count no call are not among them.
      expect(usd("llm:hedge_won", "2026-12-17")).toMatchObject({ uncounted_calls: 0, uncounted_usd: 0 });
      expect(usd("llm:late", "2026-12-17")).toMatchObject({ uncounted_calls: 0, uncounted_usd: 0 });
    });

    describe("fallback calls, which the budget pays for", () => {
      // Saturday 12-19: the shown school days are 12-14 to 12-18, and today's cap is already fixed.
      const saturday = at("2026-12-19T15:00:00Z");
      const slow = [
        // 12-15, the last day of the identical second call: its 9,000 hedges went to the main model.
        budget("llm", "2026-12-15", 50_000),
        stat("llm:hedged", "2026-12-15", 9_000),
        // 12-16, the first day of the fallback model: 1,150 fallback calls.
        budget("llm", "2026-12-16", 58_000),
        stat("llm:hedged", "2026-12-16", 1_000),
        stat("llm:retried", "2026-12-16", 150),
        // 12-17, a slow morning: 60,000 model calls, 2,000 of them second asks, and 6,050 fallback calls.
        budget("llm", "2026-12-17", 58_000),
        stat("neh:reask", "2026-12-17", 2_000),
        stat("llm:hedged", "2026-12-17", 5_900),
        stat("llm:retried", "2026-12-17", 150),
        // Neither is a fallback call: a win counts no call, and no cap counts a corrective retry.
        stat("llm:hedge_won", "2026-12-17", 4_994),
        stat("llm:corrected", "2026-12-17", 11_000),
      ];
      const capsBy = (c: ReturnType<typeof build>) => c.image_cap_by_day.map((x) => [x.day.slice(5), x.busiest_model_calls, x.image_cap]);

      it("counts with the server's numbers", () => {
        // The check-in keeps its own copies. Its FALLBACK_FROM is the server's first counted day:
        // the first full day of the fallback model.
        expect(FALLBACK_CALL_WEIGHT).toBe(SERVER_FALLBACK_CALL_WEIGHT);
        expect(FALLBACK_FROM).toBe(FALLBACK_COUNTED_FROM);
        // The header comment and docs/ARCHITECTURE.md say 5, 12-16 and 12-18.
        expect([FALLBACK_CALL_WEIGHT, FALLBACK_FROM, FALLBACK_BUDGETED_FROM]).toEqual([5, "2026-12-16", "2026-12-18"]);
        // The weight is what the cost line's price of a fallback call comes to in main calls.
        expect(FALLBACK_CALL_WEIGHT * LLM_CALL_USD).toBeCloseTo(FALLBACK_CALL_USD, 10);
      });

      it("lowers the cap of the seven days after a slow morning, from 12-18", () => {
        // 12-17 counts as 60,000 + 5 × 6,050 = 90,250 calls: (16.50 − 9.025) / 0.0053 leaves 1,410
        // images a day from 12-18 through 12-24. The 9,000 hedges of 12-15 would make that day
        // 95,000 if they counted, and the corrective retries of 12-17 would add 11,000.
        const c = build({ ...empty, counters: slow }, at("2026-12-26T15:00:00Z"), opts);
        expect(capsBy(c)).toEqual([
          ["12-15", 0, 2_000],
          ["12-16", 50_000, 2_000],
          ["12-17", 58_000, 2_000],
          ["12-18", 90_250, 1_410],
          ["12-19", 90_250, 1_410],
          ["12-20", 90_250, 1_410],
          ["12-21", 90_250, 1_410],
          ["12-22", 90_250, 1_410],
          ["12-23", 90_250, 1_410],
          ["12-24", 90_250, 1_410],
          ["12-25", 0, 2_000], // 12-17 is more than 7 days back
          ["12-26", 0, 2_000],
        ]);
      });

      it("keeps the cap that applied on a day before 12-18", () => {
        // 12-17 was served before the rule: its cap goes by the 58,000 calls of 12-16. With that
        // day's 1,150 fallback calls it would be 63,750 calls and 1,910 images.
        const c = build({ ...empty, counters: slow }, saturday, opts);
        expect(capsBy(c).slice(0, 3)).toEqual([["12-15", 0, 2_000], ["12-16", 50_000, 2_000], ["12-17", 58_000, 2_000]]);
        // Through 12-17 the caps are those of the same days with no fallback stat at all.
        const none = build({ ...empty, counters: slow.filter((x) => !/^stat:llm:(hedged|retried):/.test(x.key)) }, saturday, opts);
        expect(capsBy(none)).toEqual([["12-15", 0, 2_000], ["12-16", 50_000, 2_000], ["12-17", 58_000, 2_000], ["12-18", 60_000, 1_981], ["12-19", 60_000, 1_981]]);
        expect(capsBy(c).slice(3)).toEqual([["12-18", 90_250, 1_410], ["12-19", 90_250, 1_410]]);
      });

      it("gives each day from 12-18 the cap the server gives it for the same counters", async () => {
        // The server's own read (imageCapToday), asked once on each of those days. It reads the cap
        // and the budget from the environment, and importing the check-in loads the repo's .env:
        // this test is about the rule, so it runs on the defaults whatever .env holds.
        const kept = { cap: process.env.IMAGE_DAILY_CAP, usd: process.env.OPENAI_DAILY_USD };
        delete process.env.IMAGE_DAILY_CAP;
        delete process.env.OPENAI_DAILY_USD;
        onTestFinished(() => {
          if (kept.cap !== undefined) process.env.IMAGE_DAILY_CAP = kept.cap;
          if (kept.usd !== undefined) process.env.OPENAI_DAILY_USD = kept.usd;
        });
        serverDb.counters = slow.map((x) => ({ key: x.key, count: String(x.count) }));
        const mirrored = build({ ...empty, counters: slow }, at("2026-12-26T15:00:00Z"), opts).image_cap_by_day.filter((x) => x.day >= FALLBACK_BUDGETED_FROM);
        const served: number[] = [];
        for (const x of mirrored) served.push(await imageCapToday(at(`${x.day}T09:00:00Z`)));
        expect(served).toEqual([1_410, 1_410, 1_410, 1_410, 1_410, 1_410, 1_410, 2_000, 2_000]);
        expect(mirrored.map((x) => x.image_cap)).toEqual(served);
      });

      it("shows the lowered cap on the page, and the calls on the cost line", () => {
        const c = build({ ...empty, counters: [...slow, budget("image", "2026-12-17", 1_990), budget("image", "2026-12-18", 1_400)] }, saturday, opts);
        expect(c.days.map((d) => [d.day.slice(5), d.images_used, d.image_cap])).toEqual([
          ["12-14", null, 2_000],
          ["12-15", null, 2_000],
          ["12-16", null, 2_000],
          ["12-17", 1_990, 2_000],
          ["12-18", 1_400, 1_410],
        ]);
        expect(c.cost).toMatchObject({ model_calls: 168_000, total_usd: 34.77, uncounted_calls: 27_200, fallback_calls: 7_200, uncounted_usd: 5.6, image_cap_lowered: { day: "2026-12-18", image_cap: 1_410 } });
        const page = lines(render(c));
        expect(artLines(page)).toEqual(["images used - - - 1,990 1,400", "of the day's image cap 2,000 2,000 2,000 2,000 1,410 above 500"]);
        // 7,200 fallback calls at $0.0005 and 20,000 other calls (the hedges of 12-15, the corrective retries) at $0.0001.
        expect(costLine(page)).toBe(
          `Cost, 12-12 to 12-18: 3,390 images at $0.0053 and 168,000 model calls at about $0.0001 come to $34.77, about $149 per 30 days, excluding sort scoring. Extra model calls: 27,200 ${EXTRA}, about $5.60. OpenAI budget $16.50 a day: model calls come first, so the image cap was 1,410 on 12-18.`,
        );
      });

      it("stays above the floor after a day at the fallback ceiling", () => {
        // 12-18 with 70,000 model calls and 12,000 fallback calls counts as 130,000: (16.50 − 13.00) / 0.0053 leaves 660 images.
        const atCeiling = (calls: number) => build({ ...empty, counters: [budget("llm", "2026-12-18", calls), stat("llm:hedged", "2026-12-18", 11_000), stat("llm:retried", "2026-12-18", 1_000)] }, saturday, opts);
        expect(FALLBACK_CALL_WEIGHT * FALLBACK_DAILY_MAX).toBe(60_000);
        expect(atCeiling(70_000).image_cap_by_day.at(-1)).toEqual({ day: "2026-12-19", busiest_model_calls: 130_000, image_cap: 660 });
        // The floor still holds for a busier day: 80,000 calls would leave 471.
        expect(atCeiling(80_000).image_cap_by_day.at(-1)).toEqual({ day: "2026-12-19", busiest_model_calls: 140_000, image_cap: 500 });
      });
    });
  });

  describe("the hedging line", () => {
    const hedgingLine = (c: ReturnType<typeof build>) => lines(render(c)).find((l) => /^Model (hedging|fallback)/.test(l));
    /** One UTC day's model calls with its hedged, hedge_won and late counters. */
    const llm = (day: string, calls: number, hedged: number, won: number, late: number) => [budget("llm", day, calls), stat("llm:hedged", day, hedged), stat("llm:hedge_won", day, won), stat("llm:late", day, late)];
    // Saturday 12-19: the shown school days are 12-14 to 12-18.
    const saturday = at("2026-12-19T15:00:00Z");
    const fallbackDays = [...llm("2026-12-16", 20_000, 400, 300, 420), ...llm("2026-12-17", 10_000, 170, 99, 180)];

    it("reads as fallback calls when its window starts on or after 12-16, with the same arithmetic", () => {
      // 570 of 30,000 calls got a fallback call, it won 399 of those, and 600 calls were late.
      const c = build({ ...empty, counters: fallbackDays }, saturday, opts);
      expect(c.hedging).toEqual({ from: "2026-12-16", to: "2026-12-17", fallback: true, hedged_pct: 1.9, hedge_won_pct: 70, late_pct: 2, ceiling_days: [] });
      expect(hedgingLine(c)).toBe("Model fallback, 12-16 to 12-17: 1.9% of calls got a fallback call at 5 s, the fallback won 70% of those, 2.0% answered after 5 s.");
      // The 5 s of the line is the model call's own delay.
      expect(FALLBACK_AFTER_S * 1_000).toBe(HEDGE_AFTER_MS);
      // The first window the page shows that way: Wed 01-06, when the five school days are 12-16 to 01-05.
      expect(reportDays(at("2027-01-06T15:00:00Z"))).toEqual(["2026-12-16", "2026-12-17", "2026-12-18", "2027-01-04", "2027-01-05"]);
      expect(reportDays(at("2027-01-05T15:00:00Z"))[0]).toBe("2026-12-15");
    });

    it("keeps hedged for a window that holds a day before 12-16", () => {
      // With 12-15, a day of the identical second call: 2,114 of 50,000, won 468, late 1,054.
      const mixed = build({ ...empty, counters: [...llm("2026-12-15", 20_000, 1_544, 69, 454), ...fallbackDays] }, saturday, opts);
      expect(mixed.hedging).toEqual({ from: "2026-12-15", to: "2026-12-17", fallback: false, hedged_pct: 4.2, hedge_won_pct: 22.1, late_pct: 2.1, ceiling_days: [] });
      expect(hedgingLine(mixed)).toBe("Model hedging, 12-15 to 12-17: 4.2% of calls hedged, the hedge won 22% of those, 2.1% answered after 5 s.");
      expect(hedgingLine(checkin)).toBe("Model hedging, 12-03 to 12-08: 2.0% of calls hedged, the hedge won 50% of those, 1.0% answered after 5 s.");
    });

    it("has no clause and no field for the third call or for uncached answers", () => {
      // Their counters exist for 2026-12-15 alone. They change no line; the raw stats keep them.
      const old = [stat("llm:third", "2026-12-15", 278), stat("llm:third_won", "2026-12-15", 2), stat("llm:uncached", "2026-12-15", 400)];
      const days = [...llm("2026-12-15", 20_000, 1_544, 69, 454), ...fallbackDays];
      const c = build({ ...empty, counters: [...days, ...old] }, saturday, opts);
      expect(hedgingLine(c)).toBe(hedgingLine(build({ ...empty, counters: days }, saturday, opts)));
      expect(hedgingLine(c)).not.toMatch(/third|uncached/);
      expect(Object.keys(c.hedging!)).toEqual(["from", "to", "fallback", "hedged_pct", "hedge_won_pct", "late_pct", "ceiling_days"]);
      expect(Object.keys(c.llm_by_day[0]!).filter((k) => /third|uncached/.test(k))).toEqual([]);
      expect(c.stats.llm!.filter((x) => /third|uncached/.test(x.name)).map((x) => [x.day, x.name, x.n])).toEqual([
        ["2026-12-15", "llm:third", 278],
        ["2026-12-15", "llm:third_won", 2],
        ["2026-12-15", "llm:uncached", 400],
      ]);
    });

    describe("the fallback ceiling", () => {
      const PLAIN = "Model fallback, 12-16 to 12-17: 1.9% of calls got a fallback call at 5 s, the fallback won 70% of those, 2.0% answered after 5 s.";
      /** The fallback days (400 hedged on 12-16, 170 on 12-17) with more counters; a retried call is not in the line's shares. */
      const withStats = (...more: ReturnType<typeof stat>[]) => build({ ...empty, counters: [...fallbackDays, ...more] }, saturday, opts);

      it("is the server's number", () => {
        // The check-in keeps its own copy, so that the script does not load the game server.
        expect(FALLBACK_DAILY_MAX).toBe(SERVER_FALLBACK_DAILY_MAX);
        expect(FALLBACK_DAILY_MAX).toBe(12_000); // the header comment and docs/ARCHITECTURE.md say 12,000
        // It was 6,000 on the fallback's first two days: a day is read against the ceiling it had.
        expect(["2026-12-16", "2026-12-17", "2026-12-18", "2027-01-04"].map(fallbackMaxOn)).toEqual([6_000, 6_000, 12_000, 12_000]);
      });

      it("reads a day from 12-18 against 12,000, with a sentence for each ceiling reached", () => {
        // Fri 12-18 with 9,000 hedged calls: 2,999 retried make 11,999, under its ceiling and well above the 6,000 of the days before.
        const friday = (retried: number) => withStats(...llm("2026-12-18", 60_000, 9_000, 7_000, 9_500), stat("llm:retried", "2026-12-18", retried));
        expect(friday(2_999).hedging!.ceiling_days).toEqual([]);
        expect(hedgingLine(friday(2_999))).toMatch(/^Model fallback, 12-16 to 12-18: .* answered after 5 s\.$/);
        expect(friday(3_000).hedging!.ceiling_days).toEqual(["2026-12-18"]);
        expect(hedgingLine(friday(3_000))).toMatch(/ answered after 5 s\. The fallback ceiling of 12,000 a day was reached ! on 12-18\.$/);
        // With 12-17 at the 6,000 it had (170 hedged and 5,860 retried): the line names both ceilings.
        const both = withStats(stat("llm:retried", "2026-12-17", 5_860), ...llm("2026-12-18", 60_000, 9_000, 7_000, 9_500), stat("llm:retried", "2026-12-18", 3_000));
        expect(both.hedging!.ceiling_days).toEqual(["2026-12-17", "2026-12-18"]);
        expect(hedgingLine(both)).toMatch(/ answered after 5 s\. The fallback ceiling of 6,000 a day was reached ! on 12-17\. The fallback ceiling of 12,000 a day was reached ! on 12-18\.$/);
      });

      it("leaves the line as it is for a day under the ceiling", () => {
        // 12-16: 400 hedged and 5,599 retried are 5,999 fallback calls.
        const under = withStats(stat("llm:retried", "2026-12-16", 5_599));
        expect(under.hedging!.ceiling_days).toEqual([]);
        expect(hedgingLine(under)).toBe(PLAIN);
        expect(hedgingLine(under)).not.toContain("!");
      });

      it("marks a day at the ceiling, and lists every such day", () => {
        // 12-16: 400 hedged and 5,600 retried are 6,000.
        const atMax = withStats(stat("llm:retried", "2026-12-16", 5_600));
        expect(atMax.hedging!.ceiling_days).toEqual(["2026-12-16"]);
        expect(hedgingLine(atMax)).toBe(`${PLAIN} The fallback ceiling of 6,000 a day was reached ! on 12-16.`);
        // 12-17 too, a few dozen above it: the calls in flight when the ceiling was reached still went.
        const both = withStats(stat("llm:retried", "2026-12-16", 5_600), stat("llm:retried", "2026-12-17", 5_860));
        expect(both.hedging!.ceiling_days).toEqual(["2026-12-16", "2026-12-17"]);
        expect(hedgingLine(both)).toBe(`${PLAIN} The fallback ceiling of 6,000 a day was reached ! on 12-16, 12-17.`);
        // Hedged calls alone reach it as well: the two stats count together.
        const hedged = build({ ...empty, counters: [...llm("2026-12-16", 60_000, 6_000, 3_000, 6_100)] }, saturday, opts);
        expect(hedged.hedging!.ceiling_days).toEqual(["2026-12-16"]);
        expect(hedgingLine(hedged)).toMatch(/^Model fallback, 12-16 to 12-16: 10\.0% of calls got a fallback call at 5 s, .* The fallback ceiling of 6,000 a day was reached ! on 12-16\.$/);
      });

      it("reads only the shown days from 12-16: the identical calls of 12-15 had no ceiling", () => {
        // 12-15 with 7,000 hedged and 500 retried, all of them calls to the main model.
        const before = build({ ...empty, counters: [...llm("2026-12-15", 40_000, 7_000, 250, 3_000), stat("llm:retried", "2026-12-15", 500), ...fallbackDays] }, saturday, opts);
        expect(before.hedging).toMatchObject({ from: "2026-12-15", fallback: false, ceiling_days: [] });
        expect(hedgingLine(before)).toMatch(/^Model hedging, 12-15 to 12-17: .* answered after 5 s\.$/);
        // A window that still says "hedged" names a later day that reached it.
        const mixed = build({ ...empty, counters: [...llm("2026-12-15", 20_000, 1_544, 69, 454), ...fallbackDays, stat("llm:retried", "2026-12-17", 5_830)] }, saturday, opts);
        expect(mixed.hedging!.ceiling_days).toEqual(["2026-12-17"]);
        expect(hedgingLine(mixed)).toBe("Model hedging, 12-15 to 12-17: 4.2% of calls hedged, the hedge won 22% of those, 2.1% answered after 5 s. The fallback ceiling of 6,000 a day was reached ! on 12-17.");
        // Today, Sat 12-19, is not a shown day.
        const notShown = withStats(stat("llm:retried", "2026-12-19", 9_000), budget("llm", "2026-12-19", 30_000));
        expect(notShown.hedging!.ceiling_days).toEqual([]);
        expect(hedgingLine(notShown)).toBe(PLAIN);
      });
    });
  });

  it("keeps the value columns in line", () => {
    const table = render(checkin).split("\n").slice(4, 19);
    // The four marked values of the latest week end in the same column, under the week's date.
    const marked = table.filter((l) => /^(1 |    direct|4 |6 )/.test(l));
    expect(marked.map((l) => l.indexOf(" !"))).toEqual(Array(4).fill(table[0]!.indexOf("11-30") + 5));
  });

  it("marks what it prints: a value that rounds onto its limit is inside the range", () => {
    // The reference median is 111, so the floor is 83.25, printed as 83; and 353 of 1,000 users is 35.3%.
    const active = (day: string) => (weekOf(day) === "2026-11-16" ? 122 : weekOf(day) === "2026-11-30" ? 83 : activeOn(day));
    const edge: Raw = {
      ...raw,
      activity: raw.activity.map((a) => ({ ...a, active: active(a.day) })),
      ga: raw.ga!.map((g) => (g.day === "2026-12-04" ? { ...g, combining_users: 1_000, error_users: 353 } : g)),
    };
    const page = lines(render(build(edge, now, opts)));
    expect(page).toContain("1 Players who loaded, per school day 100 122 83 130 at least 83");
    expect(page).toContain("GA users with a real error 10% 15% 35% 40%~ ! 22%~ up to 35%");
  });

  it("marks row 4 in the newest week whose days 1-7 are over, a reference week by then", () => {
    const low: Raw = { ...raw, cohort: raw.cohort.map((c) => (c.day0 < "2026-11-23" ? { ...c, ret7: c.n / 10 } : c)) };
    expect(lines(render(build(low, now, opts)))).toContain("4 Any return in days 1-7 10.0% 10.0% ! 17.8%~ ! - 21% to 35%");
  });

  it("derives a later day that has no stat:llm counter", () => {
    const last = `:${index("2026-12-08")}`;
    const stopped: Raw = {
      ...raw,
      counters: raw.counters.filter((c) => !(c.key.startsWith("stat:llm:") && c.key.endsWith(last))),
      recipes: [...raw.recipes, { day: "2026-12-08", n: 7_840 }],
    };
    const c = build(stopped, now, opts);
    expect(c.llm_by_day.at(-1)).toMatchObject({ day: "2026-12-08", failed: 160, failed_pct: 2, source: "derived" });
    expect(c.hedging).toMatchObject({ from: "2026-12-03", to: "2026-12-07" });
    const page = lines(render(c));
    expect(page).toContain("failed 0.5% 0.5% 1.5% ! 2.0% ! 2.0% ! up to 1%");
    expect(page.slice(-2)).toEqual([
      "Note: Failed model calls through 12-03 are derived: calls minus new recipes minus fizzles.",
      "Note: No stat:llm counters on 12-08, so failed model calls there are derived.",
    ]);
  });

  it("says when the counters began while their first UTC day is in progress", () => {
    const began: Raw = { ...empty, counters: [budget("llm", "2026-12-03", 9_000), stat("llm:hedged", "2026-12-03", 45)] };
    expect(lines(render(build(began, at("2026-12-03T22:00:00Z"), opts)))).toContain("Model hedging: counters began 12-03; that UTC day is not over yet.");
    expect(lines(render(build(began, at("2026-12-04T01:00:00Z"), opts)))).toContain("Model hedging, 12-03 to 12-03: 0.5% of calls hedged, the hedge won 0% of those, 0.0% answered after 5 s.");
    // Counters that began on a Saturday: no school day has any yet.
    const saturday: Raw = { ...empty, counters: [budget("llm", "2026-12-05", 3_000), stat("llm:hedged", "2026-12-05", 15)] };
    expect(lines(render(build(saturday, at("2026-12-06T15:00:00Z"), opts)))).toContain("Model hedging, 11-30 to 12-04: no stat:llm counters (they began 12-05).");
  });

  describe("function calls over Netlify's billing period", () => {
    /** Bootstraps alone, `calls(day)` of them on each day from `from` to `to`. */
    const callsOn = (from: string, to: string, calls: (day: string) => number): Raw => {
      const activity: Raw["activity"] = [];
      for (let d = from; d <= to; d = addDays(d, 1)) activity.push({ day: d, active: 0, returning: 0, loads: calls(d), combines: 0 });
      return { ...empty, activity };
    };
    const callsLine = (c: ReturnType<typeof build>) => lines(render(c)).find((l) => l.startsWith("Function calls"));
    // The first days of the period that began 11-26, with today (12-06, UTC) under way.
    const school = [64_000, 89_000, 114_000, 132_000, 98_000]; // 11-30..12-04
    const other: Record<string, number> = { "2026-11-26": 10_000, "2026-11-27": 8_000, "2026-11-28": 6_000, "2026-11-29": 7_000, "2026-12-05": 9_000, "2026-12-06": 5_000 };
    const firstDays = (perSchoolDay: (i: number) => number) => callsOn("2026-11-26", "2026-12-06", (d) => other[d] ?? perSchoolDay(Math.round((Date.parse(d) - Date.parse("2026-11-30")) / DAY)));
    const evening = at("2026-12-06T02:00:00Z");

    it("projects the days left from the last school days and the last other days, a closure being another day", () => {
      const c = build(firstDays((i) => school[i]!), evening, opts);
      // 537,000 through 12-05; then 10 school days at 98,000 and 10 other days at 7,500 (the median
      // of 12-05, 11-29, 11-28 and the Thanksgiving Friday), the winter break's five among them.
      expect(c.function_calls).toEqual({
        period_from: "2026-11-26",
        period_to: "2026-12-25",
        period_to_date: 537_000,
        per_school_day: 98_000,
        per_other_day: 7_500,
        projected: 1_592_000,
        monthly_allowance: 2_000_000,
        projected_pct: 79.6,
      });
      expect(callsLine(c)).toBe("Function calls (database count): 537,000 this billing period (11-26 to 12-25) through 12-05, on course for about 1.59 million (80% of 2,000,000).");
    });

    it("marks only a projection above the allowance", () => {
      const c = build(firstDays(() => 145_000), evening, opts);
      expect(c.function_calls).toMatchObject({ period_to_date: 765_000, projected: 2_290_000, projected_pct: 114.5 });
      expect(callsLine(c)).toBe("Function calls (database count): 765,000 this billing period (11-26 to 12-25) through 12-05, on course for about 2.29 million (115% ! of 2,000,000).");
    });

    it("starts a new period on the 26th", () => {
      const steady = callsOn("2026-11-09", "2026-12-31", (d) => (isSchoolDay(d) ? 100_000 : 10_000));
      // 12-25: 15 school days and 14 other days are over, and the last day, a closure, is left.
      const last = build(steady, at("2026-12-25T15:00:00Z"), opts);
      expect(last.function_calls).toMatchObject({ period_from: "2026-11-26", period_to: "2026-12-25", period_to_date: 1_640_000, projected: 1_650_000 });
      expect(callsLine(last)).toBe("Function calls (database count): 1,640,000 this billing period (11-26 to 12-25) through 12-24, on course for about 1.65 million (83% of 2,000,000).");
      // 12-26: no complete day yet; 15 school days (the winter break and Martin Luther King Jr. Day
      // aside) and 16 other days to 01-25.
      const first = build(steady, at("2026-12-26T15:00:00Z"), opts);
      expect(first.function_calls).toMatchObject({ period_from: "2026-12-26", period_to: "2027-01-25", period_to_date: 0, projected: 1_660_000, projected_pct: 83 });
      expect(callsLine(first)).toBe("Function calls (database count): 0 this billing period (12-26 to 01-25) so far, on course for about 1.66 million (83% of 2,000,000).");
    });
  });

  it("works from the database alone", () => {
    const page = lines(render(build({ ...raw, ga: null, gaNote: "No Google key, so the two GA rows are left out." }, now, opts)));
    expect(page.some((l) => l.startsWith("GA "))).toBe(false);
    expect(page).toContain("Server denials, 12-02 to 12-08: llm.player.day 90 events; llm.player 40 events. Art rules are in row 8.");
    expect(page.at(-1)).toBe("Note: No Google key, so the two GA rows are left out.");
  });

  it("says so when there is nothing to report yet", () => {
    const page = lines(render(build(empty, at("2026-11-09T08:00:00Z"), opts)));
    expect(page.some((l) => l.startsWith("Week of") || l.startsWith("School day"))).toBe(false);
    expect(page).toContain("Model hedging: no stat:llm counters yet.");
    expect(page).toContain("Server denials: no school day yet.");
    expect(page).toContain("Element reports, last 7 days: none.");
    expect(page).toContain("Function calls (database count): 0 this billing period (10-26 to 11-25) through 11-08.");
  });
});

describe("the queries", () => {
  /** The columns a statement returns: its SELECT list, leaving out whatever is in parentheses (CTEs, subqueries, arguments). */
  function returned(sql: string): string {
    let depth = 0;
    let flat = "";
    for (const ch of sql) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (depth === 0) flat += ch;
    }
    return /\bSELECT\b(.*?)\bFROM\b/s.exec(flat)?.[1]?.trim() ?? "";
  }
  const identifier = /\bid\b|_id\b|ip_hash/;

  it("return aggregates only: no player id, public id or IP hash", async () => {
    const asked: string[] = [];
    const db = { query: async (sql: string) => (asked.push(sql), { rows: [] }) };
    const out = await collect(db as never, "alchemy", [], "2026-12-08");
    const columns = asked.map(returned);
    // Never empty-handed adds its two queries once it has a start day (its reversal read one more
    // from 12-19), not saved its one and the Night Jar its four; the mixing windows and the data
    // checks are one each.
    expect(columns).toHaveLength(12 + (NEVER_EMPTY_FROM === null ? 0 : 2) + (SAVE_LAB_FROM === null ? 0 : 1) + (NIGHT_JAR_FROM === null ? 0 : 4));
    expect(columns.filter((c) => c === "" || identifier.test(c))).toEqual([]);
    expect(returned("WITH c AS (SELECT 1) SELECT day, p.public_id, count(*) AS n FROM c")).toMatch(identifier); // the check can see one
    // Counter keys of per-player and per-address rules hold player ids and IP hashes: only the daily stats and the global budgets are read.
    expect(asked.find((sql) => sql.includes(".counters"))).toMatch(/ WHERE key LIKE 'stat:%' OR key LIKE 'rl:budget\.%'$/);
    expect(out.neverEmpty?.from ?? null).toBe(NEVER_EMPTY_FROM);
    expect(out.saveLab?.from ?? null).toBe(SAVE_LAB_FROM);
    expect(out.nightJar?.from ?? null).toBe(NIGHT_JAR_FROM);
    const none = await collect(db as never, "alchemy", [], "2026-12-08", null, null, null);
    expect(none.neverEmpty).toBeNull();
    expect(none.saveLab).toBeNull();
    expect(none.nightJar).toBeNull();
    expect(asked).toHaveLength(columns.length + 12);
    // With the start day of not saved alone, its one query is the thirteenth.
    await collect(db as never, "alchemy", [], "2026-12-08", null, "2026-12-15", null);
    expect(asked).toHaveLength(columns.length + 12 + 13);
    // With the start day of the Night Jar alone, its four follow the twelve, still as aggregates.
    await collect(db as never, "alchemy", [], "2026-12-17", null, null, "2026-12-16");
    expect(asked).toHaveLength(columns.length + 12 + 13 + 16);
    expect(asked.slice(-4).map(returned).filter((c) => c === "" || identifier.test(c))).toEqual([]);
  });

  it("count moves to a fresh browser from players.switched_away_at, by UTC day", async () => {
    const asked: string[] = [];
    const db = { query: async (sql: string) => (asked.push(sql), { rows: [] }) };
    const out = await collect(db as never, "alchemy", [], "2026-12-08", null);
    expect(out.switches).toEqual([]);
    const sql = asked.find((s) => s.includes("switched_away_at::DATE"))!;
    expect(returned(sql)).toBe("switched_away_at::DATE::STRING AS day, count::INT4 AS n");
    expect(sql).toContain("WHERE switched_away_at >= now() - INTERVAL '8 days'"); // the lab key line's seven days
    expect(sql).not.toContain("lab_key_used_at"); // not a count of moves: it keeps only a lab's last use
  });

  it("count the labs a key opened from players.lab_key_used_at, by the UTC day of the last use", async () => {
    const asked: string[] = [];
    const db = { query: async (sql: string) => (asked.push(sql), { rows: [] }) };
    const out = await collect(db as never, "alchemy", [], "2026-12-08", null, null);
    expect(out.keyLabs).toEqual([]);
    // Not saved reads the column too, in its own query: it is left out here.
    const mine = asked.filter((s) => s.includes("lab_key_used_at"));
    expect(mine).toHaveLength(1);
    // One row per day, a count of labs: a lab has one last use, so it is in one day.
    expect(returned(mine[0]!)).toBe("lab_key_used_at::DATE::STRING AS day, count::INT4 AS n");
    expect(mine[0]).toContain("WHERE lab_key_used_at >= now() - INTERVAL '8 days'"); // the lab key line's seven days
  });

  it("check the data in one statement that reads the elements once and asks three good targets of a day", async () => {
    const asked: string[] = [];
    const row = { corrupt_cost: "0", broken_recipes: "2", bad_state: "0", challenge_gaps: "1", int4_max: "669254", steps_at_cap: "6" };
    const db = { query: async (sql: string) => (asked.push(sql), { rows: sql.includes("AS challenge_gaps") ? [row] : [] }) };
    const out = await collect(db as never, "alchemy", [], "2026-12-08", null);
    expect(out.dataChecks).toEqual({ corrupt_cost: 0, broken_recipes: 2, bad_state: 0, challenge_gaps: 1, int4_max: 669_254, steps_at_cap: 6 });
    const mine = asked.filter((s) => s.includes("AS challenge_gaps"));
    expect(mine).toHaveLength(1);
    const sql = mine[0]!;
    expect(returned(sql)).toBe("corrupt_cost, broken_recipes, bad_state, challenge_gaps, int4_max, steps_at_cap");
    // Elements: the lookups by id of a recipe's parts and of a day's targets, and one read of the
    // whole table for its three counts and its largest value.
    expect(sql.match(/\b(?:FROM|JOIN) alchemy\.elements\b( e\b)?/g)).toEqual(["JOIN alchemy.elements e", "FROM alchemy.elements e", "FROM alchemy.elements"]);
    expect(sql).toMatch(/count\(\*\) FILTER \(WHERE steps = 2147483647\) AS steps_at_cap,\s+max\(image_attempts\) AS max_image_attempts\s+FROM alchemy\.elements\) AS el\) AS d$/);
    expect(sql.match(/count\(\*\) FILTER \(WHERE /g)).toHaveLength(3);
    // Steps saturate at their cap by design (STEPS_MAX), so they are counted apart and are not
    // among the INT4 values: six capped rows would hold that line at "!" and hide the rest.
    expect(sql).not.toContain("max(steps)");
    expect(sql).toMatch(/el\.steps_at_cap::INT8 AS steps_at_cap,\s+greatest\(\s+\(SELECT max\(greatest\(loads, combines, sessions, active_secs\)\)/);
    expect(sql).toMatch(/el\.max_image_attempts\)::INT8 AS int4_max/);
    // A day is complete only with three targets that are active, costed elements: a target id
    // with no element row is a gap, which "no target row is inactive or uncosted" let through.
    expect(sql).toContain("AND (SELECT count(*) FROM alchemy.elements e WHERE e.id IN (c.easy_id, c.hard_id, c.expert_id) AND e.status = 'active' AND e.steps IS NOT NULL) = 3))::INT8 AS challenge_gaps");
    expect(sql).not.toContain("NOT EXISTS");
  });

  it("keep the page when the data checks fail: their line says they could not be read", async () => {
    const failing = (marker: string, asked: string[] = []) => ({
      asked,
      query: async (sql: string) => {
        asked.push(sql);
        if (sql.includes(marker)) throw new Error("canceling statement due to\n  statement timeout ");
        return { rows: [] };
      },
    });
    const db = failing("AS challenge_gaps");
    const out = await collect(db as never, "alchemy", [], "2026-12-08", "2026-12-04", "2026-12-15", "2026-12-16");
    expect(out.dataChecks).toEqual({ error: "canceling statement due to statement timeout" });
    expect(db.asked).toHaveLength(19); // the seven queries after it still ran
    const c = build({ ...out, ga: null, gaNote: null }, at("2026-12-09T15:00:00Z"), { weeks: 4, imageCap: 2_000, openaiDailyUsd: 16.5 });
    expect(c.data_checks).toEqual({ error: "canceling statement due to statement timeout" });
    const page = render(c).split("\n");
    const line = page.indexOf("Data checks: could not be read ! (canceling statement due to statement timeout).");
    expect(page[line - 1]).toMatch(/^Function calls /);
    expect(page[line + 1]).toMatch(/^Lab key, /);
    // Only the data checks are let off: any other query that fails still fails the page.
    await expect(collect(failing(".counters WHERE key LIKE") as never, "alchemy", [], "2026-12-08", null)).rejects.toThrow("statement timeout");
  });

  it("read row 8 from real players' discoveries by combining: unpainted then, not blocked, painted within the hour", async () => {
    const asked: { sql: string; params: unknown[] }[] = [];
    const db = { query: async (sql: string, params: unknown[] = []) => (asked.push({ sql, params }), { rows: [] }) };
    const out = await collect(db as never, "alchemy", ["internal-id"], "2026-12-08", null);
    expect(out.artPlayers).toEqual([]);
    const { sql, params } = asked.find((a) => / AS given\b/.test(a.sql))!;
    expect(params).toEqual([["internal-id"], "2026-11-23"]); // elements.image_ready_at exists from then
    expect(sql).toContain("d.source = 'combine'");
    expect(sql).toContain("NOT (e.image_status = 'ready' AND (e.image_ready_at IS NULL OR e.image_ready_at <= d.discovered_at))");
    expect(sql).toContain("e.image_status <> 'blocked'");
    expect(sql).toContain("count(*) FILTER (WHERE e.image_ready_at <= d.discovered_at + INTERVAL '1 hour') AS painted");
    expect(sql).toContain("d.discovered_at < now() - INTERVAL '1 hour'"); // the last hour has not had its hour
    expect(sql).toMatch(/coalesce\(p\.acq_ua_class, ''\) <> 'bot' AND p\.switched_away_at IS NULL AND NOT \(p\.public_id::STRING = ANY\(\$1::STRING\[\]\)\)/);
    // One row per day: the players, and those with at least one such tile painted.
    expect(returned(sql)).toBe("day::STRING AS day, count::INT4 AS players, count FILTER ::INT4 AS given");
  });

  it("have a start day for never empty-handed whenever it ships switched on", () => {
    // The flag and the day are set together (server/game/arm.ts); the day stays once it is off again.
    expect(SHIPPED_ON && NEVER_EMPTY_FROM === null).toBe(false);
    expect(NEVER_EMPTY_FROM ?? "2026-12-07").toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("read never empty-handed by arm once it has a start day, still as aggregates", async () => {
    const asked: { sql: string; params: unknown[] }[] = [];
    const db = { query: async (sql: string, params: unknown[] = []) => (asked.push({ sql, params }), { rows: [] }) };
    const out = await collect(db as never, "alchemy", ["internal-id"], "2026-12-08", "2026-12-04", null, null);
    expect(asked).toHaveLength(14);
    expect(asked.map((a) => returned(a.sql)).filter((c) => c === "" || identifier.test(c))).toEqual([]);
    const mine = asked.slice(-2);
    expect(mine.map((a) => returned(a.sql).split(",")[0])).toEqual(["arm", "arm"]);
    expect(mine.map((a) => a.params)).toEqual(Array(2).fill([["internal-id"], "2026-12-04", "2026-12-08"]));
    expect(out.neverEmpty).toEqual({ from: "2026-12-04", to: NEVER_EMPTY_TO, yield: [], day0: [], reversal: null });
    // The SQL splits players exactly as the server does (armOf): the same digit, the same odd values.
    for (const { sql } of mine) {
      const rule = /substr\(p\.public_id::STRING, (\d+), 1\) IN \(([^)]*)\) THEN 'treatment' ELSE 'control'/.exec(sql);
      expect(Number(rule?.[1])).toBe(NEVER_EMPTY.digit + 1); // substr counts from 1
      const odd = rule![2]!.split(",").map((x) => x.trim().replaceAll("'", ""));
      for (const d of "0123456789abcdef") {
        const id = "00000000-0000-4000-8000-000000000000".slice(0, NEVER_EMPTY.digit) + d + "00000";
        expect([d, armOf(id, NEVER_EMPTY.digit)]).toEqual([d, odd.includes(d) ? "treatment" : "control"]);
      }
    }
  });

  it("have a last day for never empty-handed once it ships switched off after running, and a reversal read right after it", () => {
    // Switched off for everyone after local day 12-18 (server/game/arm.ts).
    expect(!SHIPPED_ON && NEVER_EMPTY_FROM !== null && NEVER_EMPTY_TO === null).toBe(false);
    expect(SHIPPED_ON && NEVER_EMPTY_TO !== null).toBe(false);
    expect(NEVER_EMPTY_TO).toBe("2026-12-18");
    expect(NEVER_EMPTY_FROM! < NEVER_EMPTY_TO!).toBe(true);
    expect(NEVER_EMPTY_REVERSAL).toEqual({ from: addDays(NEVER_EMPTY_TO!, 1), to: "2027-01-16" });
  });

  it("stop the reads of never empty-handed on its last day, and read the reversal with the same statement from its first complete day", async () => {
    const asked: { sql: string; params: unknown[] }[] = [];
    const db = { query: async (sql: string, params: unknown[] = []) => (asked.push({ sql, params }), { rows: [] }) };
    const mine = () => asked.filter((a) => a.params[1] === "2026-12-07" || a.params[1] === "2026-12-19");
    // Before the reversal's first day is complete: its two reads, to the last complete day.
    const before = await collect(db as never, "alchemy", ["internal-id"], "2026-12-17", "2026-12-07", null, null, "2026-12-18");
    expect(mine().map((a) => a.params)).toEqual(Array(2).fill([["internal-id"], "2026-12-07", "2026-12-17"]));
    expect(before.neverEmpty).toEqual({ from: "2026-12-07", to: "2026-12-18", yield: [], day0: [], reversal: null });
    // Later: the two reads stop on 12-18, and the third is the yields statement over the reversal's days so far.
    asked.length = 0;
    const later = await collect(db as never, "alchemy", ["internal-id"], "2026-12-22", "2026-12-07", null, null, "2026-12-18");
    expect(mine().map((a) => a.params)).toEqual([...Array(2).fill([["internal-id"], "2026-12-07", "2026-12-18"]), [["internal-id"], "2026-12-19", "2026-12-22"]]);
    const [yields, , reversal] = mine();
    expect(reversal!.sql).toBe(yields!.sql);
    expect(later.neverEmpty).toEqual({ from: "2026-12-07", to: "2026-12-18", yield: [], day0: [], reversal: { from: "2026-12-19", to: "2026-12-22", yield: [] } });
    // After its last day, it reads to 01-16 and no further.
    asked.length = 0;
    const done = await collect(db as never, "alchemy", ["internal-id"], "2027-02-01", "2026-12-07", null, null, "2026-12-18");
    expect(done.neverEmpty?.reversal).toEqual({ from: "2026-12-19", to: "2027-01-16", yield: [] });
    // While it runs (no last day) there is no reversal read, whatever the day.
    asked.length = 0;
    const running = await collect(db as never, "alchemy", ["internal-id"], "2026-12-22", "2026-12-07", null, null, null);
    expect(mine().map((a) => a.params)).toEqual(Array(2).fill([["internal-id"], "2026-12-07", "2026-12-22"]));
    expect(running.neverEmpty).toMatchObject({ to: null, reversal: null });
  });

  it("have a start day for not saved whenever it ships switched on", () => {
    // The flag and the day are set together (server/game/arm.ts); the day stays once it is off again.
    expect(SAVE_SHIPPED_ON && SAVE_LAB_FROM === null).toBe(false);
    expect(SAVE_LAB_FROM ?? "2026-12-15").toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("read not saved in one statement: the records of flagged network-days by arm, and the flagged networks", async () => {
    const asked: { sql: string; params: unknown[] }[] = [];
    const rows = [
      { networks: 5, arm: "control", jar: "control", day0: "2026-12-15", december: true, records: 70, keyed: 7, opened: 1, later: 3 },
      { networks: 5, arm: "control", jar: "treatment", day0: "2026-12-15", december: true, records: 80, keyed: 8, opened: 1, later: 3 },
      { networks: 5, arm: "treatment", jar: "control", day0: "2026-12-16", december: false, records: 75, keyed: 26, opened: 10, later: 8 },
      { networks: 5, arm: "treatment", jar: "treatment", day0: "2026-12-16", december: true, records: 85, keyed: 30, opened: 10, later: 20 },
    ];
    const db = { query: async (sql: string, params: unknown[] = []) => (asked.push({ sql, params }), { rows: sql.includes(".forgetful_nets") ? rows : [] }) };
    const out = await collect(db as never, "alchemy", ["internal-id"], "2026-12-17", null, "2026-12-15", null);
    expect(asked).toHaveLength(13);
    const mine = asked.filter((a) => a.sql.includes(".forgetful_nets"));
    expect(mine).toHaveLength(1);
    const { sql, params } = mine[0]!;
    expect(params).toEqual([["internal-id"], "2026-12-15", "2026-12-17"]);
    expect(out.saveLab).toEqual({ from: "2026-12-15", networks: 5, arms: rows.map(({ networks: _, ...arm }) => arm) });
    // Counts only: no player id, public id, IP hash or key. By arm, and by arm of the Night Jar.
    expect(returned(sql)).toBe("n.networks::INT4 AS networks, a.arm, a.jar, a.day0::STRING AS day0, a.december, a.records::INT4 AS records, a.keyed::INT4 AS keyed, a.opened::INT4 AS opened, a.later::INT4 AS later");
    expect(sql).toContain(`ELSE 'control' END AS arm, CASE WHEN substr(p.public_id::STRING, ${NIGHT_JAR.digit + 1}, 1) IN`);
    expect(sql).toMatch(/END AS jar, p\.lab_key IS NOT NULL AS keyed/);
    expect(sql).toMatch(/FROM k GROUP BY 1, 2, 3, 4\s/);
    expect(sql).toContain("SELECT c.arm, c.jar, c.day0, c.december, c.keyed, c.opened,"); // the arms are not swapped
    // By first day, and whether the record's network was flagged in the December days: the decision's records.
    expect(sql).toContain("EXISTS (SELECT 1 FROM alchemy.forgetful_nets e WHERE e.net = p.created_ip_hash AND e.day >= '2026-12-15'::DATE AND e.day <= '2026-12-18'::DATE) AS december");
    expect(returned(sql)).not.toMatch(identifier);
    // The records: created on a flagged network and UTC day, real and not legacy, with day 0 in
    // the span, a new player by the page's cohort rule, who combined on day 0.
    expect(sql).toContain("p.created_ip_hash = f.net AND (p.created_at AT TIME ZONE 'UTC')::DATE = f.day");
    expect(sql).toMatch(/WHERE p\.legacy_user_id IS NULL AND coalesce\(p\.acq_ua_class, ''\) <> 'bot' AND p\.switched_away_at IS NULL AND NOT \(p\.public_id::STRING = ANY\(\$1::STRING\[\]\)\)/);
    expect(sql).toContain("HAVING min(d.day) >= $2::DATE AND min(d.day) <= $3::DATE AND p.created_at >= min(d.day)::TIMESTAMPTZ - INTERVAL '2 days'");
    expect(sql).toContain("JOIN alchemy.player_days d0 ON d0.player_id = c.id AND d0.day = c.day0");
    expect(sql).toContain("WHERE d0.combines > 0");
    // Of a lab key, only whether the record has one and whether it was ever used.
    expect(sql).toContain("p.lab_key IS NOT NULL AS keyed, p.lab_key_used_at IS NOT NULL AS opened");
    // A later day has a combine, comes after day 0 and is one of the 7 days after it.
    expect(sql).toContain("x.combines > 0 AND x.day > c.day0 AND x.day <= c.day0 + 7) AS later");
    // The networks are counted in a SELECT of their own (beside a percentile, count(DISTINCT)
    // returns the row count on this database), and the arms hang on its one row.
    expect(sql).toContain("SELECT count(DISTINCT net) AS networks FROM alchemy.forgetful_nets WHERE day >= $2::DATE");
    expect(sql.match(/count\(DISTINCT /g)).toHaveLength(1);
    expect(sql).not.toMatch(/percentile/);
    expect(sql).toMatch(/FROM n LEFT JOIN a ON true ORDER BY 2, 3, 4, 5$/);
    // The SQL splits players exactly as the server does (armOf): the same digit, the same odd values.
    const rule = /substr\(p\.public_id::STRING, (\d+), 1\) IN \(([^)]*)\) THEN 'treatment' ELSE 'control'/.exec(sql);
    expect(Number(rule?.[1])).toBe(SAVE_LAB.digit + 1); // substr counts from 1, and the arm of not saved comes first
    const odd = rule![2]!.split(",").map((x) => x.trim().replaceAll("'", ""));
    for (const d of "0123456789abcdef") {
      const id = "00000000-0000-4000-8000-000000000000".slice(0, SAVE_LAB.digit) + d + "0".repeat(35 - SAVE_LAB.digit);
      expect(id).toHaveLength(36);
      expect([d, armOf(id, SAVE_LAB.digit)]).toEqual([d, odd.includes(d) ? "treatment" : "control"]);
    }
    // Not the digit of never empty-handed: the two experiments split players independently.
    expect(SAVE_LAB.digit).not.toBe(NEVER_EMPTY.digit);
  });

  it("read the flagged networks of not saved before it has a record: the one row has no arm", async () => {
    const noArm = { networks: 3, arm: null, records: null, keyed: null, opened: null, later: null };
    const db = { query: async (sql: string) => ({ rows: sql.includes(".forgetful_nets") ? [noArm] : [] }) };
    const out = await collect(db as never, "alchemy", [], "2026-12-13", null, "2026-12-15");
    expect(out.saveLab).toEqual({ from: "2026-12-15", networks: 3, arms: [] });
  });

  it("keep the page when the table of not saved is missing: its line says it is not yet readable", async () => {
    const asked: string[] = [];
    const failing = (marker: string, message: string) => ({
      query: async (sql: string) => {
        asked.push(sql);
        if (sql.includes(marker)) throw new Error(message);
        return { rows: [] };
      },
    });
    const missing = 'relation "alchemy.forgetful_nets" does not exist';
    const out = await collect(failing(".forgetful_nets", missing) as never, "alchemy", [], "2026-12-13", "2026-12-07", "2026-12-15", null);
    expect(asked).toHaveLength(15); // every other query ran
    expect(out.saveLab).toEqual({ from: "2026-12-15", error: missing });
    expect(out.neverEmpty).toEqual({ from: "2026-12-07", to: NEVER_EMPTY_TO, yield: [], day0: [], reversal: null });
    const opts = { weeks: 4, imageCap: 2_000, openaiDailyUsd: 16.5 };
    const now = at("2026-12-15T03:00:00Z");
    const c = build({ ...out, ga: null, gaNote: null }, now, opts);
    expect(c.save_lab).toMatchObject({ from: "2026-12-15", unread: missing, networks: null, control: null, treatment: null, later_difference: null });
    // One line of its own after the never empty-handed block, with the one line of the Night
    // Jar (no start day here) under it; the page above it is as it was.
    const page = render(c).split("\n");
    expect(page.slice(-3, -1)).toEqual(["", `Experiment: not saved is not yet readable (${missing}).`]);
    expect(page.at(-1)).toMatch(/^Experiment: night jar is /);
    expect(page.at(-4)).toMatch(/^ {2}\S/); // the last line of that block
    const before = render(build({ ...out, saveLab: null, ga: null, gaNote: null }, now, opts)).split("\n");
    expect(page.slice(0, -2)).toEqual(before.slice(0, -2));
    expect(page.at(-1)).toBe(before.at(-1));
    // Any error of that one query reads the same way, in one line.
    const slow = await collect(failing(".forgetful_nets", "canceling statement due to\n  statement timeout ") as never, "alchemy", [], "2026-12-13", null, "2026-12-15");
    expect(slow.saveLab).toEqual({ from: "2026-12-15", error: "canceling statement due to statement timeout" });
  });

  it("have a start day for the night jar whenever it ships switched on", () => {
    // The flag and the day are set together (server/game/arm.ts); the day stays once it is off again.
    expect(JAR_SHIPPED_ON && NIGHT_JAR_FROM === null).toBe(false);
    expect(NIGHT_JAR_FROM ?? "2026-12-16").toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("read the night jar in four statements: the mechanism as it is now, the cohort by first day and arm, the day-0 medians and the cohort by covariates", async () => {
    const asked: { sql: string; params: unknown[] }[] = [];
    const one = (sql: string) => sql.replace(/\s+/g, " ").trim();
    const mechanism = { eligible: 400, planted: 180, jars_set: 230, jars_opened: 95, opened_early: 3, later: 110, later_opened: 88, decided_later: 0, decided_later_opened: 0, openers: 90, again: 63, off: 1 };
    const cells = [
      { day0: "2026-12-16", arm: "control", never_empty: "treatment", players: 65, later: 13, planted: 0 },
      { day0: "2026-12-16", arm: "treatment", never_empty: "control", players: 64, later: 16, planted: 30 },
    ];
    const medians = [
      { arm: "control", players: 330, found_median: 50 },
      { arm: "treatment", players: 340, found_median: 54.5 },
    ];
    const covariates = [
      { day0: "2026-12-16", arm: "control", device: "chromebook", school_hours: true, source: "search", net: 1, players: 40, later: 9 },
      { day0: "2026-12-16", arm: "treatment", device: "ipad", school_hours: false, source: "classroom", net: 2, players: 3, later: 1 },
    ];
    const rowsOf = (sql: string) =>
      sql.includes("AS off) AS m") ? [mechanism] : sql.includes("AS never_empty") ? cells : / AS found_median\s+FROM a /.test(sql) ? medians : sql.includes("AS school_hours") ? covariates : [];
    const db = { query: async (sql: string, params: unknown[] = []) => (asked.push({ sql, params }), { rows: rowsOf(sql) }) };
    const out = await collect(db as never, "alchemy", ["internal-id"], "2026-12-17", "2026-12-07", null, "2026-12-16");
    expect(asked).toHaveLength(18); // the twelve, the two of never empty-handed and its four
    expect(out.nightJar).toEqual({
      from: "2026-12-16",
      mechanism: { eligible: 400, planted: 180, set: 230, opened: 95, openedEarly: 3, later: 110, laterOpened: 88, decidedLater: 0, decidedLaterOpened: 0, openers: 90, again: 63, off: true },
      cohort: [
        { day0: "2026-12-16", arm: "control", neverEmpty: "treatment", players: 65, later: 13, planted: 0 },
        { day0: "2026-12-16", arm: "treatment", neverEmpty: "control", players: 64, later: 16, planted: 30 },
      ],
      day0: medians,
      covariates: [
        { day0: "2026-12-16", arm: "control", device: "chromebook", schoolHours: true, source: "search", net: 1, players: 40, later: 9 },
        { day0: "2026-12-16", arm: "treatment", device: "ipad", schoolHours: false, source: "classroom", net: 2, players: 3, later: 1 },
      ],
    });
    type Asked = { sql: string; params: unknown[] };
    const [m, k, d, v] = asked.slice(-4).map((a) => ({ sql: one(a.sql), params: a.params })) as [Asked, Asked, Asked, Asked];
    // The mechanism is counted as it is now, from the first day on; the other three over the complete local days.
    expect(m.params).toEqual([["internal-id"], "2026-12-16"]);
    expect([k.params, d.params, v.params]).toEqual(Array(3).fill([["internal-id"], "2026-12-16", "2026-12-17"]));
    const real = "coalesce(p.acq_ua_class, '') <> 'bot' AND p.switched_away_at IS NULL AND NOT (p.public_id::STRING = ANY($1::STRING[]))";
    const treatment = `CASE WHEN substr(p.public_id::STRING, ${NIGHT_JAR.digit + 1}, 1) IN ('1', '3', '5', '7', '9', 'b', 'd', 'f') THEN 'treatment' ELSE 'control' END = 'treatment'`;
    // Not created on a flagged network-day: the jar is not shown on a computer that forgets the
    // lab until the lab is saved. The match is the one of the not saved block's join (its test
    // is above): the same network, and the UTC day of creation.
    const unflagged = "NOT EXISTS (SELECT 1 FROM alchemy.forgetful_nets f WHERE f.net = p.created_ip_hash AND f.day = (p.created_at AT TIME ZONE 'UTC')::DATE)";

    // The mechanism: one row of counts, no player id, public id or element.
    expect(one(returned(m.sql))).toBe(
      "m.eligible::INT4 AS eligible, m.planted::INT4 AS planted, m.jars_set::INT4 AS jars_set, m.jars_opened::INT4 AS jars_opened, " +
        "m.opened_early::INT4 AS opened_early, m.later::INT4 AS later, m.later_opened::INT4 AS later_opened, " +
        "m.decided_later::INT4 AS decided_later, m.decided_later_opened::INT4 AS decided_later_opened, m.openers::INT4 AS openers, " +
        "m.again::INT4 AS again, m.off::INT4 AS off",
    );
    // The January bar: the same two counts over the jars set from the decision's first day.
    expect(m.sql).toContain("(SELECT count(*) FROM j WHERE later AND set_day >= '2027-01-04'::DATE) AS decided_later");
    expect(m.sql).toContain("(SELECT count(*) FROM j WHERE later AND opened AND set_day >= '2027-01-04'::DATE) AS decided_later_opened");
    // Of a jar, never which element went in: element ids are read from the library alone, to count it.
    for (const { sql } of [m, k, d, v]) expect(sql.match(/\b\w+\.element_id\b/g)?.filter((x) => x !== "v.element_id") ?? []).toEqual([]);
    // Real treatment players with a day of play since the first day, those of a flagged
    // network-day aside, and those of them whose library holds 25 or more.
    expect(m.sql).toContain(`WHERE d.day >= $2::DATE AND ${real} AND ${treatment} AND ${unflagged} GROUP BY p.id`);
    expect(m.sql).toContain("SELECT t.id FROM t JOIN alchemy.discoveries v ON v.player_id = t.id JOIN alchemy.elements e ON e.id = v.element_id AND e.status = 'active' GROUP BY t.id HAVING count(*) >= 25");
    expect(m.sql).toContain("(SELECT count(*) FROM big WHERE EXISTS (SELECT 1 FROM j WHERE j.player_id = big.id)) AS planted");
    // Every jar of such a player: opened or not, a later local day with a combine, a later jar of the same player.
    expect(m.sql).toContain(`FROM alchemy.jars r JOIN alchemy.players p ON p.id = r.player_id WHERE ${real} AND ${treatment} AND ${unflagged} )`);
    expect(m.sql).toContain("r.opened_at IS NOT NULL AS opened");
    // A later day is not the device's date alone, which a child can move: the day's last event
    // came 8 hours or more after the jar was set, by the server's clock.
    expect(m.sql).toContain("x.player_id = r.player_id AND x.combines > 0 AND x.day > r.set_day AND x.last_at >= r.set_at + INTERVAL '8 hours') AS later");
    expect(m.sql).toContain("FROM alchemy.jars n WHERE n.player_id = r.player_id AND n.seq > r.seq) AS again");
    expect(m.sql).toContain("(SELECT count(*) FROM j WHERE later AND opened) AS later_opened");
    // The tripwire: jars opened less than 6 hours after they were set. A growing jar has no
    // opened_at, so no value, and "opened AND early" leaves it out.
    expect(m.sql).toContain("r.opened_at < r.set_at + INTERVAL '6 hours' AS early");
    expect(m.sql).toContain("(SELECT count(*) FROM j WHERE opened AND early) AS opened_early");
    expect(m.sql.match(/INTERVAL '\d+ hours'/g)).toEqual(["INTERVAL '6 hours'", "INTERVAL '8 hours'"]);
    // Players who opened a jar are grouped first, then counted: no count(DISTINCT).
    expect(m.sql).toContain("SELECT player_id, bool_or(again) AS again FROM j WHERE opened GROUP BY 1");
    expect(m.sql).toContain("(SELECT count(*) FROM o WHERE again) AS again");
    // The switch that needs no deploy.
    expect(m.sql).toContain("(SELECT count(*) FROM alchemy.meta WHERE key = 'jar:off') AS off");
    expect(m.sql).not.toMatch(/\$3|count\(DISTINCT|percentile/);

    // The cohort: real new players by the page's cohort rule, who combined on day 0 and made 20
    // or more discoveries by combining that day, counted by first day and by both arms.
    expect(one(returned(k.sql))).toBe("day0::STRING AS day0, arm, neh AS never_empty, count::INT4 AS players, count FILTER ::INT4 AS later, count FILTER ::INT4 AS planted");
    expect(k.sql).toContain(`WHERE p.legacy_user_id IS NULL AND ${real} AND ${unflagged} GROUP BY p.id, p.public_id, p.created_at`);
    expect(k.sql).toContain("HAVING min(d.day) >= $2::DATE AND min(d.day) <= $3::DATE AND p.created_at >= min(d.day)::TIMESTAMPTZ - INTERVAL '2 days'");
    expect(k.sql).toContain("JOIN alchemy.player_days d0 ON d0.player_id = c.id AND d0.day = c.day0");
    expect(k.sql).toContain("WHERE d0.combines > 0 AND d0.first_at IS NOT NULL");
    expect(k.sql).toContain("FROM a WHERE a.found >= 20");
    // A later day has a combine, comes after day 0 and is one of the 7 days after it, and its
    // last event came 8 hours or more after day 0's first event by the server's clock: moving
    // the device's date makes no later day. The rule names no arm, so it is the same for both.
    expect(k.sql).toContain("SELECT c.id, c.arm, c.neh, c.day0, d0.first_at, count(v.element_id)::FLOAT8 AS found");
    expect(k.sql).toContain("x.player_id = a.id AND x.combines > 0 AND x.day > a.day0 AND x.day <= a.day0 + 7 AND x.last_at >= a.first_at + INTERVAL '8 hours') AS later");
    expect(k.sql.match(/INTERVAL '\d+ hours'/g)).toEqual(["INTERVAL '8 hours'"]);
    const laterRule = /EXISTS \(SELECT 1 FROM alchemy\.player_days x [^)]*\) AS later/.exec(k.sql)?.[0] ?? "";
    expect(laterRule).toContain("x.last_at >=");
    expect(laterRule).not.toMatch(/arm|treatment|control/);
    // Planted is a jar set on day 0.
    expect(k.sql).toContain("FROM alchemy.jars r WHERE r.player_id = a.id AND r.set_day = a.day0) AS planted");
    expect(k.sql).toMatch(/FROM k GROUP BY 1, 2, 3 ORDER BY 1, 2, 3$/);
    expect(k.sql).not.toMatch(/count\(DISTINCT|percentile/);

    // The harm screen, in a SELECT of its own: a count of rows beside the percentile, never
    // count(DISTINCT), which returns the row count beside one on this database. Every
    // activated new player counts, whatever they found, and it does not read the jars.
    expect(one(returned(d.sql))).toBe("arm, count::INT4 AS players, percentile_cont WITHIN GROUP AS found_median");
    expect(d.sql).toContain("percentile_cont(0.5) WITHIN GROUP (ORDER BY found) AS found_median FROM a GROUP BY 1 ORDER BY 1");
    expect(d.sql).not.toMatch(/count\(DISTINCT|\.jars\b|found >=/);
    // It starts from the same players as the cohort, so without those of a flagged network-day:
    // the two statements share those steps word for word.
    const steps = (sql: string) => sql.slice(sql.indexOf("c AS ("), sql.indexOf("GROUP BY c.id, c.arm, c.neh, c.day0, d0.first_at )"));
    expect(steps(d.sql)).toBe(steps(k.sql));
    expect(steps(d.sql).length).toBeGreaterThan(600);
    expect(steps(d.sql)).toContain(unflagged);
    // The four statements leave those players out five times: the players and the jars of the
    // mechanism, and the first step of the other three.
    expect([m, k, d, v].map(({ sql }) => sql.split(unflagged).length - 1)).toEqual([2, 1, 1, 1]);
    // Day 0's discoveries are counted as the day-0 query of never empty-handed counts them: by
    // combining only (what the jar gives has source 'jar'), within two minutes of the day's play.
    const counting =
      "LEFT JOIN alchemy.discoveries v ON v.player_id = c.id AND v.source = 'combine' " +
      "AND v.discovered_at >= d0.first_at - INTERVAL '2 minutes' AND v.discovered_at <= d0.last_at + INTERVAL '2 minutes' " +
      "WHERE d0.combines > 0 AND d0.first_at IS NOT NULL";
    for (const sql of [one(asked[13]!.sql), k.sql, d.sql, v.sql]) {
      expect(sql).toContain(counting);
      expect(sql).toContain("count(v.element_id)::FLOAT8 AS found");
    }

    // The SQL splits players exactly as the server does (armOf): the same digit, the same odd
    // values. The cohort's steps also name the arm of never empty-handed, on its own digit.
    const rules = (sql: string) => [...sql.matchAll(/substr\(p\.public_id::STRING, (\d+), 1\) IN \(([^)]*)\) THEN 'treatment' ELSE 'control'/g)];
    expect(rules(m.sql).map((r) => Number(r[1]))).toEqual([NIGHT_JAR.digit + 1, NIGHT_JAR.digit + 1]); // substr counts from 1
    for (const sql of [k.sql, d.sql]) expect(rules(sql).map((r) => Number(r[1]))).toEqual([NIGHT_JAR.digit + 1, NEVER_EMPTY.digit + 1]);
    expect(k.sql).toMatch(/ELSE 'control' END AS arm, CASE WHEN .* ELSE 'control' END AS neh, min\(d\.day\) AS day0/);
    const odd = rules(m.sql)[0]![2]!.split(",").map((x) => x.trim().replaceAll("'", ""));
    for (const digit of "0123456789abcdef") {
      const id = "00000000-0000-4000-8000-000000000000".slice(0, NIGHT_JAR.digit) + digit + "0".repeat(35 - NIGHT_JAR.digit);
      expect(id).toHaveLength(36);
      expect([digit, armOf(id, NIGHT_JAR.digit)]).toEqual([digit, odd.includes(digit) ? "treatment" : "control"]);
    }
    // A digit of its own: the three experiments split players independently.
    expect(new Set([NIGHT_JAR.digit, NEVER_EMPTY.digit, SAVE_LAB.digit]).size).toBe(3);

    // The covariates, in a statement of their own over the same players as the cohort (the same
    // steps, the same line of 20 and the same later day), by cell: first day, arm of the jar,
    // device, school hours, source and network. Counts only: the network leaves the statement
    // as a number of this run (dense_rank), never its hash.
    expect(one(returned(v.sql))).toBe("day0::STRING AS day0, arm, device, school_hours, source, net::INT4 AS net, count::INT4 AS players, count FILTER ::INT4 AS later");
    expect(steps(v.sql)).toBe(steps(k.sql));
    expect(v.sql).toContain("FROM a JOIN alchemy.players p ON p.id = a.id WHERE a.found >= 20");
    expect(v.sql).toContain("x.player_id = a.id AND x.combines > 0 AND x.day > a.day0 AND x.day <= a.day0 + 7 AND x.last_at >= a.first_at + INTERVAL '8 hours') AS later");
    expect(v.sql).toContain("dense_rank() OVER (ORDER BY coalesce(p.created_ip_hash, p.id::STRING)) AS net");
    expect(v.sql).toContain("extract(hour FROM a.first_at AT TIME ZONE 'UTC') >= 13 AND extract(hour FROM a.first_at AT TIME ZONE 'UTC') < 21 AS school_hours");
    expect(v.sql).toContain("WHEN p.acq_ua_class = 'mac' AND p.acq_touch THEN 'ipad'");
    expect(v.sql).toContain("CASE WHEN p.acq_referrer IS NULL THEN 'direct' WHEN p.acq_referrer IN ('classroom.google.com',");
    expect(v.sql).toMatch(/FROM k GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY 1, 2, 3, 4, 5, 6$/);
    expect(v.sql).not.toMatch(/count\(DISTINCT|percentile|\.jars\b/);

    // Before anything is counted the statements answer with no row, or with zeros: both read as zeros.
    const quiet = await collect({ query: async () => ({ rows: [] }) } as never, "alchemy", [], "2026-12-15", null, null, "2026-12-16");
    const zeros = { eligible: 0, planted: 0, set: 0, opened: 0, openedEarly: 0, later: 0, laterOpened: 0, decidedLater: 0, decidedLaterOpened: 0, openers: 0, again: 0, off: false };
    expect(quiet.nightJar).toEqual({ from: "2026-12-16", mechanism: zeros, cohort: [], day0: [], covariates: [] });
  });

  it("keep the page when the table of flagged networks is missing: the night jar reads it too", async () => {
    const asked: string[] = [];
    const db = {
      query: async (sql: string) => {
        asked.push(sql);
        if (sql.includes(".forgetful_nets")) throw new Error('relation "alchemy.forgetful_nets" does not exist');
        return { rows: [] };
      },
    };
    const out = await collect(db as never, "alchemy", [], "2026-12-17", null, null, "2026-12-16");
    // The twelve and the first of its four, which failed.
    expect(asked).toHaveLength(13);
    expect(out.nightJar).toEqual({ from: "2026-12-16", error: 'relation "alchemy.forgetful_nets" does not exist' });
    const page = render(build({ ...out, ga: null, gaNote: null }, at("2026-12-18T15:00:00Z"), { weeks: 4, imageCap: 2_000, openaiDailyUsd: 16.5 })).split("\n");
    expect(page.at(-1)).toBe('Experiment: night jar is not yet readable (relation "alchemy.forgetful_nets" does not exist).');
  });

  it("keep the page when the table of the night jar is missing: its line says it is not yet readable", async () => {
    const asked: string[] = [];
    const failing = (marker: string, message: string) => ({
      query: async (sql: string) => {
        asked.push(sql);
        if (sql.includes(marker)) throw new Error(message);
        return { rows: [] };
      },
    });
    const missing = 'relation "alchemy.jars" does not exist';
    const out = await collect(failing(".jars", missing) as never, "alchemy", [], "2026-12-14", "2026-12-07", "2026-12-15", "2026-12-16");
    // Every other query ran. Of its own four only the first did: it is the one that reads the mechanism from the table.
    expect(asked).toHaveLength(16);
    expect(asked.at(-1)).toContain("AS off) AS m");
    expect(out.nightJar).toEqual({ from: "2026-12-16", error: missing });
    expect(out.neverEmpty).toEqual({ from: "2026-12-07", to: NEVER_EMPTY_TO, yield: [], day0: [], reversal: null });
    expect(out.saveLab).toEqual({ from: "2026-12-15", networks: 0, arms: [] });
    const opts = { weeks: 4, imageCap: 2_000, openaiDailyUsd: 16.5 };
    const now = at("2026-12-15T17:00:00Z");
    const c = build({ ...out, ga: null, gaNote: null }, now, opts);
    expect(c.night_jar).toMatchObject({ from: "2026-12-16", unread: missing, switched_off: null, mechanism: null, control: null, treatment: null, later_difference: null, decided: null, cohort_days: null });
    // One line of its own after the block of not saved; the page above it is as it was.
    const page = render(c).split("\n");
    expect(page.slice(-2)).toEqual(["", `Experiment: night jar is not yet readable (${missing}).`]);
    expect(page.at(-3)).toMatch(/^ {2}\S/); // the last line of that block
    const before = render(build({ ...out, nightJar: null, ga: null, gaNote: null }, now, opts)).split("\n");
    expect(page.slice(0, -1)).toEqual(before.slice(0, -1));
    // An error of its second, third or fourth statement reads the same way, in one line.
    asked.length = 0;
    const slow = await collect(failing("AS never_empty", "canceling statement due to\n  statement timeout ") as never, "alchemy", [], "2026-12-17", null, null, "2026-12-16");
    expect(asked).toHaveLength(14);
    expect(slow.nightJar).toEqual({ from: "2026-12-16", error: "canceling statement due to statement timeout" });
    asked.length = 0;
    const third = await collect(failing("AS found_median", "no such column") as never, "alchemy", [], "2026-12-17", null, null, "2026-12-16");
    expect(asked).toHaveLength(15);
    expect(third.nightJar).toEqual({ from: "2026-12-16", error: "no such column" });
    asked.length = 0;
    const last = await collect(failing("AS school_hours", "no such column") as never, "alchemy", [], "2026-12-17", null, null, "2026-12-16");
    expect(asked).toHaveLength(16);
    expect(last.nightJar).toEqual({ from: "2026-12-16", error: "no such column" });
  });
});

describe("never empty-handed and the lab key", () => {
  // Wednesday 2026-12-09, 15:00 UTC: local days are complete through Tuesday 12-08.
  const now = at("2026-12-09T15:00:00Z");
  const opts = { weeks: 4, imageCap: 2_000, openaiDailyUsd: 16.5 };
  const index = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY;
  const stat = (name: string, day: string, count: number) => ({ key: `stat:${name}:${index(day)}`, count });
  const lines = (page: string) => page.split("\n").map((l) => l.replace(/\s+/g, " ").trim());
  const empty: Raw = { cohort: [], activity: [], schools: [], counters: [], recipes: [], worldFirsts: [], artPlayers: [], reports: [], switches: [], keyLabs: [], neverEmpty: null, ga: null, gaNote: null };
  const yields: ArmYield[] = [
    { arm: "control", players: 400, mean: 0.6, sd: 0.2 },
    { arm: "treatment", players: 400, mean: 0.7, sd: 0.2 },
  ];
  const day0: ArmDay0[] = [
    { arm: "control", players: 90, found_median: 21, minutes_median: 9.5 },
    { arm: "treatment", players: 96, found_median: 26.5, minutes_median: 10 },
  ];
  const running: Raw = {
    ...empty,
    neverEmpty: { from: "2026-12-07", yield: yields, day0 },
    counters: [
      stat("neh:reask", "2026-12-07", 3_000),
      stat("neh:converted", "2026-12-07", 2_100),
      stat("neh:new", "2026-12-07", 700),
      stat("neh:kept", "2026-12-07", 1_000),
      stat("neh:reask", "2026-12-08", 2_000),
      stat("neh:converted", "2026-12-08", 1_300),
      stat("neh:new", "2026-12-08", 500),
      stat("neh:kept", "2026-12-08", 800),
      { key: `rl:budget.llm:all:${index("2026-12-08")}`, count: 10_000 },
    ],
  };
  /** The experiment's lines: from its title to the next blank line or the next experiment. */
  const block = (page: string[]) => {
    const from = page.findIndex((l) => l.startsWith("Experiment: never empty-handed"));
    const end = page.findIndex((l, i) => i > from && (l === "" || l.startsWith("Experiment:")));
    return page.slice(from, end === -1 ? undefined : end);
  };

  afterEach(() => {
    NEVER_EMPTY.enabled = false;
  });

  it("takes the difference of two arms with a 95% interval", () => {
    const even = armDifference(yields[0]!, yields[1]!)!;
    expect(even.diff).toBeCloseTo(0.1, 10);
    expect(even.low).toBeCloseTo(0.1 - 1.96 * Math.sqrt(0.0002), 10); // each arm adds 0.2² / 400
    expect(even.high).toBeCloseTo(0.12772, 5);
    // Unequal arms keep their own variances: 0.3² / 100 + 0.1² / 400 = 0.000925.
    const uneven = armDifference({ arm: "control", players: 100, mean: 0.5, sd: 0.3 }, { arm: "treatment", players: 400, mean: 0.47, sd: 0.1 })!;
    expect([uneven.diff, uneven.low, uneven.high].map((v) => Math.round(v * 1e4) / 1e4)).toEqual([-0.03, -0.0896, 0.0296]);
    expect(armDifference(yields[0]!, null)).toBeNull();
    expect(armDifference(null, yields[1]!)).toBeNull();
    expect(armDifference(yields[0]!, { arm: "treatment", players: 1, mean: 1, sd: null })).toBeNull(); // one player has no spread
    expect(armDifference({ ...yields[0]!, mean: null }, yields[1]!)).toBeNull();
  });

  it("counts the school days left to a stop date", () => {
    expect(schoolDaysLeft("2026-12-08", "2026-12-18")).toBe(8); // Wed to Fri, then a full week
    expect(schoolDaysLeft("2026-12-17", "2026-12-18")).toBe(1);
    expect(schoolDaysLeft("2026-12-18", "2026-12-18")).toBe(0);
    expect(schoolDaysLeft("2026-12-18", "2027-02-26")).toBe(38); // the winter break and two holidays are not school days
  });

  it("builds the experiment's reads from the arms and the neh counters", () => {
    const c = build(running, now, opts);
    expect(c.never_empty).toEqual({
      enabled: false,
      from: "2026-12-07",
      to: null,
      stops: ["2026-12-18", "2027-02-26"],
      next_stop: "2026-12-18",
      school_days_left: 8,
      yield: { control: yields[0], treatment: yields[1], difference: { diff: expect.closeTo(0.1, 6), low: expect.closeTo(0.07228, 5), high: expect.closeTo(0.12772, 5) } },
      reversal: null,
      day0: { control: day0[0], treatment: day0[1] },
      counters: { reask: 5_000, converted: 3_400, new: 1_200, kept: 1_800, not_asked: 200 },
    });
    expect(c.stats.neh).toHaveLength(8);
    // A second ask is a model call that budget.llm does not count: the cost line adds it.
    expect(c.cost.model_calls).toBe(15_000); // 10,000 charged and 5,000 second asks
    // Before any day is complete there is no arm yet.
    const first = build({ ...empty, neverEmpty: { from: "2026-12-09", yield: [], day0: [] } }, now, opts);
    expect(first.never_empty).toMatchObject({ yield: { control: null, treatment: null, difference: null }, day0: { control: null, treatment: null }, counters: { reask: 0, new: 0, not_asked: 0 } });
  });

  it("prints the block once the experiment has a start day", () => {
    NEVER_EMPTY.enabled = true;
    expect(block(lines(render(build(running, now, opts))))).toEqual([
      "Experiment: never empty-handed (stop 2026-12-18, then 2027-02-26)",
      "Since 12-07, on complete local days: 400 control and 400 treatment players combined.",
      "Discoveries per answered combine, mean over players: 0.600 control, 0.700 treatment, difference +0.100 (95% interval +0.072 to +0.128).",
      "Day 0 of activated new players (90 control, 96 treatment): discoveries median 21 and 26.5; active minutes median 9.5 and 10.", // no means: they have no interval
      "Second asks: 5,000 made, 3,400 of them used (68%), 1,200 of those for a brand-new element; 1,800 first answers kept, 200 of them with no second ask (a slow first answer).",
      "8 school days left to 12-18.",
    ]);
    // Its own block: a blank line before it, after the one-line list.
    const page = render(build(running, now, opts)).split("\n");
    expect(page.slice(page.findIndex((l) => l.startsWith("Experiment:")) - 2).slice(0, 2)).toEqual(["Your school today, last 7 days: none yet.", ""]);
    expect(page).toContain("  8 school days left to 12-18.");
  });

  it("prints what it has on the first day, the next stop date, and when it was switched off again", () => {
    NEVER_EMPTY.enabled = true;
    const first: Raw = { ...empty, neverEmpty: { from: "2026-12-09", yield: [], day0: [] } };
    expect(block(lines(render(build(first, now, opts))))).toEqual([
      "Experiment: never empty-handed (stop 2026-12-18, then 2027-02-26)",
      "Since 12-09, on complete local days: - control and - treatment players combined.",
      "Discoveries per answered combine, mean over players: - control, - treatment.",
      "Day 0 of activated new players (- control, - treatment): discoveries median - and -; active minutes median - and -.",
      "Second asks: none counted yet.",
      "8 school days left to 12-18.",
    ]);
    const kept: Raw = { ...first, counters: [stat("neh:kept", "2026-12-09", 1)] };
    expect(block(lines(render(build(kept, now, opts))))).toContain("Second asks: 0 made, 0 of them used, 0 of those for a brand-new element; 1 first answer kept, 1 of them with no second ask (a slow first answer).");
    // The day after the first stop date, the second one counts; after both, nothing is left.
    expect(block(lines(render(build(running, at("2026-12-20T15:00:00Z"), opts)))).at(-1)).toBe("38 school days left to 02-26.");
    expect(block(lines(render(build(running, at("2027-03-01T15:00:00Z"), opts)))).at(-1)).toBe("Both stop dates have passed.");
    NEVER_EMPTY.enabled = false;
    expect(block(lines(render(build(running, now, opts)))).slice(-2)).toEqual(["8 school days left to 12-18.", "It is switched off now (NEVER_EMPTY.enabled in server/game/arm.ts)."]);
  });

  it("reads its final read and then the reversal read once it has a last day", () => {
    // Sat 12-19 evening: local days through 12-18, the reversal has no complete day yet.
    const ended: Raw = { ...running, neverEmpty: { from: "2026-12-07", to: "2026-12-18", yield: yields, day0, reversal: null } };
    const first = build(ended, at("2026-12-19T20:00:00Z"), opts);
    expect(first.never_empty).toMatchObject({ to: "2026-12-18", next_stop: null, school_days_left: null, reversal: null });
    expect(block(lines(render(first)))).toEqual([
      "Experiment: never empty-handed (off for everyone after 12-18; final read 12-07 to 12-18, reversal read 12-19 to 01-16)",
      "12-07 to 12-18, on complete local days: 400 control and 400 treatment players combined.",
      "Discoveries per answered combine, mean over players: 0.600 control, 0.700 treatment, difference +0.100 (95% interval +0.072 to +0.128).",
      "Day 0 of activated new players (90 control, 96 treatment): discoveries median 21 and 26.5; active minutes median 9.5 and 10.",
      "Second asks: 5,000 made, 3,400 of them used (68%), 1,200 of those for a brand-new element; 1,800 first answers kept, 200 of them with no second ask (a slow first answer).",
      "Reversal read, digit 30 with the feature off (expected near zero): no complete local day yet.",
      "It is switched off now (NEVER_EMPTY.enabled in server/game/arm.ts).",
    ]);
    // A page of a day before the last one reads to the last complete day.
    expect(block(lines(render(build(ended, now, opts))))[1]).toBe("12-07 to 12-08, on complete local days: 400 control and 400 treatment players combined.");
    // In January: the reversal's days so far, one line.
    const reversal = { from: "2026-12-19", to: "2027-01-05", yield: [{ arm: "control", players: 300, mean: 0.7, sd: 0.2 }, { arm: "treatment", players: 300, mean: 0.705, sd: 0.2 }] };
    const january = build({ ...ended, neverEmpty: { ...ended.neverEmpty!, reversal } }, at("2027-01-07T15:00:00Z"), opts);
    expect(january.never_empty.reversal).toMatchObject({ from: "2026-12-19", to: "2027-01-05", difference: { diff: expect.closeTo(0.005, 6) } });
    expect(block(lines(render(january))).at(-2)).toBe(
      "Reversal read, digit 30 with the feature off (expected near zero): 12-19 to 01-05, 0.700 control, 0.705 treatment, difference +0.005 (95% interval -0.027 to +0.037).",
    );
  });

  it("prints one line while the experiment has no start day", () => {
    const withCounters: Raw = { ...empty, counters: running.counters };
    expect(block(lines(render(build(withCounters, now, opts))))).toEqual(["Experiment: never empty-handed is built and switched off."]);
    NEVER_EMPTY.enabled = true;
    expect(block(lines(render(build(empty, now, opts))))).toEqual(["Experiment: never empty-handed is switched on, but NEVER_EMPTY_FROM in scripts/analytics/checkin.ts is not set."]);
    expect(build(empty, now, opts).never_empty).toMatchObject({ enabled: true, from: null });
  });

  it("adds up the lab keys of the last seven finished UTC days", () => {
    const keys = (...counters: Raw["counters"]) => build({ ...empty, counters }, now, opts);
    const counted = [stat("labkey:issued", "2026-12-01", 100), stat("labkey:issued", "2026-12-02", 9), stat("labkey:issued", "2026-12-08", 5), stat("labkey:redeemed", "2026-12-08", 3), stat("labkey:issued", "2026-12-09", 50)];
    // Three redemptions opened one lab. Labs are counted on the day of their last use, over the same seven days.
    const keyLabs = [{ day: "2026-12-01", n: 40 }, { day: "2026-12-08", n: 1 }, { day: "2026-12-09", n: 6 }];
    const both = build({ ...empty, counters: counted, keyLabs }, now, opts);
    expect(both.lab_key).toEqual({ from: "2026-12-02", to: "2026-12-08", issued: 14, redeemed: 3, labs: 1, failed: 0, moves: 0 });
    expect(lines(render(both))).toContain("Lab key, last 7 days: 14 issued, 3 redeemed into 1 lab, 0 failed tries; 0 moves to a fresh browser (link or key).");
    // Redemptions are uses, not labs or children: 95 of them were 25 labs entered again and again.
    const again = build({ ...empty, counters: [stat("labkey:redeemed", "2026-12-07", 60), stat("labkey:redeemed", "2026-12-08", 35)], keyLabs: [{ day: "2026-12-02", n: 10 }, { day: "2026-12-08", n: 15 }] }, now, opts);
    expect(again.lab_key).toMatchObject({ redeemed: 95, labs: 25 });
    expect(lines(render(again))).toContain("Lab key, last 7 days: 0 issued, 95 redeemed into 25 labs, 0 failed tries; 0 moves to a fresh browser (link or key).");
    expect(lines(render(keys(stat("labkey:issued", "2026-12-08", 1_250))))).toContain("Lab key, last 7 days: 1,250 issued, 0 redeemed, 0 failed tries; 0 moves to a fresh browser (link or key).");
    // Tries that opened nothing (labkey:failed), also when nothing else is counted.
    const tried = keys(stat("labkey:issued", "2026-12-08", 5), stat("labkey:failed", "2026-12-01", 900), stat("labkey:failed", "2026-12-07", 39), stat("labkey:failed", "2026-12-08", 1));
    expect(tried.lab_key).toMatchObject({ issued: 5, redeemed: 0, failed: 40 });
    expect(lines(render(tried))).toContain("Lab key, last 7 days: 5 issued, 0 redeemed, 40 failed tries; 0 moves to a fresh browser (link or key).");
    expect(lines(render(keys(stat("labkey:failed", "2026-12-08", 1))))).toContain("Lab key, last 7 days: 0 issued, 0 redeemed, 1 failed try; 0 moves to a fresh browser (link or key).");
    // Moves to a fresh browser, by transfer link or lab key (players.switched_away_at), over the same seven days.
    const switches = [{ day: "2026-12-01", n: 50 }, { day: "2026-12-02", n: 4 }, { day: "2026-12-08", n: 5 }, { day: "2026-12-09", n: 7 }];
    const moved = build({ ...empty, counters: counted, keyLabs, switches }, now, opts);
    expect(moved.lab_key).toEqual({ ...both.lab_key, moves: 9 });
    expect(lines(render(moved))).toContain("Lab key, last 7 days: 14 issued, 3 redeemed into 1 lab, 0 failed tries; 9 moves to a fresh browser (link or key).");
    // The labs are a floor: a lab opened on 12-08 and again today is counted under today, outside the seven days.
    const one = build({ ...empty, counters: [stat("labkey:redeemed", "2026-12-08", 1)], keyLabs: [{ day: "2026-12-09", n: 1 }], switches: [{ day: "2026-12-08", n: 1 }] }, now, opts);
    expect(lines(render(one))).toContain("Lab key, last 7 days: 0 issued, 1 redeemed into 0 labs, 0 failed tries; 1 move to a fresh browser (link or key).");
    // A lab opened with no redemption counted still shows.
    const uncounted = build({ ...empty, keyLabs: [{ day: "2026-12-08", n: 2 }] }, now, opts);
    expect(uncounted.lab_key).toEqual({ from: "2026-12-02", to: "2026-12-08", issued: 0, redeemed: 0, labs: 2, failed: 0, moves: 0 });
    expect(lines(render(uncounted))).toContain("Lab key, last 7 days: 0 issued, 0 redeemed into 2 labs, 0 failed tries; 0 moves to a fresh browser (link or key).");
    const none = keys(stat("labkey:issued", "2026-12-01", 100));
    expect(none.lab_key).toBeNull();
    expect(lines(render(none))).toContain("Lab key, last 7 days: none yet.");
    expect(none.stats.labkey).toEqual([{ day: "2026-12-01", name: "labkey:issued", n: 100 }]); // still in --json
  });

  it("adds up the loads that showed the school chip and the wall opens of the same seven days", () => {
    const school = (...counters: Raw["counters"]) => build({ ...empty, counters }, now, opts);
    const line = (c: ReturnType<typeof build>) => lines(render(c)).find((l) => l.startsWith("Your school today"));
    const week = school(
      stat("school:shown", "2026-12-01", 900),
      stat("school:shown", "2026-12-02", 400),
      stat("school:shown", "2026-12-08", 850),
      stat("school:opened", "2026-12-03", 100),
      stat("school:opened", "2026-12-08", 50),
      stat("school:shown", "2026-12-09", 70),
    );
    expect(week.school_today).toEqual({ from: "2026-12-02", to: "2026-12-08", shown: 1_250, opened: 150, opens_per_100_loads: 12 });
    expect(line(week)).toBe("Your school today, last 7 days: 1,250 loads showed the chip, 150 wall opens (12 per 100 loads).");
    // Events, not players: reopened walls can outnumber the loads.
    expect(line(school(stat("school:shown", "2026-12-08", 25), stat("school:opened", "2026-12-08", 30)))).toBe("Your school today, last 7 days: 25 loads showed the chip, 30 wall opens (120 per 100 loads).");
    expect(line(school(stat("school:shown", "2026-12-08", 16), stat("school:opened", "2026-12-08", 1)))).toBe("Your school today, last 7 days: 16 loads showed the chip, 1 wall open (6.3 per 100 loads).");
    expect(line(school(stat("school:shown", "2026-12-08", 1)))).toBe("Your school today, last 7 days: 1 load showed the chip, 0 wall opens (0 per 100 loads).");
    const opensOnly = school(stat("school:opened", "2026-12-08", 2));
    expect(opensOnly.school_today).toMatchObject({ shown: 0, opened: 2, opens_per_100_loads: null });
    expect(line(opensOnly)).toBe("Your school today, last 7 days: 0 loads showed the chip, 2 wall opens (- per 100 loads).");
    const none = school(stat("school:shown", "2026-12-01", 900));
    expect(none.school_today).toBeNull();
    expect(line(none)).toBe("Your school today, last 7 days: none yet.");
    expect(none.stats.school).toEqual([{ day: "2026-12-01", name: "school:shown", n: 900 }]); // still in --json
    // It follows the lab key line and comes before the experiment.
    const page = lines(render(week));
    const i = page.indexOf(line(week)!);
    expect(page[i - 1]).toMatch(/^Lab key, last 7 days: /);
    expect(page[i + 1]).toMatch(/^Experiment: /);
  });
});

describe("not saved", () => {
  // Friday 2026-12-18, 15:00 UTC: local days are complete through Thursday 12-17.
  const now = at("2026-12-18T15:00:00Z");
  const opts = { weeks: 4, imageCap: 2_000, openaiDailyUsd: 16.5 };
  const lines = (page: string) => page.split("\n").map((l) => l.replace(/\s+/g, " ").trim());
  const empty: Raw = { cohort: [], activity: [], schools: [], counters: [], recipes: [], worldFirsts: [], artPlayers: [], reports: [], switches: [], keyLabs: [], neverEmpty: null, ga: null, gaNote: null };
  const arms: SaveLabArm[] = [
    { arm: "control", records: 150, keyed: 15, opened: 2, later: 6 },
    { arm: "treatment", records: 160, keyed: 56, opened: 20, later: 28 },
  ];
  const withArms = (networks: number, ...rows: SaveLabArm[]): Raw => ({ ...empty, saveLab: { from: "2026-12-15", networks, arms: rows } });
  const running = withArms(5, ...arms);
  const TITLE = "Experiment: not saved (computers that forget the player; decided on records of 01-04 to 01-22, read Sat 01-30; hard stop 2027-02-26)";
  /** The amended rule of the 01-30 read, the last line of the block. */
  const RULE = [
    "Rule on Sat 01-30, on the decision records: with under 120 records in an arm decide nothing, run on to 02-26 and read the late read on Sat 02-27. " +
      "Else keep at +8 points or more; below that, keep it as a small feature on flagged networks if the key-share gap is +10 points or more with 100+ records an arm; otherwise remove it.",
    "With the jar: if the gap that passes is under its bar within the jar's control arm, decide both on Sat 02-27 (by the pooled gaps if the jar is kept, by those within its control arm if it is removed). " +
      "If the jar is off by the day of a read, only its control arm decides, by the same rule and record counts. On Sat 02-27 nothing waits any longer: too few records means remove.",
  ];
  /** The experiment's lines: from its title to the next blank line or the next experiment. */
  const block = (page: string[]) => {
    const from = page.findIndex((l) => l.startsWith("Experiment: not saved"));
    const end = page.findIndex((l, i) => i > from && (l === "" || l.startsWith("Experiment:")));
    return page.slice(from, end === -1 ? undefined : end);
  };
  const blockOf = (raw: Raw, nowMs = now) => block(lines(render(build(raw, nowMs, opts))));
  /** The one line of the Night Jar, which has no start day in these pages and is off. */
  const JAR_OFF = "Experiment: night jar is built and switched off.";

  // Not saved is on, never empty-handed and the Night Jar off, whatever they ship as: a test of the other state sets it.
  beforeEach(() => {
    SAVE_LAB.enabled = true;
    NEVER_EMPTY.enabled = false;
    NIGHT_JAR.enabled = false;
  });
  afterEach(() => {
    SAVE_LAB.enabled = SAVE_SHIPPED_ON;
    NEVER_EMPTY.enabled = SHIPPED_ON;
    NIGHT_JAR.enabled = JAR_SHIPPED_ON;
  });

  it("reads a share of an arm's records as a mean with its spread, for the difference of two arms", () => {
    // 6 of 150 records: each counts 100 or 0, so the mean is 4 and the spread is what stddev gives.
    const control = shareOfArm("control", 6, 150);
    expect(control).toEqual({ arm: "control", players: 150, mean: expect.closeTo(4, 10), sd: expect.closeTo(100 * Math.sqrt((0.04 * 0.96 * 150) / 149), 10) });
    expect(shareOfArm("treatment", 0, 0)).toEqual({ arm: "treatment", players: 0, mean: null, sd: null }); // no records, no share
    expect(shareOfArm("treatment", 1, 1)).toEqual({ arm: "treatment", players: 1, mean: 100, sd: null }); // one record has no spread
    expect(shareOfArm("treatment", 0, 40)).toEqual({ arm: "treatment", players: 40, mean: 0, sd: 0 });
    // The interval of two shares: 1.96 × √(p₁q₁ / (n₁ − 1) + p₂q₂ / (n₂ − 1)), in points.
    const gap = armDifference(control, shareOfArm("treatment", 28, 160))!;
    expect(gap.diff).toBeCloseTo(13.5, 10);
    const half = 100 * 1.96 * Math.sqrt((0.04 * 0.96) / 149 + (0.175 * 0.825) / 159);
    expect(half).toBeCloseTo(6.692, 3);
    expect([gap.low, gap.high]).toEqual([expect.closeTo(13.5 - half, 10), expect.closeTo(13.5 + half, 10)]);
  });

  it("builds the numbers of both arms, the difference and the experiment's record", () => {
    const c = build(running, now, opts);
    expect(c.save_lab).toEqual({
      enabled: true,
      from: "2026-12-15",
      unread: null,
      networks: 5,
      control: { records: 150, keyed: 15, keyed_pct: 10, opened: 2, later: 6, later_pct: 4 },
      treatment: { records: 160, keyed: 56, keyed_pct: 35, opened: 20, later: 28, later_pct: 17.5 },
      later_difference: { diff: expect.closeTo(13.5, 6), low: expect.closeTo(6.808, 3), high: expect.closeTo(20.192, 3) },
      // The key-share gap of the small-feature branch: 35% against 10%.
      keyed_difference: { diff: expect.closeTo(25, 6), low: expect.closeTo(16.16, 1), high: expect.closeTo(33.84, 1) },
      // These rows carry no arm of the jar, and no first day.
      by_jar: null,
      decided: null,
      late: null,
      plan: {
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
      },
    });
    // An arm with no row has no records, and no share.
    const one = build(withArms(2, { arm: "treatment", records: 3, keyed: 1, opened: 0, later: 0 }), now, opts).save_lab;
    expect(one.control).toEqual({ records: 0, keyed: 0, keyed_pct: null, opened: 0, later: 0, later_pct: null });
    expect(one.treatment).toEqual({ records: 3, keyed: 1, keyed_pct: 33.3, opened: 0, later: 0, later_pct: 0 });
    expect(one.later_difference).toBeNull();
    // While it has no start day, or could not be read, there are no numbers.
    expect(build(empty, now, opts).save_lab).toMatchObject({ from: null, unread: null, networks: null, control: null, treatment: null, later_difference: null });
    const unread = build({ ...empty, saveLab: { from: "2026-12-15", error: "no such table" } }, now, opts).save_lab;
    expect(unread).toMatchObject({ from: "2026-12-15", unread: "no such table", networks: null, control: null, treatment: null, later_difference: null });
  });

  it("prints the block: the records, the lab keys, the labs opened again and the later days by arm", () => {
    expect(blockOf(running)).toEqual([
      TITLE,
      "Since 12-15 on 5 flagged networks: 150 control and 160 treatment activated new records.",
      "Holding a lab key: 10.0% control, 35.0% treatment, gap +25.0 points (this week's bar: 30% in treatment).",
      "Opened again by key: 2 control, 20 treatment.",
      "Played on a later day within 7 days: 4.0% (6 of 150) control, 17.5% (28 of 160) treatment, difference +13.5 points (95% interval +6.8 to +20.2).",
      ...RULE,
    ]);
    // Its own block after the one line of never empty-handed, which has no start day here.
    const page = render(build(running, now, opts)).split("\n");
    const title = page.indexOf(TITLE);
    expect(page.slice(title - 3, title)).toEqual(["Your school today, last 7 days: none yet.", "Experiment: never empty-handed is built and switched off.", ""]);
    expect(page[title + 1]).toBe("  Since 12-15 on 5 flagged networks: 150 control and 160 treatment activated new records.");
    expect(page.slice(title + 7)).toEqual(["", JAR_OFF]); // after the block, only the one line of the Night Jar
    // Thousands get their comma, and a difference below zero its sign.
    const worse = withArms(1, { arm: "control", records: 1_200, keyed: 120, opened: 0, later: 120 }, { arm: "treatment", records: 1_000, keyed: 300, opened: 31, later: 50 });
    expect(blockOf(worse).slice(1)).toEqual([
      "Since 12-15 on 1 flagged network: 1,200 control and 1,000 treatment activated new records.",
      "Holding a lab key: 10.0% control, 30.0% treatment, gap +20.0 points (this week's bar: 30% in treatment).",
      "Opened again by key: 0 control, 31 treatment.",
      "Played on a later day within 7 days: 10.0% (120 of 1,200) control, 5.0% (50 of 1,000) treatment, difference -5.0 points (95% interval -7.2 to -2.8).",
      ...RULE,
    ]);
  });

  it("stands apart from the never empty-handed block, each after a blank line", () => {
    const both: Raw = { ...running, neverEmpty: { from: "2026-12-07", yield: [], day0: [] } };
    const page = render(build(both, now, opts)).split("\n");
    const first = page.findIndex((l) => l.startsWith("Experiment: never empty-handed (stop"));
    const second = page.indexOf(TITLE);
    expect(page[first - 1]).toBe("");
    expect(page.slice(second - 2, second)).toEqual(["  It is switched off now (NEVER_EMPTY.enabled in server/game/arm.ts).", ""]);
    // One line of not saved after that block stands apart from it too, the one line of the
    // Night Jar joins it, and both come before the notes.
    const unread: Raw = { ...both, saveLab: { from: "2026-12-15", error: "no such table" }, gaNote: "No Google key, so the two GA rows are left out." };
    expect(render(build(unread, now, opts)).split("\n").slice(-6)).toEqual([
      "  It is switched off now (NEVER_EMPTY.enabled in server/game/arm.ts).",
      "",
      "Experiment: not saved is not yet readable (no such table).",
      JAR_OFF,
      "",
      "Note: No Google key, so the two GA rows are left out.",
    ]);
    // While none has more than a line, all join the list.
    const neither = render(build({ ...empty, saveLab: { from: "2026-12-15", error: "no such table" } }, now, opts)).split("\n");
    expect(neither.slice(-4)).toEqual([
      "Your school today, last 7 days: none yet.",
      "Experiment: never empty-handed is built and switched off.",
      "Experiment: not saved is not yet readable (no such table).",
      JAR_OFF,
    ]);
  });

  it("reads the later-day gap within each arm of the Night Jar as well as pooled", () => {
    // The rows of the query are by arm and arm of the jar: the arm's numbers add them up.
    const split = withArms(
      5,
      { arm: "control", jar: "control", records: 25, keyed: 2, opened: 1, later: 2 },
      { arm: "control", jar: "treatment", records: 30, keyed: 7, opened: 4, later: 3 },
      { arm: "treatment", jar: "control", records: 24, keyed: 8, opened: 3, later: 1 },
      { arm: "treatment", jar: "treatment", records: 39, keyed: 15, opened: 12, later: 14 },
    );
    const c = build(split, now, opts).save_lab;
    expect(c.control).toEqual({ records: 55, keyed: 9, keyed_pct: 16.4, opened: 5, later: 5, later_pct: 9.1 });
    expect(c.treatment).toEqual({ records: 63, keyed: 23, keyed_pct: 36.5, opened: 15, later: 15, later_pct: 23.8 });
    expect(c.by_jar!.control!.treatment).toEqual({ records: 24, keyed: 8, keyed_pct: 33.3, opened: 3, later: 1, later_pct: 4.2 });
    expect(c.by_jar!.treatment!.later_difference!.diff).toBeCloseTo(100 * (14 / 39 - 3 / 30), 6);
    expect(blockOf(split)).toEqual([
      TITLE,
      "Since 12-15 on 5 flagged networks: 55 control and 63 treatment activated new records.",
      "Holding a lab key: 16.4% control, 36.5% treatment, gap +20.1 points (this week's bar: 30% in treatment).",
      "Opened again by key: 5 control, 15 treatment.",
      "Played on a later day within 7 days: 9.1% (5 of 55) control, 23.8% (15 of 63) treatment, difference +14.7 points (95% interval +1.6 to +27.8).",
      "Within the jar's control arm: holding a lab key 8.0% and 33.3%, difference +25.3 points (95% interval +3.2 to +47.4); later day 8.0% (2 of 25) control, 4.2% (1 of 24) treatment, difference -3.8 points (95% interval -17.4 to +9.7).",
      "Within the jar's treatment arm: holding a lab key 23.3% and 38.5%, difference +15.1 points (95% interval -6.7 to +37.0); later day 10.0% (3 of 30) control, 35.9% (14 of 39) treatment, difference +25.9 points (95% interval +7.1 to +44.7).",
      ...RULE,
    ]);
    // An arm of the jar with no record reads dashes and no difference.
    const half = withArms(1, { arm: "control", jar: "treatment", records: 4, keyed: 0, opened: 0, later: 1 }, { arm: "treatment", jar: "treatment", records: 5, keyed: 2, opened: 0, later: 2 });
    expect(blockOf(half)[5]).toBe("Within the jar's control arm: holding a lab key - and -; later day - (0 of 0) control, - (0 of 0) treatment.");
  });

  describe("the decision's records: first days 01-04 to 01-22, networks flagged 12-15 to 12-18, 7 days over", () => {
    /** One cell: `later` of `records` came back, `keyed` hold a key. */
    const cell = (arm: string, jar: string, day0: string, december: boolean, records: number, later: number, keyed = 0): SaveLabArm => ({ arm, jar, day0, december, records, keyed, opened: 0, later });
    const NAME = "(first days 01-04 to 01-22, networks flagged 12-15 to 12-18)";
    const rows = [
      // December: in the running lines, never in the decision.
      cell("control", "control", "2026-12-15", true, 40, 4),
      cell("treatment", "treatment", "2026-12-15", true, 40, 20),
      // The window's two ends, in both arms and both arms of the jar.
      cell("control", "control", "2027-01-04", true, 50, 5, 10),
      cell("control", "treatment", "2027-01-22", true, 70, 7, 14),
      cell("treatment", "control", "2027-01-04", true, 60, 9, 24),
      cell("treatment", "treatment", "2027-01-22", true, 65, 26, 26),
      // A network first flagged in January, the day before the window and the day after it.
      cell("treatment", "control", "2027-01-11", false, 500, 500, 500),
      cell("treatment", "control", "2027-01-03", true, 500, 500, 500),
      cell("treatment", "control", "2027-01-23", true, 30, 30, 30),
    ];

    it("picks them out of the rows the running lines add up, and reads them within each arm of the jar", () => {
      // Sat 01-30, the evening page (02:30 UTC Sunday): local days are complete through Fri 01-29, so 01-22 has its 7 days.
      const evening = at("2027-01-31T02:30:00Z");
      const c = build(withArms(5, ...rows), evening, opts).save_lab;
      expect(c.treatment!.records).toBe(40 + 60 + 65 + 500 + 500 + 30); // the running lines keep every record
      expect(c.decided).toMatchObject({
        to: "2027-01-22",
        pending: 0,
        control: { records: 120, later: 12, later_pct: 10, keyed_pct: 20 },
        treatment: { records: 125, later: 35, later_pct: 28, keyed_pct: 40 },
      });
      expect(c.decided!.later_difference!.diff).toBeCloseTo(18, 6);
      expect(c.decided!.keyed_difference!.diff).toBeCloseTo(20, 6);
      expect(c.decided!.by_jar!.control!.later_difference!.diff).toBeCloseTo(5, 6); // 15% against 10%: under +8, so decided with the jar
      expect(c.late).toBeNull(); // its day is not over
      const page = blockOf(withArms(5, ...rows), evening);
      const i = page.findIndex((l) => l.startsWith("Decision records"));
      expect(page[i]).toMatch(
        /^Decision records \(first days 01-04 to 01-22, networks flagged 12-15 to 12-18\): 120 control and 125 treatment followed for 7 days; holding a lab key 20\.0% and 40\.0%, difference \+20\.0 points \(95% interval [^)]+\); later day 10\.0% \(12 of 120\) control, 28\.0% \(35 of 125\) treatment, difference \+18\.0 points \(95% interval [^)]+\)\.$/,
      );
      expect(page[i + 1]).toMatch(/^Decision records within the jar's control arm: holding a lab key 20\.0% and 40\.0%, difference \+20\.0 points \(95% interval [^)]+\); later day 10\.0% \(5 of 50\) control, 15\.0% \(9 of 60\) treatment, difference \+5\.0 points/);
      expect(page[i + 2]).toMatch(/^Decision records within the jar's treatment arm: holding a lab key 20\.0% and 40\.0%, difference \+20\.0 points \(95% interval [^)]+\); later day 10\.0% \(7 of 70\) control, 40\.0% \(26 of 65\) treatment, difference \+30\.0 points/);
      expect(page.slice(i + 3)).toEqual(RULE);
    });

    it("leaves out the first days whose 7 days are not over, and says how many records wait", () => {
      // The Friday before: complete through 01-28, so 01-22 still waits.
      const friday = at("2027-01-29T15:00:00Z");
      const c = build(withArms(5, ...rows), friday, opts).save_lab.decided!;
      expect(c).toMatchObject({ pending: 135, control: { records: 50 }, treatment: { records: 60 } });
      expect(blockOf(withArms(5, ...rows), friday).some((l) => l.includes("50 control and 60 treatment followed for 7 days, 135 records not followed for 7 days yet;"))).toBe(true);
      // Before any first day has its 7 days, and before there is one at all.
      expect(blockOf(withArms(5, ...rows.slice(0, 3)), at("2027-01-06T15:00:00Z")).at(-3)).toBe(`Decision records ${NAME}: none yet, 50 records not followed for 7 days yet.`);
      expect(blockOf(withArms(5, ...rows.slice(0, 2))).at(-3)).toBe(`Decision records ${NAME}: none yet.`);
    });

    it("prints a decision with records in one arm only, and one record waiting", () => {
      const one = [cell("treatment", "treatment", "2027-01-04", true, 1, 1), cell("control", "control", "2027-01-15", true, 1, 0)];
      expect(blockOf(withArms(5, ...one), at("2027-01-17T02:30:00Z")).some((l) => l.includes("0 control and 1 treatment followed for 7 days, 1 record not followed for 7 days yet;"))).toBe(true);
    });

    it("adds the late read from the day after 01-30: every first day whose 7 days end by the hard stop", () => {
      const late = [...rows, cell("control", "control", "2027-02-19", true, 10, 1), cell("control", "control", "2027-02-20", true, 900, 900), cell("treatment", "treatment", "2027-02-19", true, 10, 5)];
      const c = build(withArms(5, ...late), at("2027-02-28T02:30:00Z"), opts).save_lab;
      expect(c.decided).toMatchObject({ control: { records: 120 }, treatment: { records: 125 } }); // the 01-30 read's own records stay as they were
      expect(c.late).toMatchObject({ to: "2027-02-19", pending: 0, control: { records: 130, later: 13 }, treatment: { records: 165, later: 70 } });
      expect(blockOf(withArms(5, ...late), at("2027-02-28T02:30:00Z")).some((l) => l.startsWith("Late read (first days 01-04 to 02-19, networks flagged 12-15 to 12-18): 130 control and 165 treatment"))).toBe(true);
      const page = blockOf(withArms(5, ...late), at("2027-02-28T02:30:00Z"));
      expect(page.some((l) => /^Late read within the jar's control arm: holding a lab key [^;]+; later day 10\.0% \(6 of 60\) control, 43\.3% \(39 of 90\) treatment/.test(l))).toBe(true);
      expect(page.some((l) => /^Late read within the jar's treatment arm: holding a lab key [^;]+; later day 10\.0% \(7 of 70\) control, 41\.3% \(31 of 75\) treatment/.test(l))).toBe(true);
      expect(build(withArms(5, ...late), at("2027-01-31T02:30:00Z"), opts).save_lab.late).toBeNull();
      expect(build(withArms(5, ...late), at("2027-01-31T15:00:00Z"), opts).save_lab.late).not.toBeNull();
    });
  });

  it("says so while there is no record yet, with the networks flagged so far", () => {
    expect(blockOf(withArms(0))).toEqual([TITLE, "Since 12-15 on 0 flagged networks: no records yet."]);
    expect(blockOf(withArms(3))).toEqual([TITLE, "Since 12-15 on 3 flagged networks: no records yet."]);
    // Rows that count nothing are no record either.
    expect(blockOf(withArms(1, { arm: "control", records: 0, keyed: 0, opened: 0, later: 0 }))).toEqual([TITLE, "Since 12-15 on 1 flagged network: no records yet."]);
  });

  it("leaves the difference out until an arm has a share between 0 and 100%", () => {
    const tail = (raw: Raw) => blockOf(raw).at(-3);
    // One arm alone: the other has no share at all.
    expect(blockOf(withArms(2, { arm: "treatment", records: 3, keyed: 1, opened: 0, later: 0 })).slice(1)).toEqual([
      "Since 12-15 on 2 flagged networks: 0 control and 3 treatment activated new records.",
      "Holding a lab key: - control, 33.3% treatment (this week's bar: 30% in treatment).",
      "Opened again by key: 0 control, 0 treatment.",
      "Played on a later day within 7 days: - (0 of 0) control, 0.0% (0 of 3) treatment.",
      ...RULE,
    ]);
    // On the first days no record has a later day: 0% in both arms is not a difference of exactly 0.
    const first = withArms(4, { arm: "control", records: 25, keyed: 2, opened: 0, later: 0 }, { arm: "treatment", records: 30, keyed: 9, opened: 0, later: 0 });
    expect(tail(first)).toBe("Played on a later day within 7 days: 0.0% (0 of 25) control, 0.0% (0 of 30) treatment.");
    expect(build(first, now, opts).save_lab.later_difference).toBeNull();
    // One record with a later day is enough for an interval, a wide one.
    const second = withArms(4, { arm: "control", records: 25, keyed: 2, opened: 0, later: 0 }, { arm: "treatment", records: 30, keyed: 9, opened: 1, later: 1 });
    expect(tail(second)).toBe("Played on a later day within 7 days: 0.0% (0 of 25) control, 3.3% (1 of 30) treatment, difference +3.3 points (95% interval -3.2 to +9.9).");
  });

  it("names the 30% bar as this week's through the first week, and as the first week's after it", () => {
    const keys = (nowMs: number) => blockOf(running, nowMs)[2];
    expect(keys(at("2026-12-16T15:00:00Z"))).toBe("Holding a lab key: 10.0% control, 35.0% treatment, gap +25.0 points (this week's bar: 30% in treatment).");
    // Sunday 12-20: local days are complete through Saturday 12-19, the day of the read.
    expect(keys(at("2026-12-20T15:00:00Z"))).toBe("Holding a lab key: 10.0% control, 35.0% treatment, gap +25.0 points (this week's bar: 30% in treatment).");
    expect(keys(at("2026-12-21T15:00:00Z"))).toBe("Holding a lab key: 10.0% control, 35.0% treatment, gap +25.0 points (the first week's bar was 30% in treatment).");
    expect(keys(at("2027-01-30T15:00:00Z"))).toBe("Holding a lab key: 10.0% control, 35.0% treatment, gap +25.0 points (the first week's bar was 30% in treatment).");
  });

  it("prints one line while it has no start day or cannot be read, and says when it is switched off", () => {
    expect(blockOf(empty)).toEqual(["Experiment: not saved is switched on, but SAVE_LAB_FROM in scripts/analytics/checkin.ts is not set."]);
    expect(build(empty, now, opts).save_lab).toMatchObject({ enabled: true, from: null });
    const unread: Raw = { ...empty, saveLab: { from: "2026-12-15", error: 'relation "alchemy.forgetful_nets" does not exist' } };
    expect(blockOf(unread)).toEqual(['Experiment: not saved is not yet readable (relation "alchemy.forgetful_nets" does not exist).']);
    expect(blockOf(running)).toHaveLength(7);
    SAVE_LAB.enabled = false;
    expect(blockOf(empty)).toEqual(["Experiment: not saved is built and switched off."]);
    // The start day stays once it is off again, and so do its reads.
    expect(blockOf(running).slice(-4)).toEqual([
      "Played on a later day within 7 days: 4.0% (6 of 150) control, 17.5% (28 of 160) treatment, difference +13.5 points (95% interval +6.8 to +20.2).",
      ...RULE,
      "It is switched off now (SAVE_LAB.enabled in server/game/arm.ts).",
    ]);
    expect(blockOf(withArms(2))).toEqual([TITLE, "Since 12-15 on 2 flagged networks: no records yet.", "It is switched off now (SAVE_LAB.enabled in server/game/arm.ts)."]);
  });
});

describe("the night jar", () => {
  // Saturday 2026-12-19, 15:00 UTC: local days are complete through Friday 12-18.
  const now = at("2026-12-19T15:00:00Z");
  const opts = { weeks: 4, imageCap: 2_000, openaiDailyUsd: 16.5 };
  const index = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY;
  const stat = (name: string, day: string, count: number) => ({ key: `stat:${name}:${index(day)}`, count });
  const lines = (page: string) => page.split("\n").map((l) => l.replace(/\s+/g, " ").trim());
  const empty: Raw = { cohort: [], activity: [], schools: [], counters: [], recipes: [], worldFirsts: [], artPlayers: [], reports: [], switches: [], keyLabs: [], neverEmpty: null, ga: null, gaNote: null };
  const mechanism: JarMechanism = { eligible: 400, planted: 180, set: 230, opened: 95, openedEarly: 3, later: 110, laterOpened: 88, openers: 90, again: 63, off: false };
  const nothing: JarMechanism = { eligible: 0, planted: 0, set: 0, opened: 0, openedEarly: 0, later: 0, laterOpened: 0, openers: 0, again: 0, off: false };
  const cell = (day0: string, arm: string, neverEmpty: string, players: number, later: number, planted = 0): JarCohortCell => ({ day0, arm, neverEmpty, players, later, planted });
  // Two first days, each arm of the jar in each arm of never empty-handed: 250 control and 260 treatment players.
  const cohort = [
    cell("2026-12-16", "control", "control", 60, 12),
    cell("2026-12-16", "control", "treatment", 65, 13),
    cell("2026-12-16", "treatment", "control", 64, 16, 30),
    cell("2026-12-16", "treatment", "treatment", 66, 18, 33),
    cell("2026-12-17", "control", "control", 62, 12),
    cell("2026-12-17", "control", "treatment", 63, 13),
    cell("2026-12-17", "treatment", "control", 65, 15, 31),
    cell("2026-12-17", "treatment", "treatment", 65, 16, 32),
  ];
  const day0: JarDay0[] = [
    { arm: "control", players: 330, found_median: 50 },
    { arm: "treatment", players: 340, found_median: 54 },
  ];
  // 245 jars set and 5 plantings refused; 100 jars opened, 4 of them short.
  const counted = [stat("jar:set", "2026-12-16", 100), stat("jar:set", "2026-12-17", 145), stat("jar:refused", "2026-12-16", 5), stat("jar:opened", "2026-12-17", 100), stat("jar:short", "2026-12-17", 4)];
  const withJar = (jar: Partial<{ mechanism: JarMechanism; cohort: JarCohortCell[]; day0: JarDay0[]; covariates: JarCovariateCell[] }> = {}, counters: Raw["counters"] = counted): Raw => ({
    ...empty,
    counters,
    nightJar: { from: "2026-12-16", mechanism, cohort, day0, ...jar },
  });
  const running = withJar();
  const none = { players: 0, later: 0, later_pct: null, planted_day0: 0, planted_day0_pct: null };
  const TITLE = "Experiment: night jar (decided on new players of 01-04 to 02-12, read Sat 02-27; futility read Sat 01-23)";
  /** The rule of the decision (amended 2026-12-19), the last line of the block. */
  const RULE =
    "Rule on Sat 02-27: keep at an adjusted difference of +1.5 points or more, if 40%+ of treatment players planted on day 0 and 80%+ of returning owners opened; otherwise remove it. " +
    "Harm stop from Sat 01-23, each Saturday: stop at -2.0 or lower. Adjusted for device, a first day begun in US school hours (13-21 UTC), source (search, classroom platform, direct, other) and weekday; " +
    "least squares, errors clustered by creation network (HC1 under 30 networks). First days with under 4 school days of follow-up are read apart.";
  /** The day-0 line of a block. */
  const day0Line = (lines: string[]) => lines.find((l) => l.startsWith("Day 0 discoveries"));
  const LINES = [
    TITLE,
    "Since 12-16: 400 treatment players with 25+ elements, 180 planted (45.0%; this week's bar 40%).",
    "Jars: 230 set, 95 opened (opened within 6 hours: 3); of 110 whose owner combined on a later day, 88 opened (80.0%; bar 80%); 63 players planted again after opening (70.0% of 90 who opened; bar 60%); refused 5 of 250 plantings (2.0%; bar under 3%), short 4 of 100 openings (4.0%).",
    "New players with 20+ discoveries on day 0 (250 control, 260 treatment): a later combining day within 7 days 20.0% and 25.0%, difference +5.0 points (95% interval -2.2 to +12.2).",
    "Day 0 discoveries by combining, median: 50 control, 54 treatment (treatment +8.0%; harm screen: within 15%).",
    "Decision cohort: no first day of 01-04 to 02-12 yet.",
    RULE,
  ];
  /** The experiment's lines: from its title to the next blank line or the next experiment. */
  const block = (page: string[]) => {
    const from = page.findIndex((l) => l.startsWith("Experiment: night jar"));
    const end = page.findIndex((l, i) => i > from && (l === "" || l.startsWith("Experiment:")));
    return page.slice(from, end === -1 ? undefined : end);
  };
  const blockOf = (raw: Raw, nowMs = now) => block(lines(render(build(raw, nowMs, opts))));

  // The Night Jar is on, never empty-handed and not saved off, whatever they ship as: a test of the other state sets it.
  beforeEach(() => {
    NIGHT_JAR.enabled = true;
    NEVER_EMPTY.enabled = false;
    SAVE_LAB.enabled = false;
  });
  afterEach(() => {
    NIGHT_JAR.enabled = JAR_SHIPPED_ON;
    NEVER_EMPTY.enabled = SHIPPED_ON;
    SAVE_LAB.enabled = SAVE_SHIPPED_ON;
  });

  it("adds the cohort's cells up by arm of the jar, with the difference of the later shares", () => {
    const all = jarArms(cohort);
    expect(all.control).toEqual({ players: 250, later: 50, later_pct: 20, planted_day0: 0, planted_day0_pct: 0 });
    expect(all.treatment).toEqual({ players: 260, later: 65, later_pct: 25, planted_day0: 126, planted_day0_pct: 48.5 });
    // The interval of two shares, as for not saved: 1.96 × √(p₁q₁ / (n₁ − 1) + p₂q₂ / (n₂ − 1)), in points.
    const half = 100 * 1.96 * Math.sqrt((0.2 * 0.8) / 249 + (0.25 * 0.75) / 259);
    expect(half).toBeCloseTo(7.245, 3);
    expect(all.later_difference).toEqual({ diff: expect.closeTo(5, 10), low: expect.closeTo(5 - half, 10), high: expect.closeTo(5 + half, 10) });
    // No cell is no player: no share and no difference. One arm alone has no difference either.
    expect(jarArms([])).toEqual({ control: none, treatment: none, later_difference: null });
    expect(jarArms(cohort.filter((c) => c.arm === "treatment"))).toMatchObject({ control: none, treatment: { players: 260, later: 65 }, later_difference: null });
    // On the first days no player has a later day: 0% in both arms is not a difference of exactly 0.
    const first = [cell("2026-12-16", "control", "control", 25, 0), cell("2026-12-16", "treatment", "control", 30, 0, 12)];
    expect(jarArms(first)).toMatchObject({ control: { later_pct: 0 }, treatment: { later_pct: 0, planted_day0_pct: 40 }, later_difference: null });
    // One player with a later day is enough for an interval, a wide one.
    const second = jarArms([first[0]!, { ...first[1]!, later: 1 }]).later_difference!;
    expect([second.diff, second.low, second.high].map((v) => Math.round(v * 10) / 10)).toEqual([3.3, -3.2, 9.9]);
  });

  it("builds the mechanism's shares, the counters, both arms, the medians and the experiment's record", () => {
    const c = build(running, now, opts);
    const noArms = { control: none, treatment: none, later_difference: null };
    expect(c.night_jar).toEqual({
      enabled: true,
      from: "2026-12-16",
      unread: null,
      switched_off: false,
      // opened_early is the tripwire: jars opened less than 6 hours after they were set.
      mechanism: { eligible: 400, planted: 180, planted_pct: 45, jars_set: 230, jars_opened: 95, opened_early: 3, later: 110, later_opened: 88, later_opened_pct: 80, openers: 90, again: 63, again_pct: 70 },
      // Refused is of the plantings tried, 245 set and 5 refused; short is of the 100 openings.
      counters: { set: 245, opened: 100, refused: 5, short: 4, refused_pct: 2, short_pct: 4 },
      control: { players: 250, later: 50, later_pct: 20, planted_day0: 0, planted_day0_pct: 0 },
      treatment: { players: 260, later: 65, later_pct: 25, planted_day0: 126, planted_day0_pct: 48.5 },
      later_difference: { diff: expect.closeTo(5, 6), low: expect.closeTo(-2.245, 3), high: expect.closeTo(12.245, 3) },
      // These cells carry no covariates: no adjusted difference.
      later_adjusted: null,
      day0: { control: day0[0], treatment: day0[1], median_gap_pct: 8 },
      // No first day of December is one the decision is read on.
      decided: { ...noArms, later_adjusted: null, never_empty_control: noArms, never_empty_treatment: noArms, short_follow_up: { days: [], ...noArms }, pending: { days: [], players: 0 } },
      // Nothing to read the rule on yet; the harm stop is not read before 01-23.
      rule: { planted_pct: null, opened_pct: null, bars_met: false, keep: null, harm_stop: false },
      cohort_days: cohort.map((x) => ({ day0: x.day0, arm: x.arm, never_empty: x.neverEmpty, players: x.players, later: x.later, planted_day0: x.planted })),
      plan: {
        mechanismRead: "2026-12-19",
        plantedGoPct: 40,
        plantedStopPct: 25,
        openedBarPct: 80,
        againBarPct: 60,
        refusedMaxPct: 3,
        harmMedianPct: 15,
        futilityRead: "2027-01-23",
        futilityPlantedPct: 40,
        // The rule of 2026-12-19: +1.5 adjusted to keep, -2.0 adjusted to stop from 01-23.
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
        // A later day counts 8 hours on by the server's clock; the tripwire is a jar opened within 6.
        laterHours: 8,
        tripwireHours: 6,
      },
    });
    expect(c.stats.jar).toHaveLength(5); // the daily stats are in --json too
    // The counters are read whatever the table says, and every day of them counts.
    const counters = build({ ...empty, counters: counted }, now, opts).night_jar;
    expect(counters).toMatchObject({ from: null, mechanism: null, counters: { set: 245, opened: 100, refused: 5, short: 4, refused_pct: 2, short_pct: 4 } });
    expect(build(empty, now, opts).night_jar.counters).toEqual({ set: 0, opened: 0, refused: 0, short: 0, refused_pct: null, short_pct: null });
    // A refused planting is one of the plantings tried: 10 refused beside 30 set is a quarter of them.
    const refused = build({ ...empty, counters: [stat("jar:set", "2026-12-16", 30), stat("jar:refused", "2026-12-17", 10)] }, now, opts).night_jar.counters;
    expect(refused).toEqual({ set: 30, opened: 0, refused: 10, short: 0, refused_pct: 25, short_pct: null });
    // While it has no start day, or could not be read, there are no reads.
    const unread = build({ ...empty, nightJar: { from: "2026-12-16", error: "no such table" } }, now, opts).night_jar;
    for (const [jar, from, why] of [[build(empty, now, opts).night_jar, null, null], [unread, "2026-12-16", "no such table"]] as const) {
      expect(jar).toMatchObject({ from, unread: why, switched_off: null, mechanism: null, control: null, treatment: null, later_difference: null, later_adjusted: null, decided: null, rule: null, cohort_days: null });
      expect(jar.day0).toEqual({ control: null, treatment: null, median_gap_pct: null });
    }
  });

  it("says how far the treatment arm's day-0 median is from the control arm's", () => {
    const medians = (control: number | null, treatment: number | null): JarDay0[] => [{ arm: "control", players: 330, found_median: control }, { arm: "treatment", players: 340, found_median: treatment }];
    const gap = (control: number | null, treatment: number | null) => build(withJar({ day0: medians(control, treatment) }), now, opts).night_jar.day0.median_gap_pct;
    expect(gap(50, 54)).toBe(8);
    expect(gap(48, 56)).toBe(16.7); // the two arms over the first days 12-07 to 12-14, before anybody had a jar
    expect(gap(50, 42)).toBe(-16);
    expect(gap(50, 50)).toBe(0);
    expect(gap(0, 3)).toBeNull();
    expect(gap(50, null)).toBeNull();
    expect(blockOf(withJar({ day0: medians(48.5, 41) })).find((l) => l.startsWith("Day 0"))).toBe("Day 0 discoveries by combining, median: 48.5 control, 41 treatment (treatment -15.5%; harm screen: within 15%).");
    expect(blockOf(withJar({ day0: medians(50, 50) })).find((l) => l.startsWith("Day 0"))).toBe("Day 0 discoveries by combining, median: 50 control, 50 treatment (treatment +0.0%; harm screen: within 15%).");
    // An arm with no activated new player has no row.
    const alone = withJar({ day0: [day0[1]!] });
    expect(build(alone, now, opts).night_jar.day0).toEqual({ control: null, treatment: day0[1], median_gap_pct: null });
    expect(blockOf(alone).find((l) => l.startsWith("Day 0"))).toBe("Day 0 discoveries by combining, median: - control, 54 treatment.");
  });

  it("reads the decision on the school-day first days of 01-04 to 02-12 only, also within each arm of never empty-handed", () => {
    const january = [
      cell("2027-01-03", "control", "control", 9, 9), // the Sunday before the first of them
      cell("2027-01-04", "control", "control", 100, 28),
      cell("2027-01-04", "control", "treatment", 100, 32),
      cell("2027-01-04", "treatment", "control", 105, 36, 50),
      cell("2027-01-09", "treatment", "control", 7, 7, 7), // a Saturday
      cell("2027-01-18", "control", "treatment", 8, 8), // Martin Luther King Jr. Day
      cell("2027-02-08", "treatment", "treatment", 115, 41, 60), // its 7 days hold 4 school days before Presidents' week
      cell("2027-02-10", "control", "control", 12, 2), // its 7 days hold 2: read apart
      cell("2027-02-16", "treatment", "treatment", 6, 6, 6), // a school day after the last of them
    ];
    const c = build(withJar({ cohort: january }), at("2027-02-27T15:00:00Z"), opts).night_jar;
    // The page's line reads every first day since the experiment's first.
    expect(c.control).toMatchObject({ players: 229, later: 79 });
    expect(c.treatment).toMatchObject({ players: 233, later: 90, planted_day0: 123 });
    expect(c.cohort_days).toHaveLength(9);
    expect(c.decided).toEqual({
      control: { players: 200, later: 60, later_pct: 30, planted_day0: 0, planted_day0_pct: 0 },
      treatment: { players: 220, later: 77, later_pct: 35, planted_day0: 110, planted_day0_pct: 50 },
      later_difference: { diff: expect.closeTo(5, 6), low: expect.closeTo(-3.969, 3), high: expect.closeTo(13.969, 3) },
      later_adjusted: null, // these cells carry no covariates
      never_empty_control: {
        control: { players: 100, later: 28, later_pct: 28, planted_day0: 0, planted_day0_pct: 0 },
        treatment: { players: 105, later: 36, later_pct: 34.3, planted_day0: 50, planted_day0_pct: 47.6 },
        later_difference: { diff: expect.closeTo(6.286, 3), low: expect.closeTo(-6.421, 3), high: expect.closeTo(18.992, 3) },
      },
      never_empty_treatment: {
        control: { players: 100, later: 32, later_pct: 32, planted_day0: 0, planted_day0_pct: 0 },
        treatment: { players: 115, later: 41, later_pct: 35.7, planted_day0: 60, planted_day0_pct: 52.2 },
        later_difference: { diff: expect.closeTo(3.652, 3), low: expect.closeTo(-9.066, 3), high: expect.closeTo(16.37, 3) },
      },
      // Presidents' week: some districts break 02-15 to 02-19, so a first day of 02-09 to 02-12 is read apart.
      short_follow_up: {
        days: ["2027-02-10"],
        control: { players: 12, later: 2, later_pct: 16.7, planted_day0: 0, planted_day0_pct: 0 },
        treatment: { players: 0, later: 0, later_pct: null, planted_day0: 0, planted_day0_pct: null },
        later_difference: null,
      },
      pending: { days: [], players: 0 },
    });
    expect(blockOf(withJar({ cohort: january }), at("2027-02-27T15:00:00Z"))).toContain(
      "Read apart (under 4 school days in the 7 after day 0: 02-10): later day 16.7% control, - treatment (12 and 0 players).",
    );
  });

  it("leaves out of the decision, and of the harm stop, a first day whose 7 days of follow-up are not over", () => {
    // Saturday 01-23: local days are complete through Fri 01-22, so a first day up to 01-15 has
    // its 7 days; 01-19 to 01-22 are pending.
    const cells = [
      cell("2027-01-15", "control", "control", 100, 30),
      cell("2027-01-15", "treatment", "control", 100, 35, 50),
      cell("2027-01-19", "control", "control", 50, 5),
      cell("2027-01-22", "treatment", "control", 60, 0, 30),
    ];
    const c = build(withJar({ cohort: cells }), at("2027-01-23T15:00:00Z"), opts).night_jar;
    expect(c.decided).toMatchObject({ control: { players: 100, later: 30 }, treatment: { players: 100, later: 35 }, pending: { days: ["2027-01-19", "2027-01-22"], players: 110 } });
    expect(blockOf(withJar({ cohort: cells }), at("2027-01-23T15:00:00Z"))).toContain(
      "Not yet followed (the 7 days after day 0 are not over: 01-19, 01-22): 110 players, not in the decision yet.",
    );
    // A week later both have their 7 days and join.
    const later = build(withJar({ cohort: cells }), at("2027-01-30T15:00:00Z"), opts).night_jar;
    expect(later.decided).toMatchObject({ control: { players: 150 }, treatment: { players: 160 }, pending: { days: [], players: 0 } });
  });

  it("counts the school days of a first day's follow-up, a break of some districts aside", () => {
    expect(followUpSchoolDays("2027-01-04")).toBe(5); // Tue to Fri, then Mon
    expect(followUpSchoolDays("2027-01-12")).toBe(4); // Martin Luther King Jr. Day is closed
    expect(followUpSchoolDays("2027-02-08")).toBe(4); // 02-09 to 02-12; 02-15 is closed
    expect(["2027-02-09", "2027-02-10", "2027-02-11", "2027-02-12"].map(followUpSchoolDays)).toEqual([3, 2, 1, 0]);
    expect(followUpSchoolDays("2026-12-17")).toBe(1); // the winter break: 12-18 only
  });

  it("prints the block: the players who planted, the jars, the later days by arm and the day-0 medians", () => {
    expect(blockOf(running)).toEqual(LINES);
    // Its own block after the one lines of the other two, which have no start day here, and it ends the page.
    const page = render(build(running, now, opts)).split("\n");
    const title = page.indexOf(TITLE);
    expect(page.slice(title - 4, title)).toEqual([
      "Your school today, last 7 days: none yet.",
      "Experiment: never empty-handed is built and switched off.",
      "Experiment: not saved is built and switched off.",
      "",
    ]);
    expect(page.slice(title + 1)).toEqual(LINES.slice(1).map((l) => `  ${l}`));
    expect(blockOf(withJar({ mechanism: { ...nothing, eligible: 1, planted: 1 } }))[1]).toBe("Since 12-16: 1 treatment player with 25+ elements, 1 planted (100.0%; this week's bar 40%).");
    // Thousands get their comma, a difference below zero its sign, and one of a kind its singular.
    const worse = withJar(
      {
        mechanism: { eligible: 2_400, planted: 480, set: 1_500, opened: 1_100, openedEarly: 1_050, later: 1_250, laterOpened: 500, openers: 1_000, again: 1, off: false },
        cohort: [cell("2026-12-16", "control", "control", 1_200, 300), cell("2026-12-16", "treatment", "control", 1_000, 200, 150)],
        day0: [{ arm: "control", players: 1_500, found_median: 48.5 }, { arm: "treatment", players: 1_400, found_median: 47 }],
      },
      [stat("jar:set", "2026-12-16", 1), stat("jar:opened", "2026-12-17", 1), stat("jar:short", "2026-12-17", 1)],
    );
    expect(blockOf(worse).slice(1)).toEqual([
      "Since 12-16: 2,400 treatment players with 25+ elements, 480 planted (20.0%; this week's bar 40%).",
      "Jars: 1,500 set, 1,100 opened (opened within 6 hours: 1,050); of 1,250 whose owner combined on a later day, 500 opened (40.0%; bar 80%); 1 player planted again after opening (0.1% of 1,000 who opened; bar 60%); refused 0 of 1 planting (0.0%; bar under 3%), short 1 of 1 opening (100.0%).",
      "New players with 20+ discoveries on day 0 (1,200 control, 1,000 treatment): a later combining day within 7 days 25.0% and 20.0%, difference -5.0 points (95% interval -8.5 to -1.5).",
      "Day 0 discoveries by combining, median: 48.5 control, 47 treatment (treatment -3.1%; harm screen: within 15%).",
      "Decision cohort: no first day of 01-04 to 02-12 yet.",
      RULE,
    ]);
  });

  it("stands apart from the blocks of the other experiments, each after a blank line", () => {
    const saveLab = { from: "2026-12-15", networks: 2, arms: [] };
    const all: Raw = { ...running, neverEmpty: { from: "2026-12-07", yield: [], day0: [] }, saveLab, gaNote: "No Google key, so the two GA rows are left out." };
    const page = render(build(all, now, opts)).split("\n");
    const title = page.indexOf(TITLE);
    expect(page.slice(title - 3, title)).toEqual(["  Since 12-15 on 2 flagged networks: no records yet.", "  It is switched off now (SAVE_LAB.enabled in server/game/arm.ts).", ""]);
    // The notes follow it, after a blank line.
    expect(page.slice(title + 7)).toEqual(["", "Note: No Google key, so the two GA rows are left out."]);
    // One line of it stands apart from a block before it, and joins the list when the others have one line each.
    const unread: Raw = { ...all, nightJar: { from: "2026-12-16", error: "no such table" } };
    expect(render(build(unread, now, opts)).split("\n").slice(-5)).toEqual([
      "  It is switched off now (SAVE_LAB.enabled in server/game/arm.ts).",
      "",
      "Experiment: night jar is not yet readable (no such table).",
      "",
      "Note: No Google key, so the two GA rows are left out.",
    ]);
    expect(render(build({ ...empty, nightJar: { from: "2026-12-16", error: "no such table" } }, now, opts)).split("\n").slice(-4)).toEqual([
      "Your school today, last 7 days: none yet.",
      "Experiment: never empty-handed is built and switched off.",
      "Experiment: not saved is built and switched off.",
      "Experiment: night jar is not yet readable (no such table).",
    ]);
  });

  it("prints zeros and dashes before anything is counted, and leaves the difference out until an arm has a share between 0 and 100%", () => {
    expect(blockOf(withJar({ mechanism: nothing, cohort: [], day0: [] }, []))).toEqual([
      TITLE,
      "Since 12-16: 0 treatment players with 25+ elements, 0 planted (-; this week's bar 40%).",
      "Jars: 0 set, 0 opened (opened within 6 hours: 0); of 0 whose owner combined on a later day, 0 opened (-; bar 80%); 0 players planted again after opening (- of 0 who opened; bar 60%); refused 0 of 0 plantings (-; bar under 3%), short 0 of 0 openings (-).",
      "New players with 20+ discoveries on day 0 (0 control, 0 treatment): a later combining day within 7 days - and -.",
      "Day 0 discoveries by combining, median: - control, - treatment.",
      "Decision cohort: no first day of 01-04 to 02-12 yet.",
      RULE,
    ]);
    const cohortLine = (cells: JarCohortCell[]) => blockOf(withJar({ cohort: cells }))[3];
    // One arm alone: the other has no share at all.
    expect(cohortLine([cell("2026-12-16", "treatment", "control", 3, 0, 2)])).toBe(
      "New players with 20+ discoveries on day 0 (0 control, 3 treatment): a later combining day within 7 days - and 0.0%.",
    );
    // On the first days no player has a later day yet.
    const first = [cell("2026-12-16", "control", "control", 25, 0), cell("2026-12-16", "treatment", "control", 30, 0, 12)];
    expect(cohortLine(first)).toBe("New players with 20+ discoveries on day 0 (25 control, 30 treatment): a later combining day within 7 days 0.0% and 0.0%.");
    expect(cohortLine([first[0]!, { ...first[1]!, later: 1 }])).toBe(
      "New players with 20+ discoveries on day 0 (25 control, 30 treatment): a later combining day within 7 days 0.0% and 3.3%, difference +3.3 points (95% interval -3.2 to +9.9).",
    );
  });

  it("names the 40% bar as this week's through the first week, and as the first week's after it", () => {
    const planted = (nowMs: number) => blockOf(running, nowMs)[1];
    expect(planted(at("2026-12-17T15:00:00Z"))).toBe(LINES[1]);
    // Sunday 12-20: local days are complete through Saturday 12-19, the day of the read.
    expect(planted(at("2026-12-20T15:00:00Z"))).toBe(LINES[1]);
    expect(planted(at("2026-12-21T15:00:00Z"))).toBe("Since 12-16: 400 treatment players with 25+ elements, 180 planted (45.0%; the first week's bar was 40%).");
    expect(planted(at("2027-02-27T15:00:00Z"))).toBe("Since 12-16: 400 treatment players with 25+ elements, 180 planted (45.0%; the first week's bar was 40%).");
  });

  it("prints one line while it has no start day or cannot be read, and says when it is switched off, by the flag or by the meta row", () => {
    expect(blockOf(empty)).toEqual(["Experiment: night jar is switched on, but NIGHT_JAR_FROM in scripts/analytics/checkin.ts is not set."]);
    expect(build(empty, now, opts).night_jar).toMatchObject({ enabled: true, from: null });
    const unread: Raw = { ...empty, nightJar: { from: "2026-12-16", error: 'relation "alchemy.jars" does not exist' } };
    expect(blockOf(unread)).toEqual(['Experiment: night jar is not yet readable (relation "alchemy.jars" does not exist).']);
    // The row 'jar:off' in the meta table switches it off with no deploy: the flag still says on.
    const byRow = withJar({ mechanism: { ...mechanism, off: true } });
    expect(build(byRow, now, opts).night_jar).toMatchObject({ enabled: true, switched_off: true });
    expect(blockOf(byRow)).toEqual([...LINES, "It is switched off now (the row 'jar:off' in the meta table)."]);
    NIGHT_JAR.enabled = false;
    expect(blockOf(empty)).toEqual(["Experiment: night jar is built and switched off."]);
    // The start day stays once it is off again, and so do its reads.
    expect(blockOf(running)).toEqual([...LINES, "It is switched off now (NIGHT_JAR.enabled in server/game/arm.ts)."]);
    expect(blockOf(byRow).slice(-2)).toEqual(["It is switched off now (NIGHT_JAR.enabled in server/game/arm.ts).", "It is switched off now (the row 'jar:off' in the meta table)."]);
  });

  describe("the rule of 2026-12-19: an adjusted difference, the January bars and a harm stop", () => {
    it("is the raw difference when no covariate varies, with HC1 errors under 30 networks", () => {
      const fit = olsArm([{ x: [1, 0], n: 200, ones: 40, cluster: 1 }, { x: [1, 1], n: 200, ones: 60, cluster: 2 }], 30)!;
      expect(fit.diff).toBeCloseTo(10, 10);
      // HC1 of a 0/1 arm: N / (N − 2) × (p₁q₁ / n₁ + p₀q₀ / n₀), in points.
      expect(fit.se).toBeCloseTo(100 * Math.sqrt((400 / 398) * ((0.2 * 0.8) / 200 + (0.3 * 0.7) / 200)), 8);
      expect(fit).toMatchObject({ errors: "hc1", players: 400, clusters: 2, columns: 2 });
      // No arm, or no player in one: nothing to fit.
      expect(olsArm([{ x: [1, 0], n: 200, ones: 40, cluster: 1 }], 30)).toBeNull();
      expect(olsArm([], 30)).toBeNull();
    });

    it("finds the effect within strata when the arms are spread unevenly across them, and drops a column the others fix", () => {
      // Stratum A: 20% to 30%; stratum B: 60% to 70%. Treatment sits mostly in B, so the raw gap is +30.
      const cells = [
        { x: [1, 0, 0], n: 300, ones: 60, cluster: 1 },
        { x: [1, 1, 0], n: 100, ones: 30, cluster: 2 },
        { x: [1, 0, 1], n: 100, ones: 60, cluster: 3 },
        { x: [1, 1, 1], n: 300, ones: 210, cluster: 4 },
      ];
      expect(olsArm(cells.map((c) => ({ ...c, x: c.x.slice(0, 2) })), 30)!.diff).toBeCloseTo(30, 8);
      expect(olsArm(cells, 30)!.diff).toBeCloseTo(10, 8);
      // A dummy for A beside the one for B is the intercept again: it drops out, and nothing changes.
      const both = olsArm(cells.map((c) => ({ ...c, x: [...c.x, 1 - c.x[2]!] })), 30)!;
      expect(both.columns).toBe(3);
      expect(both.diff).toBeCloseTo(10, 8);
      expect(both.se).toBeCloseTo(olsArm(cells, 30)!.se, 8);
      // A level nobody has is a column of zeros: it drops out too.
      expect(olsArm(cells.map((c) => ({ ...c, x: [...c.x, 0] })), 30)).toMatchObject({ columns: 3, diff: expect.closeTo(10, 8) });
    });

    it("clusters by network from 30 networks: one player a network reads as HC1, a class that moves together reads wider", () => {
      // 40 players in each arm, a quarter of control and half of treatment with the outcome.
      const players = Array.from({ length: 80 }, (_, i) => ({ x: [1, i < 40 ? 0 : 1], n: 1, ones: i < 40 ? Number(i % 4 === 0) : Number(i % 2 === 0), cluster: i }));
      const alone = olsArm(players, 30)!;
      const unclustered = olsArm(players.map((p) => ({ ...p, cluster: 0 })), 30)!;
      expect([alone.errors, unclustered.errors]).toEqual(["network", "hc1"]);
      expect(alone.diff).toBeCloseTo(25, 8);
      expect(alone.se).toBeCloseTo(unclustered.se, 8);
      // Two players a network with the same outcome: 40 networks, each a pair that moves together.
      const sorted = [...players].sort((a, b) => a.x[1]! - b.x[1]! || a.ones - b.ones);
      const pairs = olsArm(sorted.map((p, i) => ({ ...p, cluster: Math.floor(i / 2) })), 30)!;
      expect(pairs).toMatchObject({ errors: "network", clusters: 40, diff: expect.closeTo(25, 8) });
      expect(pairs.se / alone.se).toBeGreaterThan(1.3);
    });

    /** A January cohort: 40 networks of 5 players in each arm, half on each of two first days. */
    const january = (treatmentOnes: (i: number) => number) => {
      const covariates: JarCovariateCell[] = [];
      for (const arm of ["control", "treatment"]) {
        for (let i = 0; i < 40; i++) {
          const odd = i % 2 === 1;
          const ones = arm === "control" ? (i < 20 ? 2 : 1) : treatmentOnes(i);
          covariates.push({ day0: odd ? "2027-01-05" : "2027-01-04", arm, device: odd ? "ipad" : "chromebook", schoolHours: !odd, source: odd ? "direct" : "search", net: covariates.length, players: 5, later: ones });
        }
      }
      const cells = covariates.map((x) => cell(x.day0, x.arm, "control", x.players, x.later, x.arm === "treatment" ? 3 : 0));
      return { covariates, cohort: cells };
    };

    it("adjusts for device, school hours, source and weekday, and is null until both arms have two players", () => {
      // Control 30%, treatment 35% (2 of 5 in 30 networks, 1 in 10), the same in every covariate.
      const { covariates } = january((i) => (Math.floor(i / 2) < 15 ? 2 : 1));
      const fit = adjustedGap(covariates)!;
      expect(fit).toMatchObject({ diff: expect.closeTo(5, 8), errors: "network", players: 400, clusters: 80 });
      // The two first days, devices, hours and sources go together here: one column stands for all.
      expect(fit.columns).toBe(3);
      expect([fit.low, fit.high]).toEqual([expect.closeTo(5 - 1.96 * fit.se, 8), expect.closeTo(5 + 1.96 * fit.se, 8)]);
      // A device that sends the arms apart: chromebooks 20% to 30%, iPads 60% to 70%, treatment mostly on iPads.
      const confounded: JarCovariateCell[] = [
        { day0: "2027-01-04", arm: "control", device: "chromebook", schoolHours: true, source: "search", net: 1, players: 300, later: 60 },
        { day0: "2027-01-04", arm: "treatment", device: "chromebook", schoolHours: true, source: "search", net: 2, players: 100, later: 30 },
        { day0: "2027-01-04", arm: "control", device: "ipad", schoolHours: true, source: "search", net: 3, players: 100, later: 60 },
        { day0: "2027-01-04", arm: "treatment", device: "ipad", schoolHours: true, source: "search", net: 4, players: 300, later: 210 },
      ];
      expect(jarArms(confounded.map((x) => cell(x.day0, x.arm, "control", x.players, x.later))).later_difference!.diff).toBeCloseTo(30, 8);
      expect(adjustedGap(confounded)).toMatchObject({ diff: expect.closeTo(10, 8), errors: "hc1", clusters: 4 });
      expect(adjustedGap(confounded.filter((x) => x.arm === "control"))).toBeNull();
      expect(adjustedGap([...confounded.filter((x) => x.arm === "control"), { ...confounded[1]!, players: 1, later: 1 }])).toBeNull();
      expect(adjustedGap([])).toBeNull();
    });

    it("keeps at +1.5 adjusted when both January bars pass, prints both differences, and stops at -2.0 from 01-23", () => {
      const keepable = january((i) => (Math.floor(i / 2) < 15 ? 2 : 1));
      const bars = { ...mechanism, decidedLater: 50, decidedLaterOpened: 45 };
      const read = at("2027-02-27T15:00:00Z");
      const c = build(withJar({ mechanism: bars, ...keepable }), read, opts).night_jar;
      // 3 of 5 planted in each treatment network: 60%; 45 of 50 returning owners opened: 90%.
      expect(c.rule).toEqual({ planted_pct: 60, opened_pct: 90, bars_met: true, keep: true, harm_stop: false });
      expect(c.decided!.later_adjusted).toMatchObject({ diff: expect.closeTo(5, 8) });
      const se = c.decided!.later_adjusted!.se;
      const block = blockOf(withJar({ mechanism: bars, ...keepable }), read);
      const p = (v: number) => `${v < 0 ? "-" : "+"}${Math.abs(v).toFixed(1)}`;
      expect(block).toContain(
        `Decision cohort so far (200 control, 200 treatment): later day 30.0% and 35.0%, raw +5.0 points (95% interval -4.2 to +14.2), adjusted +5.0 points (95% interval ${p(5 - 1.96 * se)} to ${p(5 + 1.96 * se)}); ` +
          "planted on day 0 60.0% (bar 40%), returning owners opened 90.0% (bar 80%).",
      );
      // The page's line has the adjusted difference too, over every first day.
      expect(block.find((l) => l.startsWith("New players with 20+"))).toMatch(/, difference \+5\.0 points \(95% interval -4\.2 to \+14\.2\), adjusted \+5\.0 points \(95% interval /);
      expect(block.at(-1)).toBe(RULE);
      // A bar missed: 30 of 50 opened. Then no keep, whatever the difference.
      const missed = build(withJar({ mechanism: { ...bars, decidedLaterOpened: 30 }, ...keepable }), read, opts).night_jar.rule;
      expect(missed).toEqual({ planted_pct: 60, opened_pct: 60, bars_met: false, keep: false, harm_stop: false });
      // Harm: treatment 20% against 30%. The stop is read from Sat 01-23 on, not before.
      const harmful = january(() => 1);
      expect(build(withJar({ mechanism: bars, ...harmful }), at("2027-01-22T15:00:00Z"), opts).night_jar.rule).toMatchObject({ keep: false, harm_stop: false });
      const saturday = build(withJar({ mechanism: bars, ...harmful }), at("2027-01-23T15:00:00Z"), opts);
      expect(saturday.night_jar.rule).toMatchObject({ keep: false, harm_stop: true });
      expect(saturday.night_jar.decided!.later_adjusted!.diff).toBeCloseTo(-10, 8);
      expect(lines(render(saturday)).find((l) => l.startsWith("Decision cohort"))).toMatch(/, adjusted -10\.0 points \(95% interval -\d+\.\d to -\d+\.\d\) !; planted on day 0/);
    });

    it("compares the adjusted difference with the line as the page prints it, to one decimal", () => {
      // +1.5 keeps and +1.4 does not; a gap just under 1.5 that prints as +1.5 keeps too, as the page reads it.
      const keepAt = (gap: number) => {
        const cells: JarCovariateCell[] = [
          { day0: "2027-01-04", arm: "control", device: "chromebook", schoolHours: true, source: "search", net: 1, players: 1_000, later: 300 },
          { day0: "2027-01-04", arm: "treatment", device: "chromebook", schoolHours: true, source: "search", net: 2, players: 1_000, later: 300 + 10 * gap },
        ];
        const cohort = cells.map((x) => cell(x.day0, x.arm, "control", x.players, x.later, x.arm === "treatment" ? 500 : 0));
        const mech = { ...mechanism, decidedLater: 10, decidedLaterOpened: 9 };
        return build(withJar({ mechanism: mech, cohort, covariates: cells }), at("2027-02-27T15:00:00Z"), opts).night_jar.rule!.keep;
      };
      expect(keepAt(1.5)).toBe(true);
      expect(keepAt(1.4)).toBe(false);
      expect(keepAt(1.46)).toBe(true);
    });
  });
});

describe("dataChecksLine", () => {
  const clean = { corrupt_cost: 0, broken_recipes: 0, bad_state: 0, challenge_gaps: 0, int4_max: 63_364 };
  it("reads clean when every count is 0 and INT4 values are far from the limit", () => {
    expect(dataChecksLine(clean)).toBe(
      "Data checks: corrupt element costs 0, active recipes with a missing part 0, bad states 0, incomplete challenge days in the next 7 0; largest INT4 value 63,364 (limit 2,147,483,647).",
    );
  });
  it("counts the steps at their designed cap apart, with no mark: they saturate and cannot overflow", () => {
    expect(dataChecksLine({ ...clean, int4_max: 56_838, steps_at_cap: 6 })).toBe(
      "Data checks: corrupt element costs 0, active recipes with a missing part 0, bad states 0, incomplete challenge days in the next 7 0; largest INT4 value 56,838 (limit 2,147,483,647); steps at the cap: 6 rows.",
    );
    expect(dataChecksLine({ ...clean, steps_at_cap: 1 })).toMatch(/; steps at the cap: 1 row\.$/);
    expect(dataChecksLine({ ...clean, steps_at_cap: 0 })).toMatch(/; steps at the cap: 0 rows\.$/);
    // A real overflow in another column is still marked beside them.
    expect(dataChecksLine({ ...clean, int4_max: 300_000_000, steps_at_cap: 6 })).toContain("largest INT4 value 300,000,000 ! (limit 2,147,483,647); steps at the cap: 6 rows.");
  });
  it("marks a failing count and an INT4 value past a tenth of the range", () => {
    const line = dataChecksLine({ ...clean, corrupt_cost: 3_747, int4_max: 2_094_889_539 });
    expect(line).toContain("corrupt element costs 3,747 !");
    expect(line).toContain("largest INT4 value 2,094,889,539 ! (limit");
    expect(line).not.toContain("missing part 0 !");
  });
  it("says so, marked, when the checks could not be read", () => {
    expect(dataChecksLine({ error: 'relation "alchemy.challenges" does not exist' })).toBe('Data checks: could not be read ! (relation "alchemy.challenges" does not exist).');
  });
});

describe("the avoid-list draw, the proof-of-work draw and keep", () => {
  // Wednesday 2026-12-23, 15:00 UTC: UTC days are complete through Tuesday 12-22.
  const now = at("2026-12-23T15:00:00Z");
  const opts = { weeks: 4, imageCap: 2_000, openaiDailyUsd: 16.5 };
  const index = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY;
  const stat = (name: string, day: string, count: number) => ({ key: `stat:${name}:${index(day)}`, count });
  const empty: Raw = { cohort: [], activity: [], schools: [], counters: [], recipes: [], worldFirsts: [], artPlayers: [], reports: [], switches: [], keyLabs: [], neverEmpty: null, ga: null, gaNote: null };
  /** The line that starts with `start` and the indented lines right under it. */
  const lineOf = (page: string, start: string) => {
    const all = page.split("\n");
    const i = all.findIndex((l) => l.startsWith(start));
    if (i < 0) return [];
    let j = i + 1;
    while (j < all.length && all[j]!.startsWith("  ")) j++;
    return all.slice(i, j);
  };

  it("reads the avoid-list draw by arm, its relative change, and the correction kinds of the latest UTC day", () => {
    const shipped = AVOID_DRAW.enabled;
    AVOID_DRAW.enabled = true; // read as it runs; it ships switched off
    onTestFinished(() => void (AVOID_DRAW.enabled = shipped));
    const raw: Raw = {
      ...empty,
      counters: [
        stat("llm:avoid:first:control", "2026-12-21", 1_000),
        stat("llm:avoid:corrected:control", "2026-12-21", 400),
        stat("llm:avoid:fizzle:control", "2026-12-21", 30),
        stat("llm:avoid:first:treatment", "2026-12-21", 1_000),
        stat("llm:avoid:corrected:treatment", "2026-12-21", 280),
        stat("llm:avoid:fizzle:treatment", "2026-12-21", 25),
        stat("llm:avoid:first:control", "2026-12-22", 1_000),
        stat("llm:avoid:corrected:control", "2026-12-22", 400),
        stat("llm:avoid:first:treatment", "2026-12-22", 1_000),
        stat("llm:avoid:corrected:treatment", "2026-12-22", 320),
        stat("llm:corrected", "2026-12-22", 1_000),
        stat("llm:corrected:subset_collision", "2026-12-22", 300),
        stat("llm:corrected:ingredient", "2026-12-22", 500),
        stat("llm:corrected:pattern", "2026-12-22", 200),
        // Today's UTC day is not over: its kinds are not the latest read yet.
        stat("llm:corrected:other", "2026-12-23", 5),
      ],
    };
    const c = build(raw, now, opts);
    expect(c.avoid_draw).toMatchObject({
      control: { first: 2_000, corrected: 800, fizzle: 30, corrected_pct: 40 },
      treatment: { first: 2_000, corrected: 600, fizzle: 25, corrected_pct: 30 },
      corrected_change_pct: -25,
      kinds: { day: "2026-12-22", corrected: 1_000, subset_collision_pct: 30 },
    });
    expect(c.avoid_draw.kinds?.by_kind.map((k) => k.kind)).toEqual(["ingredient", "subset_collision", "pattern"]);
    expect(lineOf(render(c), "Avoid-list draw")).toEqual([
      "Avoid-list draw (per model call): first questions 2,000 control, 2,000 treatment; corrective retries 40 and 30 per 100 (treatment -25.0% relative; ship at -20% or better, names no worse); fizzles 30 and 25.",
      "  Why answers were corrected, UTC 12-22: ingredient 500, subset_collision 300, pattern 200, of 1,000; subset_collision 30.0%.",
    ]);
    // The kinds alone, before the draw has counted; nothing at all before either.
    const kindsOnly = build({ ...raw, counters: raw.counters.filter((x) => !x.key.includes("avoid")) }, now, opts);
    expect(lineOf(render(kindsOnly), "Avoid-list draw")[0]).toBe("Avoid-list draw (per model call): no first question counted yet.");
    expect(render(build(empty, now, opts))).not.toContain("Avoid-list draw");
    // Still drawn once 01-03 is over: a "!" to settle it before the jar's January cohort.
    const january = build({ ...raw, counters: raw.counters.map((x) => ({ ...x, key: x.key.replace(/:(\d+)$/, (_, i) => `:${Number(i) + 14}`) })) }, at("2027-01-06T15:00:00Z"), opts);
    expect(lineOf(render(january), "Avoid-list draw").at(-1)).toBe("  ! Still drawn after 01-03: switch it off, or ship it to every call, before 01-04.");
  });

  it("ships settled off, and never advises switching the draw on again", () => {
    expect(AVOID_DRAW.enabled).toBe(false);
    const kinds = (collision: number) => ({
      ...empty,
      counters: [stat("llm:corrected:subset_collision", "2026-12-22", collision), stat("llm:corrected:ingredient", "2026-12-22", 1_000 - collision)],
    });
    const met = lineOf(render(build(kinds(200), now, opts)), "Avoid-list draw");
    expect(met[0]).toBe("Avoid-list draw (per model call): settled 12-21: off for every call, leave it off.");
    expect(met[1]).toBe(
      "  Why answers were corrected, UTC 12-22: ingredient 800, subset_collision 200, of 1,000; subset_collision 20.0%.",
    );
    // Off after 01-03: nothing to do and no "!".
    const late = lineOf(render(build(kinds(200), at("2027-01-05T15:00:00Z"), opts)), "Avoid-list draw");
    expect(late.join("\n")).not.toMatch(/Gate|!/);
  });

  it("reads the proof-of-work draw by bits since its first day, apart from the counters by audience", () => {
    const raw: Raw = {
      ...empty,
      counters: [
        stat("pow:issued:browser", "2026-12-20", 900),
        stat("pow:redeemed:browser", "2026-12-20", 820),
        stat("pow:issued:12", "2026-12-21", 400),
        stat("pow:redeemed:12", "2026-12-21", 380),
        stat("pow:issued:16", "2026-12-21", 400),
        stat("pow:redeemed:16", "2026-12-21", 360),
        stat("pow:issued:12", "2026-12-22", 100),
        stat("pow:redeemed:12", "2026-12-22", 95),
        stat("pow:issued:16", "2026-12-22", 100),
        stat("pow:redeemed:16", "2026-12-22", 90),
      ],
    };
    const c = build(raw, now, opts);
    expect(c.pow_draw.from).toBe("2026-12-21");
    expect(c.pow_draw.bits).toEqual([
      { bits: 12, issued: 500, redeemed: 475, redeemed_pct: 95 },
      { bits: 16, issued: 500, redeemed: 450, redeemed_pct: 90 },
    ]);
    expect(c.pow_draw.difference?.diff).toBeCloseTo(5, 6);
    const lines = lineOf(render(c), "Proof-of-work draw");
    expect(lines[0]).toMatch(
      /^Proof-of-work draw since 12-21 \(browsers, every day: the funnel, not the decision\): 12 bits 500 issued, 475 redeemed \(95\.0%\); 16 bits 500 issued, 450 redeemed \(90\.0%\); fewest bits minus most \+5\.0 points \(95% interval \+1\.\d to \+8\.\d\)\.$/,
    );
    // The break is never the decision.
    expect(c.pow_draw.decision).toEqual({ days: [], bits: [], difference: null });
    expect(lines[1]).toBe("  Decision: no school day from 01-04 counted yet.");
    expect(lines[2]).toBe(
      "  Rule on Tue 01-26, after 15 school days from 01-04: the fewest bits for everyone if the decision's gap is 0 points or more and that arm brings in no more duplicate records (by hand: the query in register entry 7); " +
        "otherwise the most bits. Change the code after 02-12; more duplicates or a complaint end the draw at once.",
    );
    // One difficulty alone (the draw switched off) has no gap; no counter by bits, no line.
    const one = build({ ...raw, counters: raw.counters.filter((x) => !x.key.includes(":12:")) }, now, opts);
    expect(one.pow_draw.difference).toBeNull();
    expect(render(build({ ...raw, counters: raw.counters.slice(0, 2) }, now, opts))).not.toContain("Proof-of-work draw");
  });

  it("decides the proof-of-work draw on the plan's complete school days only: no break, weekend or partial day", () => {
    const later = at("2027-01-08T15:00:00Z"); // a Friday: UTC 01-07 is the latest complete day
    const raw: Raw = {
      ...empty,
      counters: [
        // The break (12-28), a school day (01-04 .. 01-07), today's partial UTC day (01-08).
        stat("pow:issued:12", "2026-12-28", 1_000),
        stat("pow:redeemed:12", "2026-12-28", 1_000),
        stat("pow:issued:16", "2026-12-28", 1_000),
        stat("pow:redeemed:16", "2026-12-28", 1_000),
        ...["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"].flatMap((day) => [
          stat("pow:issued:12", day, 100),
          stat("pow:redeemed:12", day, 90),
          stat("pow:issued:16", day, 100),
          stat("pow:redeemed:16", day, 80),
        ]),
      ],
    };
    const c = build(raw, later, opts);
    expect(c.pow_draw.from).toBe("2026-12-28");
    expect(c.pow_draw.bits[0]).toMatchObject({ bits: 12, issued: 1_500, redeemed: 1_450 });
    expect(c.pow_draw.decision.days).toEqual(["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"]);
    expect(c.pow_draw.decision.bits).toEqual([
      { bits: 12, issued: 400, redeemed: 360, redeemed_pct: 90 },
      { bits: 16, issued: 400, redeemed: 320, redeemed_pct: 80 },
    ]);
    expect(c.pow_draw.decision.difference?.diff).toBeCloseTo(10, 6);
    expect(lineOf(render(c), "Proof-of-work draw")[1]).toMatch(
      /^ {2}Decision, 4 of 15 school days from 01-04 \(through 01-07\): 12 bits 400 issued, 360 redeemed \(90\.0%\); 16 bits 400 issued, 320 redeemed \(80\.0%\); fewest bits minus most \+10\.0 points/,
    );
  });

  it("reads keep: Chromebook players at the card's moment by arm, and its counters", () => {
    const raw: Raw = {
      ...empty,
      keep: {
        from: "2026-12-19",
        arms: [
          { arm: "control", players: 120, reached: 90 },
          { arm: "treatment", players: 110, reached: 85 },
        ],
      },
      counters: [stat("keep:card", "2026-12-21", 80), stat("keep:ctrl_d", "2026-12-21", 9), stat("keep:offer", "2026-12-21", 40), stat("keep:installed", "2026-12-22", 3), stat("keep:kept", "2026-12-22", 2)],
    };
    const c = build(raw, now, opts);
    expect(c.keep).toMatchObject({
      from: "2026-12-19",
      unread: null,
      control: { players: 120, reached: 90 },
      treatment: { players: 110, reached: 85 },
      counters: { card: 80, ctrl_d: 9, offer: 40, installed: 3, kept: 2, ctrl_d_pct: 11.3, installed_pct: 7.5 },
    });
    expect(lineOf(render(c), "Experiment: keep")).toEqual([
      "Experiment: keep (digit 31), since 12-19: Chromebook new players who reached 15 discoveries on day 0, 90 of 120 control and 85 of 110 treatment.",
      "  Cards 80, Ctrl + D on 9 (11.3%; after 1,000 cards go at 15%, stop under 5%; stop early at 200 cards with 4 presses or fewer); install offers 40, installed 3 (7.5 per 100; go at 8, stop under 3, in between leave it on until 02-27); 'kept' loads 2.",
    ]);
    expect(c.keep).toMatchObject({ outcome: null, returns: null, returns_before: null, returns_control: null }); // an older fixture
    // An arm with no player yet reads 0 of 0; a failed query, one line; no read, no line.
    expect(build({ ...raw, keep: { from: "2026-12-19", arms: [] } }, now, opts).keep?.control).toEqual({ arm: "control", players: 0, reached: 0 });
    expect(render(build({ ...raw, keep: { from: "2026-12-19", error: "statement timeout" } }, now, opts))).toContain("Experiment: keep is not yet readable (statement timeout).");
    expect(render(build({ ...raw, keep: null }, now, opts))).not.toContain("Experiment: keep");
  });

  describe("keep's later reads", () => {
    const cell = (arm: string, jar: string, day0: string, players: number, later: number): KeepCohortCell => ({ day0, arm, jar, players, later });
    const withKeep = (cohort: KeepCohortCell[], returns: { arm: string; school: boolean; days: number; kept: number }[] = [], counters: Raw["counters"] = []): Raw => ({
      ...empty,
      keep: { from: "2026-12-19", arms: [], cohort, returns },
      counters,
    });
    // Sat 01-16, the evening page: complete through Fri 01-15, so first days through 01-08 have their 7 days.
    const saturday = at("2027-01-17T02:30:00Z");
    const cells = [
      cell("control", "control", "2026-12-20", 60, 6),
      cell("treatment", "treatment", "2026-12-20", 50, 2),
      cell("control", "control", "2027-01-04", 200, 60),
      cell("control", "treatment", "2027-01-08", 100, 30),
      cell("treatment", "control", "2027-01-04", 200, 56),
      cell("treatment", "treatment", "2027-01-08", 100, 28),
      cell("treatment", "control", "2027-01-09", 400, 0), // not followed for 7 days yet
      cell("control", "control", "2027-02-13", 700, 700), // after the last first day
    ];

    it("reads the outcome on the followed first days from 01-04, within each arm of the jar, and on every first day", () => {
      const c = build(withKeep(cells), saturday, opts).keep!.outcome!;
      expect(c).toMatchObject({ control: { players: 300, later: 90, later_pct: 30 }, treatment: { players: 300, later: 84, later_pct: 28 }, pending: 400, harm_stop: false });
      expect(c.later_difference!.diff).toBeCloseTo(-2, 6);
      expect(c.by_jar.control).toMatchObject({ control: { players: 200 }, treatment: { players: 200 } });
      expect(c.by_jar.treatment).toMatchObject({ control: { players: 100 }, treatment: { players: 100 } });
      expect(c.all).toMatchObject({ control: { players: 360, later: 96 }, treatment: { players: 350, later: 86 }, harm_stop: false });
      const lines = lineOf(render(build(withKeep(cells), saturday, opts)), "Experiment: keep").slice(3);
      expect(lines).toEqual([
        expect.stringMatching(
          /^ {2}Played on a later day within 7 days \(new players on any device, first days 01-04 to 02-12\): 30\.0% \(90 of 300\) control, 28\.0% \(84 of 300\) treatment, difference -2\.0 points \(95% interval [^)]+\); 400 players not followed for 7 days yet\.$/,
        ),
        expect.stringMatching(/^ {2}Within the jar's control arm: 30\.0% \(60 of 200\) control, 28\.0% \(56 of 200\) treatment, difference -2\.0 points/),
        expect.stringMatching(/^ {2}Within the jar's treatment arm: 30\.0% \(30 of 100\) control, 28\.0% \(28 of 100\) treatment, difference -2\.0 points/),
        expect.stringMatching(/^ {2}Every first day since 12-19, the break too: 26\.7% \(96 of 360\) control, 24\.6% \(86 of 350\) treatment, difference -2\.1 points \(95% interval [^)]+\)\.$/),
        "  Rule: outcome read Sat 02-27 inside the jar's arms; harm stop each Saturday at -5.0 points or lower with 300+ players an arm, on the first days from 01-04 or on every one. Decide on these dates, change the code after 02-12; a harm stop or a complaint at once.",
      ]);
      // Nothing followed yet: no split, no difference.
      expect(lineOf(render(build(withKeep([]), now, opts)), "Experiment: keep")[3]).toBe("  Played on a later day within 7 days (new players on any device, first days 01-04 to 02-12): no first day followed for 7 days yet.");
    });

    it("stops for harm at -5.0 points as printed, only with 300 followed players in each arm", () => {
      const outcome = (rows: KeepCohortCell[], nowMs = saturday) => build(withKeep(rows), nowMs, opts).keep!.outcome!;
      const pair = (day0: string, control: [number, number], treatment: [number, number]) => [cell("control", "control", day0, ...control), cell("treatment", "control", day0, ...treatment)];
      expect(outcome(pair("2027-01-04", [300, 90], [300, 75])).harm_stop).toBe(true); // 30% against 25%
      expect(outcome(pair("2027-01-04", [1_000, 300], [1_000, 251])).harm_stop).toBe(false); // -4.9
      expect(outcome(pair("2027-01-04", [10_000, 3_000], [10_000, 2_504])).harm_stop).toBe(true); // -4.96, printed as -5.0
      // 300 in EACH arm, and only players followed for 7 days.
      expect(outcome(pair("2027-01-04", [1_000, 300], [299, 0])).harm_stop).toBe(false);
      expect(outcome(pair("2027-01-04", [299, 90], [1_000, 0])).harm_stop).toBe(false);
      expect(outcome([...pair("2027-01-04", [200, 60], [200, 0]), ...pair("2027-01-09", [200, 60], [200, 0])]).harm_stop).toBe(false);
      expect(render(build(withKeep(pair("2027-01-04", [300, 90], [300, 75])), saturday, opts))).toMatch(/25\.0% \(75 of 300\) treatment, difference -5\.0 points \(95% interval [^)]+\) !\.\n/);
    });

    it("each harm stop stands alone, marks its own line, and never fires on a gain", () => {
      const pair = (day0: string, control: [number, number], treatment: [number, number]) => [cell("control", "control", day0, ...control), cell("treatment", "control", day0, ...treatment)];
      const wait = pair("2027-01-12", [50, 0], [50, 0]);
      const read = (rows: KeepCohortCell[]) => {
        const c = build(withKeep(rows), saturday, opts);
        const l = lineOf(render(c), "Experiment: keep");
        return [c.keep!.outcome!.harm_stop, c.keep!.outcome!.all.harm_stop, l[3]!.includes(") !"), l.find((x) => x.startsWith("  Every first day"))!.endsWith(") !.")];
      };
      expect(read([...pair("2026-12-20", [1_000, 100], [1_000, 200]), ...pair("2027-01-04", [400, 120], [400, 90]), ...wait])).toEqual([true, false, true, false]);
      expect(read([...pair("2026-12-20", [1_000, 200], [1_000, 100]), ...pair("2027-01-04", [400, 120], [400, 120]), ...wait])).toEqual([false, true, false, true]);
      expect(read(pair("2027-01-04", [400, 80], [400, 120]))).toEqual([false, false, false, false]);
      expect(read(pair("2027-01-04", [10_000, 3_000], [10_000, 2_508]))).toEqual([false, false, false, false]);
      // An exact tie: printed as -5.0, so it stops.
      expect(read(pair("2027-01-04", [400, 51], [500, 39]))).toEqual([true, true, true, true]);
    });

    it("prints the key-share gap within each arm of the jar, where the small-feature rule may turn on it", () => {
      const save = (arm: string, jar: string, keyed: number, later: number): SaveLabArm => ({ arm, jar, day0: "2027-01-04", december: true, records: 125, keyed, opened: 0, later });
      const rows = [save("control", "control", 15, 12), save("treatment", "control", 21, 17), save("control", "treatment", 12, 12), save("treatment", "treatment", 60, 17)];
      const page = render(build({ ...empty, saveLab: { from: "2026-12-15", networks: 5, arms: rows } }, at("2027-01-31T02:30:00Z"), opts)).split("\n");
      expect(page.find((l) => l.startsWith("  Decision records (first days"))).toContain("difference +21.6 points");
      expect(page.find((l) => l.startsWith("  Decision records within the jar's control arm"))).toContain("holding a lab key 12.0% and 16.8%, difference +4.8 points");
    });

    it("stops for harm in the winter break too, on every first day so far", () => {
      // Sat 01-09: no first day from 01-04 has its 7 days yet, the break's do.
      const rows = [cell("control", "control", "2026-12-28", 300, 60), cell("treatment", "control", "2026-12-28", 300, 30)];
      const c = build(withKeep(rows), at("2027-01-10T02:30:00Z"), opts);
      expect(c.keep!.outcome).toMatchObject({ harm_stop: false, control: { players: 0 }, all: { harm_stop: true, control: { players: 300 } } });
      const page = lineOf(render(c), "Experiment: keep");
      expect(page[3]).toContain("no first day followed for 7 days yet.");
      expect(page[4]).toMatch(/^ {2}Every first day since 12-19, the break too: 20\.0% \(60 of 300\) control, 10\.0% \(30 of 300\) treatment, difference -10\.0 points \(95% interval [^)]+\) !\.$/);
      // Not before its 7 days are over.
      expect(build(withKeep(rows), at("2027-01-04T15:00:00Z"), opts).keep!.outcome!.all).toMatchObject({ harm_stop: false, control: { players: 0 } });
    });

    it("counts 02-12 itself, follows both arms of the jar for 7 days, and gives no interval without width", () => {
      const outcome = (rows: KeepCohortCell[], nowMs = saturday) => build(withKeep(rows), nowMs, opts).keep!.outcome!;
      expect(outcome([cell("control", "control", "2027-02-12", 5, 1), cell("control", "control", "2027-02-13", 7, 1)], at("2027-02-28T02:30:00Z"))).toMatchObject({ control: { players: 5 }, all: { control: { players: 12 } } });
      expect(outcome([cell("treatment", "treatment", "2027-01-09", 5, 1)]).by_jar.treatment.treatment.players).toBe(0);
      expect(outcome([cell("control", "control", "2027-01-04", 5, 0), cell("treatment", "control", "2027-01-04", 6, 0)]).later_difference).toBeNull();
      // One arm alone, one player waiting; and one interval in full, its low end first.
      const line = (rows: KeepCohortCell[]) => lineOf(render(build(withKeep(rows), saturday, opts)), "Experiment: keep")[3];
      expect(line([cell("treatment", "control", "2027-01-04", 1, 1), cell("control", "control", "2027-01-09", 1, 0)])).toMatch(/: - \(0 of 0\) control, 100\.0% \(1 of 1\) treatment; 1 player not followed for 7 days yet\.$/);
      expect(line([cell("control", "control", "2027-01-04", 100, 50), cell("treatment", "control", "2027-01-04", 100, 50)])).toContain("difference +0.0 points (95% interval -13.9 to +13.9)");
    });

    it("keeps the first read and the early stop on the page when a later read fails, and says which", async () => {
      const at2 = async (fails: number) => {
        let n = 0;
        const db = { query: async () => (++n === fails ? Promise.reject(new Error("statement\n timed out")) : { rows: n === 1 ? [{ arm: "control", players: 13, reached: 9 }] : [] }) };
        const keep = await collectKeep(db as never, "alchemy", [], "2027-01-15", "2026-12-19");
        return lineOf(render(build({ ...empty, keep, counters: [stat("keep:card", "2027-01-08", 200), stat("keep:ctrl_d", "2027-01-08", 3)] }, saturday, opts)), "Experiment: keep");
      };
      const second = await at2(2);
      expect(second[0]).toContain("9 of 13 control");
      expect(second[1]).toContain("MET, take the card out after 02-12");
      expect(second[2]).toContain("no such day yet;");
      expect(second.at(-1)).toBe("  The outcome and its harm stop are not yet readable (statement timed out).");
      const third = await at2(3);
      expect(third[1]).toContain("MET, take the card out after 02-12");
      expect(third[2]).toBe("  The 'kept' share is not yet readable (statement timed out).");
      expect(third.at(-1)).toContain("  Rule: outcome read Sat 02-27");
    });

    it("reads the 'kept' share of the treatment arm's return days from 01-04, with the days before it apart", () => {
      const returns = [
        { arm: "control", school: true, days: 90, kept: 1 },
        { arm: "treatment", school: false, days: 20, kept: 1 },
        { arm: "treatment", school: true, days: 80, kept: 6 },
      ];
      const c = build(withKeep([], returns), saturday, opts);
      expect(c.keep).toMatchObject({ returns: { days: 80, kept: 6, kept_pct: 7.5 }, returns_before: { days: 20, kept: 1, kept_pct: 5 }, returns_control: { days: 90, kept: 1 } });
      expect(lineOf(render(c), "Experiment: keep")[2]).toBe(
        "  'kept' on the treatment arm's return days (Chromebooks) from 01-04: 6 of 80 (7.5%); go at 10% on Sat 01-16, stop under 3% on Sat 01-23. Before that day: 1 of 20 (5.0%).",
      );
      const none = [{ arm: "treatment", school: true, days: 1, kept: 0 }];
      expect(lineOf(render(build(withKeep([], none), saturday, opts)), "Experiment: keep")[2]).toContain("from 01-04: 0 of 1 (0.0%);");
    });

    it("puts a met early stop off until the jar's frozen first days are over", () => {
      const cards = [stat("keep:card", "2027-01-08", 200), stat("keep:ctrl_d", "2027-01-08", 4)];
      const line = (nowMs: number) => lineOf(render(build(withKeep([], [], cards), nowMs, opts)), "Experiment: keep")[1];
      expect(line(saturday)).toContain("stop early at 200 cards with 4 presses or fewer: MET, take the card out after 02-12);");
      expect(line(at("2027-02-13T15:00:00Z"))).toContain("MET, take the card out after 02-12);"); // complete through 02-12, its last day
      expect(line(at("2027-02-15T15:00:00Z"))).toContain("4 presses or fewer: MET, take the card out);");
    });
  });

  it("collects keep in three statements of aggregates, off flagged network-days, by digit 31", async () => {
    const asked: { sql: string; params: unknown[] }[] = [];
    const answers = [
      [{ arm: "treatment", players: "5", reached: "3" }],
      [{ day0: "2026-12-20", arm: "control", jar: "treatment", players: "4", later: "1" }],
      [{ arm: "treatment", school: false, days: "7", kept: "2" }],
    ];
    const db = { query: async (sql: string, params: unknown[]) => (asked.push({ sql, params }), { rows: answers[asked.length - 1] ?? [] }) };
    expect(await collectKeep(db as never, "alchemy", ["internal-id"], "2026-12-22", "2026-12-19")).toEqual({
      from: "2026-12-19",
      arms: [{ arm: "treatment", players: 5, reached: 3 }],
      cohort: [{ day0: "2026-12-20", arm: "control", jar: "treatment", players: 4, later: 1 }],
      returns: [{ arm: "treatment", school: false, days: 7, kept: 2 }],
    });
    expect(asked).toHaveLength(3);
    for (const { sql, params } of asked) {
      expect(params).toEqual([["internal-id"], "2026-12-19", "2026-12-22"]);
      expect(sql).toContain("NOT EXISTS (SELECT 1 FROM alchemy.forgetful_nets f");
      expect(sql).toContain(`substr(p.public_id::STRING, ${KEEP_DOOR.digit + 1}, 1)`);
      expect(sql).toContain("d0.combines > 0");
      // Whose arm is whose, and who is a new player: the same in all three.
      const arm = (digit: number) => `CASE WHEN substr\\(p\\.public_id::STRING, ${digit + 1}, 1\\) IN \\([^)]*\\) THEN 'treatment' ELSE 'control' END`;
      expect(sql).toMatch(new RegExp(`${arm(KEEP_DOOR.digit)} AS arm, ${arm(NIGHT_JAR.digit)} AS jar`));
      expect(sql).toContain("p.legacy_user_id IS NULL AND coalesce(p.acq_ua_class, '') <> 'bot' AND p.switched_away_at IS NULL");
      expect(sql).toContain("HAVING min(d.day) >= $2::DATE AND min(d.day) <= $3::DATE AND p.created_at >= min(d.day)::TIMESTAMPTZ - INTERVAL '2 days'");
    }
    expect(asked[0]!.sql).toContain("SELECT c.id, c.arm, count(v.element_id) AS found");
    expect(asked[1]!.sql).toMatch(/SELECT c\.day0, c\.arm, c\.jar,\s/);
    expect(asked[2]!.sql).toMatch(/SELECT c\.arm, x\.day >=/);
    // The outcome: any device, by arm of keep and of the jar, a later combining day among the 7 after day 0.
    const outcome = asked[1]!.sql;
    expect(outcome).not.toContain("chromeos");
    expect(outcome).toContain(`substr(p.public_id::STRING, ${NIGHT_JAR.digit + 1}, 1)`);
    expect(outcome).toContain("x.combines > 0 AND x.day > c.day0 AND x.day <= c.day0 + 7) AS later");
    expect(outcome).toMatch(/SELECT day0::STRING AS day0, arm, jar, count\(\*\)::INT4 AS players, count\(\*\) FILTER \(WHERE later\)::INT4 AS later\s+FROM k GROUP BY 1, 2, 3/);
    // The return days: Chromebooks, complete local days after day 0, by the day's first entry.
    const back = asked[2]!.sql;
    expect(back).toContain("p.acq_ua_class = 'chromeos'");
    expect(back).toMatch(/x\.day > c\.day0 AND x\.day <= \$3::DATE\s+GROUP BY 1, 2/); // every later complete day with a row, combine or not
    expect(back).toContain("count(*) FILTER (WHERE x.entry = 'kept')::INT4 AS kept");
    expect(back).toContain("x.day >= '2027-01-04'::DATE AS school");
    const { sql, params } = asked[0]!;
    expect(params).toEqual([["internal-id"], "2026-12-19", "2026-12-22"]);
    expect(sql).toContain("p.acq_ua_class = 'chromeos'");
    expect(sql).toContain("NOT EXISTS (SELECT 1 FROM alchemy.forgetful_nets f");
    expect(sql).toContain(`substr(p.public_id::STRING, ${KEEP_DOOR.digit + 1}, 1)`);
    expect(sql).toMatch(/SELECT arm, count\(\*\)::INT4 AS players, count\(\*\) FILTER \(WHERE found >= 15\)::INT4 AS reached\s+FROM a GROUP BY 1/);
    expect(await collectKeep(db as never, "alchemy", [], "2026-12-22", null)).toBeNull();
    expect(asked).toHaveLength(3);
    const failing = { query: async () => Promise.reject(new Error('relation "alchemy.forgetful_nets"\n does not exist')) };
    expect(await collectKeep(failing as never, "alchemy", [], "2026-12-22", "2026-12-19")).toEqual({ from: "2026-12-19", error: 'relation "alchemy.forgetful_nets" does not exist' });
    // Its start day is set whenever it ships switched on.
    if (KEEP_DOOR.enabled) expect(KEEP_DOOR_FROM).not.toBeNull();
  });

  it("the Ask's arm in SQL is variantOf's for all 16 values of digit 29", () => {
    const sql = variantSql(ASK.digit, ASK_ARMS);
    expect(sql).toMatch(new RegExp(`^CASE substr\\(p\\.public_id::STRING, ${ASK.digit + 1}, 1\\) `)); // substr counts from 1
    // A tiny evaluator: the CASE's WHEN pairs, applied to the one character substr reads.
    const pairs = new Map([...sql.matchAll(/WHEN '([0-9a-f])' THEN '([a-d])'/g)].map((x) => [x[1]!, x[2]!]));
    expect(pairs.size).toBe(16);
    for (const h of "0123456789abcdef") {
      const id = `00000000-0000-4000-8000-00000${h}000000`;
      const substr = id.substring(ASK.digit, ASK.digit + 1);
      expect(pairs.get(substr), h).toBe(variantOf(id, ASK.digit, ASK_ARMS));
    }
    expect([...pairs.values()].filter((a) => a === "a")).toHaveLength(4);
    // Its start day is set whenever it ships switched on.
    if (ASK.enabled) expect(ASK_FROM).not.toBeNull();
  });

  it("reads the Ask: its counters by arm since its start day, and who is over the bar now, never any text", () => {
    const raw: Raw = {
      ...empty,
      ask: {
        from: "2026-12-20",
        arms: [
          { arm: "a", eligible: 300, asked: 120 },
          { arm: "b", eligible: 310, asked: 118 },
        ],
      },
      counters: [
        stat("ask:shown:a", "2026-12-19", 50), // before its start day: not counted
        stat("ask:shown:a", "2026-12-21", 120),
        stat("ask:sent:a", "2026-12-21", 30),
        stat("ask:text:a", "2026-12-21", 24),
        stat("ask:dismissed:a", "2026-12-21", 60),
        stat("ask:timeout:a", "2026-12-22", 30),
        stat("ask:shown:b", "2026-12-22", 118),
        stat("ask:text:b", "2026-12-22", 40),
        stat("ask:sent:b", "2026-12-22", 45),
      ],
    };
    const c = build(raw, now, opts);
    expect(c.ask).toMatchObject({ from: "2026-12-20", unread: null });
    expect(c.ask?.arms[0]).toEqual({ arm: "a", shown: 120, sent: 30, text: 24, dismissed: 60, timeout: 30, answer_pct: 20, eligible: 300, asked: 120 });
    expect(c.ask?.arms[3]).toEqual({ arm: "d", shown: 0, sent: 0, text: 0, dismissed: 0, timeout: 0, answer_pct: null, eligible: 0, asked: 0 });
    const lines = lineOf(render(c), "The Ask");
    expect(lines[0]).toBe(
      "The Ask (wording d for everyone since 12-21), since 12-20: a 120 shown, 30 sent (24 with text, 20.0%), 60 closed, 30 timed out; " +
        "b 118 shown, 45 sent (40 with text, 33.9%), 0 closed, 0 timed out; d 0 shown, 0 sent (0 with text, -), 0 closed, 0 timed out.",
    );
    expect(lines[1]).toBe(
      "  Not a test: read the answers each Sunday (npm run feedback). A tapped chip counts as sent. " +
        "Real players over the bar now (40+ discoveries, 3+ days, 30+ active minutes): 610 (238 asked).",
    );
    expect(render(build({ ...raw, ask: { from: "2026-12-20", error: 'relation "alchemy.feedback" does not exist' } }, now, opts))).toContain(
      'Who is over the bar is not yet readable (relation "alchemy.feedback" does not exist)',
    );
    expect(render(build({ ...raw, ask: null }, now, opts))).not.toMatch(/the Ask/i);
  });

  it("collects the Ask's bar in one statement of aggregates, by digit 29", async () => {
    const asked: { sql: string; params: unknown[] }[] = [];
    const db = { query: async (sql: string, params: unknown[]) => (asked.push({ sql, params }), { rows: [{ arm: "c", eligible: "12", asked: "5" }, { arm: null, eligible: "1", asked: "0" }] }) };
    expect(await collectAsk(db as never, "alchemy", ["internal-id"], "2026-12-20")).toEqual({ from: "2026-12-20", arms: [{ arm: "c", eligible: 12, asked: 5 }] });
    const { sql, params } = asked[0]!;
    expect(params).toEqual([["internal-id"]]);
    expect(sql).toContain("HAVING count(*) >= 3 AND sum(active_secs) >= 1800");
    expect(sql).toContain("x.source <> 'starter'");
    expect(sql).toContain("HAVING count(*) >= 40");
    expect(sql).toContain("alchemy.feedback fb");
    expect(sql).toContain(variantSql(ASK.digit, ASK_ARMS));
    expect(sql).not.toMatch(/\bbody\b/); // never the text
    expect(await collectAsk(db as never, "alchemy", [], null)).toBeNull();
    const failing = { query: async () => Promise.reject(new Error('relation "alchemy.feedback"\n does not exist')) };
    expect(await collectAsk(failing as never, "alchemy", [], "2026-12-20")).toEqual({ from: "2026-12-20", error: 'relation "alchemy.feedback" does not exist' });
  });
});
