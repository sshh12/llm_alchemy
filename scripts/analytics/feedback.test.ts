// The Ask's review (scripts/analytics/feedback.ts): its pure parts.
import { describe, expect, it } from "vitest";
import { LATEST_COLUMNS, USEFUL_LEN, armStats, bucketDiscoveries, chipTally, decision, feedbackSql, median, parseArgs, rowsToTable, wilson, type FeedbackRow } from "./feedback.ts";

const row = (over: Partial<FeedbackRow> = {}): FeedbackRow => ({
  day: "2026-12-21",
  arm: "a",
  outcome: "shown",
  opened: false,
  chip: null,
  body: null,
  body_len: null,
  flagged: false,
  discoveries: 57,
  days_active: 4,
  device: "chromeos",
  school: true,
  ...over,
});
const sent = (body: string | null, over: Partial<FeedbackRow> = {}) => row({ outcome: "sent", opened: true, body, body_len: body === null ? null : body.length, ...over });

describe("wilson", () => {
  it("is zeros, not NaN, with nothing shown", () => {
    expect(wilson(0, 0)).toEqual({ p: 0, lo: 0, hi: 0 });
  });

  it("gives the textbook interval for 10 of 100", () => {
    const w = wilson(10, 100);
    expect(w.p).toBe(0.1);
    expect(w.lo).toBeCloseTo(0.0552, 3);
    expect(w.hi).toBeCloseTo(0.1744, 3);
  });

  it("stays inside 0..1 at the edges", () => {
    expect(wilson(0, 20).lo).toBe(0);
    expect(wilson(0, 20).hi).toBeGreaterThan(0);
    expect(wilson(20, 20).hi).toBe(1);
  });
});

describe("the small helpers", () => {
  it("median of odd and even counts, and of none", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 10])).toBe(3.5);
    expect(median([])).toBeNull();
  });

  it("buckets the library size", () => {
    expect([39, 40, 99, 100, 249, 250, 5_000].map(bucketDiscoveries)).toEqual(["<40", "40-99", "40-99", "100-249", "100-249", "250+", "250+"]);
  });

  it("parses the command line and refuses what it cannot read", () => {
    expect(parseArgs([])).toEqual({ since: null, until: null, arm: null, latest: 50, flagged: false, blind: false, json: null, schema: undefined });
    expect(parseArgs(["--since", "2026-12-01", "--until", "2026-12-31", "--arm", "c", "--latest", "10", "--flagged", "--blind", "--json", ".analytics/f.json", "--schema", "alchemy_e2e"])).toEqual({
      since: "2026-12-01",
      until: "2026-12-31",
      arm: "c",
      latest: 10,
      flagged: true,
      blind: true,
      json: ".analytics/f.json",
      schema: "alchemy_e2e",
    });
    expect(() => parseArgs(["--since", "12/01"])).toThrow(/--since/);
    expect(() => parseArgs(["--arm", "e"])).toThrow(/--arm/);
    expect(() => parseArgs(["--latest", "-1"])).toThrow(/--latest/);
    expect(() => parseArgs(["--nope"])).toThrow();
  });
});

