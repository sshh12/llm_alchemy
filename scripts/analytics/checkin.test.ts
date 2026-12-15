import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NEVER_EMPTY, SAVE_LAB, armOf } from "../../server/game/arm.ts";
import {
  addDays,
  type ArmDay0,
  armDifference,
  type ArmYield,
  billingPeriod,
  dataChecksLine,
  build,
  type CohortCell,
  cohortStats,
  collect,
  gaDay,
  isSchoolDay,
  lastLocalDay,
  lastSchoolDays,
  llmDay,
  median,
  NEVER_EMPTY_FROM,
  outside,
  parseDayCounter,
  planWeeks,
  quietDays,
  type Raw,
  render,
  reportDays,
  SAVE_LAB_FROM,
  type SaveLabArm,
  schoolDays,
  schoolDaysLeft,
  shareOfArm,
  weekOf,
} from "./checkin.ts";

const DAY = 86_400_000;
const at = (iso: string) => Date.parse(iso);
/** Whether never empty-handed ships switched on, read before any test sets the flag. */
const SHIPPED_ON = NEVER_EMPTY.enabled;
/** The same for not saved. */
const SAVE_SHIPPED_ON = SAVE_LAB.enabled;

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
    // Martin Luther King Jr. Day: the week in progress starts on its Tuesday.
    expect(planWeeks("2027-01-18", 2)).toEqual({ reference: ["2026-12-14", "2027-01-04"], current: "2027-01-11", so_far: null });
    expect(planWeeks("2027-01-20", 2)).toEqual({ reference: ["2026-12-14", "2027-01-04"], current: "2027-01-11", so_far: "2027-01-18" });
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
      // The counters of the 2026-12-15 deploy: a day without them reads 0.
      third: 0,
      third_won: 0,
      corrected: 0,
      uncached: 0,
    });
    expect(llmDay("2026-12-04", 10_000, 9_700, 250, counters, false)).toMatchObject({ failed: 50, source: "derived" });
    const later = new Map([...counters, ["third", 40], ["third_won", 10], ["corrected", 700], ["uncached", 400]]);
    expect(llmDay("2026-12-15", 10_000, 9_700, 250, later, true)).toMatchObject({ failed: 150, hedged: 600, third: 40, third_won: 10, corrected: 700, uncached: 400 });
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
    activity: lastSchoolDays("2026-12-08", 100).map((day) => ({ day, active: activeOn(day), returning: returningOn(day), loads: 2 * activeOn(day), combines: 100 * activeOn(day) })),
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
    // From the counters' first day. No third call and no uncached answer is counted yet.
    expect(checkin.hedging).toEqual({ from: "2026-12-03", to: "2026-12-08", hedged_pct: 2, hedge_won_pct: 50, late_pct: 1, third: 0, third_won: 0, uncached_pct: null });
    expect(checkin.denials).toEqual([
      { rule: "llm.player", events: 40, ga_users: 6 },
      { rule: "llm.player.day", events: 90, ga_users: 1 },
    ]);
    expect(checkin.cost).toMatchObject({ from: "2026-12-02", to: "2026-12-08", images: 9_500, model_calls: 50_000, total_usd: 55.35, per_30_days_usd: 237 });
    expect(checkin.cost).toMatchObject({ uncounted_calls: 800, uncounted_usd: 0.08 }); // the hedge calls of 12-07 and 12-08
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
      "1 Active players per school day 100 120 80 ! 130 at least 83",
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
      "Model hedging, 12-03 to 12-08: 2.0% of calls hedged, the hedge won 50% of those, 1.0% answered after 5 s.",
      "Server denials, 12-02 to 12-08 (users from GA, added up over the days): llm.player 40 events, 6 users; llm.player.day 90 events, 1 user. Art rules are in row 8.",
      "Element reports, last 7 days: 3, 2 marked inappropriate: Mud Pie.",
      "Cost, 12-02 to 12-08: 9,500 images at $0.0053 and 50,000 model calls at about $0.0001 come to $55.35, about $237 per 30 days, excluding sort scoring. Not counted in that: 800 extra model calls (hedges and retries; third calls and corrective retries from 12-15), about $0.08.",
      "Function calls (database count): 69,330 this billing period (11-26 to 12-25) through 12-08, on course for about 0.14 million (7% of 2,000,000).",
      "Lab key, last 7 days: none yet.",
      "Your school today, last 7 days: none yet.",
      // The data of this page has no start day for either experiment; their blocks are tested below.
      SHIPPED_ON
        ? "Experiment: never empty-handed is switched on, but NEVER_EMPTY_FROM in scripts/analytics/checkin.ts is not set."
        : "Experiment: never empty-handed is built and switched off.",
      SAVE_SHIPPED_ON
        ? "Experiment: not saved is switched on, but SAVE_LAB_FROM in scripts/analytics/checkin.ts is not set."
        : "Experiment: not saved is built and switched off.",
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
    const plain =
      "Cost, 12-02 to 12-08: 9,500 images at $0.0053 and 50,000 model calls at about $0.0001 come to $55.35, about $237 per 30 days, excluding sort scoring. Not counted in that: 800 extra model calls (hedges and retries; third calls and corrective retries from 12-15), about $0.08.";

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
      expect(costLine(page)).toMatch(/ excluding sort scoring\. Not counted in that: [^.]+, about \$0\.08\. OpenAI budget \$16\.50 a day: model calls come first, so the image cap was 1,226 on 12-08\.$/);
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

    it("says how many extra model calls the cost and the cap leave out", () => {
      // 800 hedge calls are in the page's data; with 150 third calls and 16,682 corrective retries
      // the seven days hold 17,632. A day before them and today are not counted.
      const more = [stat("llm:third", "2026-12-08", 150), stat("llm:corrected", "2026-12-07", 16_682), stat("llm:third", "2026-12-01", 999), stat("llm:corrected", "2026-12-09", 77)];
      const c = build({ ...raw, counters: [...raw.counters, ...more] }, now, opts);
      expect(c.cost).toMatchObject({ uncounted_calls: 17_632, uncounted_usd: 1.76 });
      expect(costLine(lines(render(c)))).toBe(plain.replace("800 extra model calls (hedges and retries; third calls and corrective retries from 12-15), about $0.08.", "17,632 extra model calls (hedges and retries; third calls and corrective retries from 12-15), about $1.76."));
      // They change neither the cost nor any day's image cap: 100,000 of them on 12-07 would
      // lower the cap of 12-08 if they counted as model calls.
      expect(c.cost).toMatchObject({ model_calls: 50_000, total_usd: 55.35, per_30_days_usd: 237, image_cap_lowered: null });
      const many = build({ ...raw, counters: [...raw.counters, stat("llm:corrected", "2026-12-07", 100_000)] }, now, opts);
      expect(many.image_cap_by_day).toEqual(checkin.image_cap_by_day);
      expect(many.cost).toMatchObject({ model_calls: 50_000, total_usd: 55.35, uncounted_calls: 100_800, uncounted_usd: 10.08 });
      // No clause while the seven days count none: stats that do not exist read as 0.
      const hedges = (n: number) => build({ ...raw, counters: [...raw.counters.filter((x) => !x.key.startsWith("stat:llm:hedged:")), ...(n > 0 ? [stat("llm:hedged", "2026-12-08", n)] : [])] }, now, opts);
      expect(hedges(0).cost).toMatchObject({ uncounted_calls: 0, uncounted_usd: 0 });
      expect(costLine(lines(render(hedges(0))))).toMatch(/, excluding sort scoring\.$/);
      expect(costLine(lines(render(hedges(1))))).toMatch(/ excluding sort scoring\. Not counted in that: 1 extra model call \(hedges and retries; third calls and corrective retries from 12-15\), about \$0\.00\.$/);
    });
  });

  it("adds third calls and uncached answers to the hedging line once they are counted", () => {
    const hedgingLine = (...more: Raw["counters"]) => lines(render(build({ ...raw, counters: [...raw.counters, ...more] }, now, opts))).find((l) => l.startsWith("Model hedging"));
    const before = "Model hedging, 12-03 to 12-08: 2.0% of calls hedged, the hedge won 50% of those, 1.0% answered after 5 s";
    expect(hedgingLine()).toBe(`${before}.`);
    expect(hedgingLine(stat("llm:third", "2026-12-08", 40), stat("llm:third_won", "2026-12-08", 10))).toBe(`${before}; a third call on 40, it won 10.`);
    expect(hedgingLine(stat("llm:third", "2026-12-07", 1_200), stat("llm:third", "2026-12-08", 34))).toBe(`${before}; a third call on 1,234, it won 0.`);
    // Uncached answers are a share of the calls of the days from the first that counts one: 400
    // of the 8,000 calls of 12-08, not of the 40,000 of all four days.
    const third = [stat("llm:third", "2026-12-08", 40), stat("llm:third_won", "2026-12-08", 10)];
    expect(hedgingLine(...third, stat("llm:uncached", "2026-12-08", 400))).toBe(`${before}; a third call on 40, it won 10; 5.0% of calls got an uncached answer.`);
    // A later day that counts none is still among them: 600 of 12,000 + 8,000.
    expect(hedgingLine(stat("llm:uncached", "2026-12-07", 600))).toBe(`${before}; 3.0% of calls got an uncached answer.`);
    const c = build({ ...raw, counters: [...raw.counters, ...third, stat("llm:uncached", "2026-12-08", 400)] }, now, opts);
    expect(c.hedging).toMatchObject({ hedged_pct: 2, third: 40, third_won: 10, uncached_pct: 5 });
    expect(c.llm_by_day.at(-1)).toMatchObject({ day: "2026-12-08", third: 40, third_won: 10, uncached: 400, corrected: 0 });
  });

  it("keeps the value columns in line", () => {
    const table = render(checkin).split("\n").slice(4, 18);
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
    expect(page).toContain("1 Active players per school day 100 122 83 130 at least 83");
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
    // Never empty-handed adds its two queries once it has a start day, and not saved its one; the data checks are one.
    expect(columns).toHaveLength(11 + (NEVER_EMPTY_FROM === null ? 0 : 2) + (SAVE_LAB_FROM === null ? 0 : 1));
    expect(columns.filter((c) => c === "" || identifier.test(c))).toEqual([]);
    expect(returned("WITH c AS (SELECT 1) SELECT day, p.public_id, count(*) AS n FROM c")).toMatch(identifier); // the check can see one
    // Counter keys of per-player and per-address rules hold player ids and IP hashes: only the daily stats and the global budgets are read.
    expect(asked.find((sql) => sql.includes(".counters"))).toMatch(/ WHERE key LIKE 'stat:%' OR key LIKE 'rl:budget\.%'$/);
    expect(out.neverEmpty?.from ?? null).toBe(NEVER_EMPTY_FROM);
    expect(out.saveLab?.from ?? null).toBe(SAVE_LAB_FROM);
    const none = await collect(db as never, "alchemy", [], "2026-12-08", null, null);
    expect(none.neverEmpty).toBeNull();
    expect(none.saveLab).toBeNull();
    expect(asked).toHaveLength(columns.length + 11);
    // With the start day of not saved alone, its one query is the twelfth.
    await collect(db as never, "alchemy", [], "2026-12-08", null, "2026-12-15");
    expect(asked).toHaveLength(columns.length + 11 + 12);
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
    const row = { corrupt_cost: "0", broken_recipes: "2", bad_state: "0", challenge_gaps: "1", int4_max: "669254" };
    const db = { query: async (sql: string) => (asked.push(sql), { rows: sql.includes("AS challenge_gaps") ? [row] : [] }) };
    const out = await collect(db as never, "alchemy", [], "2026-12-08", null);
    expect(out.dataChecks).toEqual({ corrupt_cost: 0, broken_recipes: 2, bad_state: 0, challenge_gaps: 1, int4_max: 669_254 });
    const mine = asked.filter((s) => s.includes("AS challenge_gaps"));
    expect(mine).toHaveLength(1);
    const sql = mine[0]!;
    expect(returned(sql)).toBe("corrupt_cost, broken_recipes, bad_state, challenge_gaps, int4_max");
    // Elements: the lookups by id of a recipe's parts and of a day's targets, and one read of the
    // whole table for both counts and both largest values.
    expect(sql.match(/\b(?:FROM|JOIN) alchemy\.elements\b( e\b)?/g)).toEqual(["JOIN alchemy.elements e", "FROM alchemy.elements e", "FROM alchemy.elements"]);
    expect(sql).toMatch(/max\(steps\) AS max_steps,\s+max\(image_attempts\) AS max_image_attempts\s+FROM alchemy\.elements\) AS el\) AS d$/);
    expect(sql.match(/count\(\*\) FILTER \(WHERE /g)).toHaveLength(2);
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
    const out = await collect(db as never, "alchemy", [], "2026-12-08", "2026-12-04", "2026-12-15");
    expect(out.dataChecks).toEqual({ error: "canceling statement due to statement timeout" });
    expect(db.asked).toHaveLength(14); // the three queries after it still ran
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
    const out = await collect(db as never, "alchemy", ["internal-id"], "2026-12-08", "2026-12-04", null);
    expect(asked).toHaveLength(13);
    expect(asked.map((a) => returned(a.sql)).filter((c) => c === "" || identifier.test(c))).toEqual([]);
    const mine = asked.slice(-2);
    expect(mine.map((a) => returned(a.sql).split(",")[0])).toEqual(["arm", "arm"]);
    expect(mine.map((a) => a.params)).toEqual(Array(2).fill([["internal-id"], "2026-12-04", "2026-12-08"]));
    expect(out.neverEmpty).toEqual({ from: "2026-12-04", yield: [], day0: [] });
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

  it("have a start day for not saved whenever it ships switched on", () => {
    // The flag and the day are set together (server/game/arm.ts); the day stays once it is off again.
    expect(SAVE_SHIPPED_ON && SAVE_LAB_FROM === null).toBe(false);
    expect(SAVE_LAB_FROM ?? "2026-12-15").toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("read not saved in one statement: the records of flagged network-days by arm, and the flagged networks", async () => {
    const asked: { sql: string; params: unknown[] }[] = [];
    const rows = [
      { networks: 5, arm: "control", records: 150, keyed: 15, opened: 2, later: 6 },
      { networks: 5, arm: "treatment", records: 160, keyed: 56, opened: 20, later: 28 },
    ];
    const db = { query: async (sql: string, params: unknown[] = []) => (asked.push({ sql, params }), { rows: sql.includes(".forgetful_nets") ? rows : [] }) };
    const out = await collect(db as never, "alchemy", ["internal-id"], "2026-12-17", null, "2026-12-15");
    expect(asked).toHaveLength(12);
    const mine = asked.filter((a) => a.sql.includes(".forgetful_nets"));
    expect(mine).toHaveLength(1);
    const { sql, params } = mine[0]!;
    expect(params).toEqual([["internal-id"], "2026-12-15", "2026-12-17"]);
    expect(out.saveLab).toEqual({
      from: "2026-12-15",
      networks: 5,
      arms: [
        { arm: "control", records: 150, keyed: 15, opened: 2, later: 6 },
        { arm: "treatment", records: 160, keyed: 56, opened: 20, later: 28 },
      ],
    });
    // Counts only: no player id, public id, IP hash or key.
    expect(returned(sql)).toBe("n.networks::INT4 AS networks, a.arm, a.records::INT4 AS records, a.keyed::INT4 AS keyed, a.opened::INT4 AS opened, a.later::INT4 AS later");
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
    expect(sql).toMatch(/FROM n LEFT JOIN a ON true ORDER BY 2$/);
    // The SQL splits players exactly as the server does (armOf): the same digit, the same odd values.
    const rule = /substr\(p\.public_id::STRING, (\d+), 1\) IN \(([^)]*)\) THEN 'treatment' ELSE 'control'/.exec(sql);
    expect(Number(rule?.[1])).toBe(SAVE_LAB.digit + 1); // substr counts from 1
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
    const out = await collect(failing(".forgetful_nets", missing) as never, "alchemy", [], "2026-12-13", "2026-12-07", "2026-12-15");
    expect(asked).toHaveLength(14); // every other query ran
    expect(out.saveLab).toEqual({ from: "2026-12-15", error: missing });
    expect(out.neverEmpty).toEqual({ from: "2026-12-07", yield: [], day0: [] });
    const opts = { weeks: 4, imageCap: 2_000, openaiDailyUsd: 16.5 };
    const now = at("2026-12-15T03:00:00Z");
    const c = build({ ...out, ga: null, gaNote: null }, now, opts);
    expect(c.save_lab).toMatchObject({ from: "2026-12-15", unread: missing, networks: null, control: null, treatment: null, later_difference: null });
    // One line of its own after the never empty-handed block; the page above it is as it was.
    const page = render(c).split("\n");
    expect(page.slice(-2)).toEqual(["", `Experiment: not saved is not yet readable (${missing}).`]);
    expect(page.at(-3)).toMatch(/^ {2}\S/); // the last line of that block
    const before = render(build({ ...out, saveLab: null, ga: null, gaNote: null }, now, opts)).split("\n");
    expect(page.slice(0, -1)).toEqual(before.slice(0, -1));
    // Any error of that one query reads the same way, in one line.
    const slow = await collect(failing(".forgetful_nets", "canceling statement due to\n  statement timeout ") as never, "alchemy", [], "2026-12-13", null, "2026-12-15");
    expect(slow.saveLab).toEqual({ from: "2026-12-15", error: "canceling statement due to statement timeout" });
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
      stops: ["2026-12-18", "2027-02-26"],
      next_stop: "2026-12-18",
      school_days_left: 8,
      yield: { control: yields[0], treatment: yields[1], difference: { diff: expect.closeTo(0.1, 6), low: expect.closeTo(0.07228, 5), high: expect.closeTo(0.12772, 5) } },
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
  /** The experiment's lines: from its title to the next blank line. */
  const block = (page: string[]) => {
    const from = page.findIndex((l) => l.startsWith("Experiment: not saved"));
    const end = page.indexOf("", from);
    return page.slice(from, end === -1 ? undefined : end);
  };
  const blockOf = (raw: Raw, nowMs = now) => block(lines(render(build(raw, nowMs, opts))));

  // Not saved is on and never empty-handed off, whatever they ship as: a test of the other state sets it.
  beforeEach(() => {
    SAVE_LAB.enabled = true;
    NEVER_EMPTY.enabled = false;
  });
  afterEach(() => {
    SAVE_LAB.enabled = SAVE_SHIPPED_ON;
    NEVER_EMPTY.enabled = SHIPPED_ON;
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
      plan: { keyRead: "2026-12-19", keyBarPct: 30, decidedFrom: "2027-01-04", decidedTo: "2027-01-22", read: "2027-01-30", keepPoints: 8, minRecords: 120, hardStop: "2027-02-26" },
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
      "Holding a lab key: 10.0% control, 35.0% treatment (this week's bar: 30% in treatment).",
      "Opened again by key: 2 control, 20 treatment.",
      "Played on a later day within 7 days: 4.0% (6 of 150) control, 17.5% (28 of 160) treatment, difference +13.5 points (95% interval +6.8 to +20.2). Keep at +8 with 120 an arm, on January records.",
    ]);
    // Its own block after the one line of never empty-handed, which has no start day here.
    const page = render(build(running, now, opts)).split("\n");
    const title = page.indexOf(TITLE);
    expect(page.slice(title - 3, title)).toEqual(["Your school today, last 7 days: none yet.", "Experiment: never empty-handed is built and switched off.", ""]);
    expect(page[title + 1]).toBe("  Since 12-15 on 5 flagged networks: 150 control and 160 treatment activated new records.");
    expect(page).toHaveLength(title + 5); // the block ends the page
    // Thousands get their comma, and a difference below zero its sign.
    const worse = withArms(1, { arm: "control", records: 1_200, keyed: 120, opened: 0, later: 120 }, { arm: "treatment", records: 1_000, keyed: 300, opened: 31, later: 50 });
    expect(blockOf(worse).slice(1)).toEqual([
      "Since 12-15 on 1 flagged network: 1,200 control and 1,000 treatment activated new records.",
      "Holding a lab key: 10.0% control, 30.0% treatment (this week's bar: 30% in treatment).",
      "Opened again by key: 0 control, 31 treatment.",
      "Played on a later day within 7 days: 10.0% (120 of 1,200) control, 5.0% (50 of 1,000) treatment, difference -5.0 points (95% interval -7.2 to -2.8). Keep at +8 with 120 an arm, on January records.",
    ]);
  });

  it("stands apart from the never empty-handed block, each after a blank line", () => {
    const both: Raw = { ...running, neverEmpty: { from: "2026-12-07", yield: [], day0: [] } };
    const page = render(build(both, now, opts)).split("\n");
    const first = page.findIndex((l) => l.startsWith("Experiment: never empty-handed (stop"));
    const second = page.indexOf(TITLE);
    expect(page[first - 1]).toBe("");
    expect(page.slice(second - 2, second)).toEqual(["  It is switched off now (NEVER_EMPTY.enabled in server/game/arm.ts).", ""]);
    // One line of not saved after that block stands alone too, and before the notes.
    const unread: Raw = { ...both, saveLab: { from: "2026-12-15", error: "no such table" }, gaNote: "No Google key, so the two GA rows are left out." };
    expect(render(build(unread, now, opts)).split("\n").slice(-5)).toEqual([
      "  It is switched off now (NEVER_EMPTY.enabled in server/game/arm.ts).",
      "",
      "Experiment: not saved is not yet readable (no such table).",
      "",
      "Note: No Google key, so the two GA rows are left out.",
    ]);
    // While neither has more than a line, both join the list.
    const neither = render(build({ ...empty, saveLab: { from: "2026-12-15", error: "no such table" } }, now, opts)).split("\n");
    expect(neither.slice(-3)).toEqual([
      "Your school today, last 7 days: none yet.",
      "Experiment: never empty-handed is built and switched off.",
      "Experiment: not saved is not yet readable (no such table).",
    ]);
  });

  it("says so while there is no record yet, with the networks flagged so far", () => {
    expect(blockOf(withArms(0))).toEqual([TITLE, "Since 12-15 on 0 flagged networks: no records yet."]);
    expect(blockOf(withArms(3))).toEqual([TITLE, "Since 12-15 on 3 flagged networks: no records yet."]);
    // Rows that count nothing are no record either.
    expect(blockOf(withArms(1, { arm: "control", records: 0, keyed: 0, opened: 0, later: 0 }))).toEqual([TITLE, "Since 12-15 on 1 flagged network: no records yet."]);
  });

  it("leaves the difference out until an arm has a share between 0 and 100%", () => {
    const tail = (raw: Raw) => blockOf(raw).at(-1);
    // One arm alone: the other has no share at all.
    expect(blockOf(withArms(2, { arm: "treatment", records: 3, keyed: 1, opened: 0, later: 0 })).slice(1)).toEqual([
      "Since 12-15 on 2 flagged networks: 0 control and 3 treatment activated new records.",
      "Holding a lab key: - control, 33.3% treatment (this week's bar: 30% in treatment).",
      "Opened again by key: 0 control, 0 treatment.",
      "Played on a later day within 7 days: - (0 of 0) control, 0.0% (0 of 3) treatment. Keep at +8 with 120 an arm, on January records.",
    ]);
    // On the first days no record has a later day: 0% in both arms is not a difference of exactly 0.
    const first = withArms(4, { arm: "control", records: 25, keyed: 2, opened: 0, later: 0 }, { arm: "treatment", records: 30, keyed: 9, opened: 0, later: 0 });
    expect(tail(first)).toBe("Played on a later day within 7 days: 0.0% (0 of 25) control, 0.0% (0 of 30) treatment. Keep at +8 with 120 an arm, on January records.");
    expect(build(first, now, opts).save_lab.later_difference).toBeNull();
    // One record with a later day is enough for an interval, a wide one.
    const second = withArms(4, { arm: "control", records: 25, keyed: 2, opened: 0, later: 0 }, { arm: "treatment", records: 30, keyed: 9, opened: 1, later: 1 });
    expect(tail(second)).toBe("Played on a later day within 7 days: 0.0% (0 of 25) control, 3.3% (1 of 30) treatment, difference +3.3 points (95% interval -3.2 to +9.9). Keep at +8 with 120 an arm, on January records.");
  });

  it("names the 30% bar as this week's through the first week, and as the first week's after it", () => {
    const keys = (nowMs: number) => blockOf(running, nowMs)[2];
    expect(keys(at("2026-12-16T15:00:00Z"))).toBe("Holding a lab key: 10.0% control, 35.0% treatment (this week's bar: 30% in treatment).");
    // Sunday 12-20: local days are complete through Saturday 12-19, the day of the read.
    expect(keys(at("2026-12-20T15:00:00Z"))).toBe("Holding a lab key: 10.0% control, 35.0% treatment (this week's bar: 30% in treatment).");
    expect(keys(at("2026-12-21T15:00:00Z"))).toBe("Holding a lab key: 10.0% control, 35.0% treatment (the first week's bar was 30% in treatment).");
    expect(keys(at("2027-01-30T15:00:00Z"))).toBe("Holding a lab key: 10.0% control, 35.0% treatment (the first week's bar was 30% in treatment).");
  });

  it("prints one line while it has no start day or cannot be read, and says when it is switched off", () => {
    expect(blockOf(empty)).toEqual(["Experiment: not saved is switched on, but SAVE_LAB_FROM in scripts/analytics/checkin.ts is not set."]);
    expect(build(empty, now, opts).save_lab).toMatchObject({ enabled: true, from: null });
    const unread: Raw = { ...empty, saveLab: { from: "2026-12-15", error: 'relation "alchemy.forgetful_nets" does not exist' } };
    expect(blockOf(unread)).toEqual(['Experiment: not saved is not yet readable (relation "alchemy.forgetful_nets" does not exist).']);
    expect(blockOf(running)).toHaveLength(5);
    SAVE_LAB.enabled = false;
    expect(blockOf(empty)).toEqual(["Experiment: not saved is built and switched off."]);
    // The start day stays once it is off again, and so do its reads.
    expect(blockOf(running).slice(-2)).toEqual([
      "Played on a later day within 7 days: 4.0% (6 of 150) control, 17.5% (28 of 160) treatment, difference +13.5 points (95% interval +6.8 to +20.2). Keep at +8 with 120 an arm, on January records.",
      "It is switched off now (SAVE_LAB.enabled in server/game/arm.ts).",
    ]);
    expect(blockOf(withArms(2))).toEqual([TITLE, "Since 12-15 on 2 flagged networks: no records yet.", "It is switched off now (SAVE_LAB.enabled in server/game/arm.ts)."]);
  });
});

describe("dataChecksLine", () => {
  const clean = { corrupt_cost: 0, broken_recipes: 0, bad_state: 0, challenge_gaps: 0, int4_max: 63_364 };
  it("reads clean when every count is 0 and INT4 values are far from the limit", () => {
    expect(dataChecksLine(clean)).toBe(
      "Data checks: corrupt element costs 0, active recipes with a missing part 0, bad states 0, incomplete challenge days in the next 7 0; largest INT4 value 63,364 (limit 2,147,483,647).",
    );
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
