import { describe, expect, it } from "vitest";
import {
  addDays,
  build,
  type CohortCell,
  cohortStats,
  gaDay,
  isSchoolDay,
  lastLocalDay,
  lastSchoolDays,
  llmDay,
  median,
  outside,
  parseDayCounter,
  planWeeks,
  quietDays,
  type Raw,
  render,
  reportDays,
  schoolDays,
  weekOf,
} from "./checkin.ts";

const DAY = 86_400_000;
const at = (iso: string) => Date.parse(iso);

describe("days and weeks", () => {
  it("labels school days: weekdays outside the listed closures", () => {
    const school = ["2026-11-11", "2026-11-25", "2027-01-04", "2027-02-16"];
    const closed = ["2026-11-26", "2026-11-27", "2026-11-28", "2026-12-21", "2027-01-01", "2027-01-18", "2027-02-15"];
    expect(school.filter(isSchoolDay)).toEqual(school);
    expect(closed.filter(isSchoolDay)).toEqual([]);
    expect(schoolDays("2026-11-23")).toEqual(["2026-11-23", "2026-11-24", "2026-11-25"]);
    expect(schoolDays("2026-12-28")).toEqual([]);
    expect(lastSchoolDays("2026-11-30", 3)).toEqual(["2026-11-24", "2026-11-25", "2026-11-30"]);
    expect(lastSchoolDays("2026-11-10", 5)).toEqual(["2026-11-09", "2026-11-10"]); // nothing before the first local day
  });

  it("starts weeks on Monday", () => {
    expect(weekOf("2026-11-22")).toBe("2026-11-16");
    expect(weekOf("2026-11-16")).toBe("2026-11-16");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("counts a local day as over once every time zone has left it", () => {
    expect(lastLocalDay(at("2026-12-02T01:44:00Z"))).toBe("2026-11-30");
    expect(lastLocalDay(at("2026-12-02T12:00:00Z"))).toBe("2026-12-01");
    expect(reportDays(at("2026-12-02T01:44:00Z"))).toEqual(["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-30", "2026-12-01"]);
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
    const cell = (day0: string, n: number, activated: number, ret7: number, week2: number): CohortCell => ({ day0, ref: "google", device: "chromeos", n, activated, ret7, week2 });
    const cells = [cell("2026-11-09", 100, 80, 30, 10), cell("2026-11-20", 50, 30, 10, 0), cell("2026-11-24", 50, 40, 5, 0)];
    expect(cohortStats(cells, "2026-11-30")).toEqual({
      new_players: 200,
      activated: 150,
      activated_pct: 75,
      any7_n: 150, // 11-24 + 7 is after 11-30
      any7_y: 40,
      any7_pct: 26.7,
      any7_complete: false,
      week2_n: 100,
      week2_y: 10,
      week2_pct: 10,
    });
    expect(cohortStats(cells.slice(0, 2), "2026-11-27")).toMatchObject({ any7_n: 150, any7_complete: true, week2_n: 100 });
    expect(cohortStats([], "2026-11-30")).toMatchObject({ new_players: 0, activated_pct: null, any7_pct: null, any7_complete: false });
  });

  it("flags school days far below the school days around them", () => {
    const days = ["2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-30"].map((day, i) => ({ day, active: i === 4 ? 145 : 300 + 10 * i }));
    expect(quietDays(days)).toEqual([{ day: "2026-11-25", active: 145, around: 330 }]); // median of 320, 330, 350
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
    });
    expect(llmDay("2026-12-04", 10_000, 9_700, 250, counters, false)).toMatchObject({ failed: 50, source: "derived" });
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
  const activeOn = (day: string) => (day === "2026-11-25" ? 40 : day < "2026-11-16" ? 100 : day < "2026-11-23" ? 120 : day < "2026-11-30" ? 110 : day < "2026-12-07" ? 80 : 130);
  const returningOn = (day: string) => (day < "2026-11-16" ? 10 : day < "2026-11-30" ? 20 : day < "2026-12-07" ? 30 : 40);
  const cell = (day0: string, ref: string, device: string, n: number, activated: number, ret7: number): CohortCell => ({ day0, ref, device, n, activated, ret7, week2: 0 });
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
    ],
    recipes: firstWeek.map((day) => ({ day, n: 9_700 })),
    worldFirsts: [...firstWeek.map((day) => ({ day, n: 1_000, painted: 500 })), { day: "2026-12-07", n: 1_000, painted: 300 }, { day: "2026-12-08", n: 500, painted: 250 }],
    reports: [
      { name: "Mud Pie", status: "active", reason: "inappropriate" },
      { name: "Mud Pie", status: "active", reason: "inappropriate" },
      { name: "Steam", status: "active", reason: "wrong" },
    ],
    ga: [
      { day: "2026-12-02", combining_users: 200, error_users: 20, error_events: 60, limits: [] },
      { day: "2026-12-03", combining_users: 200, error_users: 30, error_events: 90, limits: [] },
      { day: "2026-12-04", combining_users: 200, error_users: 40, error_events: 120, limits: [] },
      { day: "2026-12-07", combining_users: 200, error_users: 60, error_events: 400, limits: [{ limit: "platform", users: 12, events: 300 }, { limit: "llm.player", users: 6, events: 30 }] },
      { day: "2026-12-08", combining_users: 200, error_users: 44, error_events: 150, limits: [{ limit: "llm.player.day", users: 1, events: 80 }] },
    ],
    gaNote: null,
  };
  const checkin = build(raw, now, { weeks: 4, imageCap: 2_000 });
  const lines = (page: string) => page.split("\n").map((l) => l.replace(/\s+/g, " ").trim());

  it("builds the weeks, the school days and the lines", () => {
    expect(checkin.plan).toEqual({ reference: ["2026-11-09", "2026-11-16"], current: "2026-11-30", so_far: "2026-12-07" });
    expect(checkin.weeks.map((w) => [w.week, w.school_days, w.school_days_done, w.complete])).toEqual([
      ["2026-11-09", 5, 5, true],
      ["2026-11-16", 5, 5, true],
      ["2026-11-23", 3, 3, true],
      ["2026-11-30", 5, 5, true],
      ["2026-12-07", 5, 2, false],
    ]);
    expect(checkin.weeks[3]).toMatchObject({ new_players: 320, activated: 240, google_share_pct: 75, any7_n: 270, any7_y: 48, any7_complete: false, schools: 3, llm_calls: 50_000, llm_failed: 350 });
    expect(checkin.weeks[4]).toMatchObject({ new_players: 80, schools: null, llm_calls: 20_000, llm_failed: 280, llm_failed_pct: 1.4 });
    expect(checkin.llm_by_day.map((x) => [x.day.slice(5), x.failed, x.source])).toEqual([
      ["11-30", 50, "derived"],
      ["12-01", 50, "derived"],
      ["12-02", 50, "derived"],
      ["12-03", 50, "derived"],
      ["12-04", 150, "counters"],
      ["12-07", 240, "counters"],
      ["12-08", 40, "counters"],
    ]);
    expect(checkin.hedging).toEqual({ from: "2026-12-03", to: "2026-12-08", hedged_pct: 2, hedge_won_pct: 50, late_pct: 1 }); // from the counters' first day
    expect(checkin.denials).toEqual([
      { rule: "llm.player", events: 40, ga_users: 6 },
      { rule: "llm.player.day", events: 90, ga_users: 1 },
    ]);
    expect(checkin.cost).toMatchObject({ from: "2026-12-02", to: "2026-12-08", images: 9_500, model_calls: 50_000, total_usd: 55.35, per_30_days_usd: 237 });
    expect(checkin.function_calls).toMatchObject({ month: "2026-12", month_to_date: 60_870, last_30_days: 208_050, last_30_days_pct: 10.4 });
    expect(checkin.cohorts_by_ref_class.find((r) => r.week === "2026-11-30" && r.ref === "direct")).toMatchObject({ new_players: 120, activated_pct: 50, any7_pct: 15 });
    expect(checkin.cohorts_by_device.filter((r) => r.week === "2026-11-30").map((r) => [r.device, r.new_players])).toEqual([["chromeos", 150], ["ipad", 50], ["windows", 120]]);
    expect(checkin.cohorts_by_day.at(-1)).toMatchObject({ day0: "2026-12-07", new_players: 80 });
    expect(Object.keys(checkin.stats)).toEqual(["fizzle", "llm", "denied"]);
    expect(checkin.budgets_by_day.at(-1)).toEqual({ day: "2026-12-08", llm: 8_000, image: 1_500 });
    expect(JSON.stringify(checkin)).not.toMatch(/ip_hash|public_id|player_id/);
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
      "8 World-firsts painted within 1 h - - 50% 37% at least 35%",
      "",
      "School day (UTC) 12-02 12-03 12-04 12-07 12-08 Normal",
      "7 Model calls 10,000 10,000 10,000 12,000 8,000",
      "failed 0.5% 0.5% 1.5% ! 2.0% ! 0.5% up to 1%",
      "GA users with a real error 10% 15% 20% 30%~ ! 22%~ up to 25%",
      "GA platform-limited users 0 0 0 12~ ! 0~ up to 9",
      "8 World-firsts painted within 1 h 50% 50% 50% 30% ! 50% at least 35%",
      "images used of 2,000 2,000 2,000 2,000 2,000 1,500",
      "",
      "Model hedging, 12-03 to 12-08: 2.0% of calls hedged, the hedge won 50% of those, 1.0% answered after 5 s.",
      "Server denials, 12-02 to 12-08 (users from GA, added up over the days): llm.player 40 events, 6 users; llm.player.day 90 events, 1 user. Art rules are in row 8.",
      "Element reports, last 7 days: 3, 2 marked inappropriate: Mud Pie.",
      "Cost, 12-02 to 12-08: 9,500 images at $0.0053 and 50,000 model calls at about $0.0001 come to $55.35, about $237 per 30 days.",
      "Function calls, a floor from database counts: 60,870 so far in December, 208,050 in the last 30 days (10% of the 2,000,000 a month allowed).",
      "",
      "Note: Wed 11-25 had 40 active players, 42% of the school days around it. If schools were closed, add it to CLOSURES in scripts/analytics/checkin.ts.",
      "Note: Failed model calls through 12-03 are derived: calls minus new recipes minus fizzles.",
    ]);
  });

  it("keeps the value columns in line", () => {
    const table = render(checkin).split("\n").slice(4, 18);
    // The four marked values of the latest week end in the same column, under the week's date.
    const marked = table.filter((l) => /^(1 |    direct|4 |6 )/.test(l));
    expect(marked.map((l) => l.indexOf(" !"))).toEqual(Array(4).fill(table[0]!.indexOf("11-30") + 5));
  });

  it("works from the database alone", () => {
    const page = lines(render(build({ ...raw, ga: null, gaNote: "No Google key, so the two GA rows are left out." }, now, { weeks: 4, imageCap: 2_000 })));
    expect(page.some((l) => l.startsWith("GA "))).toBe(false);
    expect(page).toContain("Server denials, 12-02 to 12-08: llm.player.day 90 events; llm.player 40 events. Art rules are in row 8.");
    expect(page.at(-1)).toBe("Note: No Google key, so the two GA rows are left out.");
  });

  it("says so when there is nothing to report yet", () => {
    const empty: Raw = { cohort: [], activity: [], schools: [], counters: [], recipes: [], worldFirsts: [], reports: [], ga: null, gaNote: null };
    const page = lines(render(build(empty, at("2026-11-09T08:00:00Z"), { weeks: 4, imageCap: 2_000 })));
    expect(page.some((l) => l.startsWith("Week of") || l.startsWith("School day"))).toBe(false);
    expect(page).toContain("Model hedging: no stat:llm counters yet.");
    expect(page).toContain("Server denials: no school day yet.");
    expect(page).toContain("Element reports, last 7 days: none.");
  });
});