describe("the per-arm numbers", () => {
  const rows: FeedbackRow[] = [
    ...Array.from({ length: 6 }, () => row()),
    sent("a race mode with friends please"),
    sent("short"), // under USEFUL_LEN: an answer, not a useful one
    sent(null, { chip: "friends" }), // chip only
    row({ outcome: "dismissed", opened: true }),
    row({ outcome: "timeout" }),
    sent("more dragons and castles!!", { arm: "d", chip: "make" }),
    row({ arm: "d" }),
  ];

  it("counts shown, opened, sent, text, chip-only, dismissed and timeout, with both rates and the median length", () => {
    const [a, , , d] = armStats(rows);
    expect(a).toMatchObject({ arm: "a", shown: 11, opened: 4, sent: 3, text: 1, chip_only: 1, dismissed: 1, timeout: 1, median_len: 31 });
    expect(a!.useful.pct).toBe(9.1);
    expect(a!.any.pct).toBe(27.3);
    expect(d).toMatchObject({ shown: 2, sent: 1, text: 1, chip_only: 0, median_len: 26 });
    expect(armStats([])[1]).toMatchObject({ shown: 0, useful: { pct: null, lo: 0, hi: 0 }, median_len: null });
    expect(USEFUL_LEN).toBe(15);
  });

  it("tallies the chips of the answers by arm", () => {
    expect(chipTally(rows)[0]).toEqual({ arm: "a", make: 0, harder: 0, friends: 1, show: 0, none: 2 });
    expect(chipTally(rows)[3]).toEqual({ arm: "d", make: 1, harder: 0, friends: 0, show: 0, none: 0 });
  });

  it("decides nothing before 150 shown in every arm, and names an arm whose interval clears a's", () => {
    expect(decision(armStats(rows))).toEqual({ enough: false, beats_a: [] });
    const big = (arm: FeedbackRow["arm"], useful: number) => [
      ...Array.from({ length: useful }, () => sent("x".repeat(30), { arm })),
      ...Array.from({ length: 200 - useful }, () => row({ arm })),
    ];
    const d = decision(armStats([...big("a", 10), ...big("b", 12), ...big("c", 60), ...big("d", 40)]));
    expect(d).toEqual({ enough: true, beats_a: ["c", "d"] });
  });
});

describe("the latest answers", () => {
  const rows = [sent("first idea here", { day: "2026-12-22", flagged: true }), sent(null, { chip: "make" }), row(), sent("second idea", { arm: "b", discoveries: 300, school: false, device: null }), sent("third")];

  it("holds no id of any kind: exactly these columns", () => {
    expect(LATEST_COLUMNS).toEqual(["day", "arm", "device", "school", "discoveries", "days", "chip", "flagged", "text"]);
    const t = rowsToTable(rows, { latest: 10 });
    for (const r of t) expect(Object.keys(r)).toEqual([...LATEST_COLUMNS]);
    // What the statement reads out: no id, no network.
    const selected = /SELECT([\s\S]*?)FROM/.exec(feedbackSql("alchemy"))![1]!;
    expect(selected).not.toMatch(/\bid\b|player_id|public_id|ip_hash|\bnet\b/);
  });

  it("shows answers with text only, newest first as they come, with the library size in a bucket", () => {
    expect(rowsToTable(rows, { latest: 10 })).toEqual([
      { day: "2026-12-22", arm: "a", device: "chromeos", school: "yes", discoveries: "40-99", days: 4, chip: "", flagged: "!", text: "first idea here" },
      { day: "2026-12-21", arm: "b", device: "-", school: "", discoveries: "250+", days: 4, chip: "", flagged: "", text: "second idea" },
      { day: "2026-12-21", arm: "a", device: "chromeos", school: "yes", discoveries: "40-99", days: 4, chip: "", flagged: "", text: "third" },
    ]);
    expect(rowsToTable(rows, { latest: 1 })).toHaveLength(1);
    expect(rowsToTable(rows, { latest: 10, flagged: true }).map((r) => r.text)).toEqual(["first idea here"]);
  });

  it("blind: hides the arm and shuffles the same way on every run", () => {
    const many = Array.from({ length: 12 }, (_, i) => sent(`idea ${i}`, { arm: i % 2 ? "b" : "c" }));
    const once = rowsToTable(many, { latest: 50, blind: true });
    expect(once.every((r) => r.arm === "?")).toBe(true);
    expect(once.map((r) => r.text)).toEqual(rowsToTable(many, { latest: 50, blind: true }).map((r) => r.text));
    expect(once.map((r) => r.text)).not.toEqual(many.map((r) => r.body));
    expect(new Set(once.map((r) => r.text)).size).toBe(12);
  });
});
