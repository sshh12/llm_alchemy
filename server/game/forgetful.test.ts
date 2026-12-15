import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ db: vi.fn() }));
vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = []) => m.db(text, params),
  q1: async (text: string, params: unknown[] = []) => ((await m.db(text, params)) as unknown[])[0],
}));

const { SAVE_LAB } = await import("./arm.ts");
const { FORGETFUL, clearForgetfulCache, forgetfulSql, forgets, forgetsFor, noteForgetful } = await import("./forgetful.ts");
const { statKey } = await import("../ratelimit.ts");

// The fake answers the statement with counts: it does not run SQL. The statement's text is
// pinned below so that a change to it is deliberate, and its logic was run on CockroachDB over
// inline rows in place of the two tables when it was written (2026-12-14).

const NET = "net-hash-A";
const T0 = Date.parse("2026-12-14T15:00:00Z");
const DAY_MS = 86_400_000;
const MINUTE = 60_000;

const sqls = () => m.db.mock.calls.map((c) => String(c[0]));
const isRule = (sql: string) => sql.includes("players_created_net_idx");
const isNote = (sql: string) => sql.includes("forgetful_nets");
const isStat = (sql: string) => sql.includes("test.counters");

interface Counts {
  records: number;
  recordDays: number;
  returned: number;
  moves: number;
  moveDays: number;
}
const counts = (over: Partial<Counts> = {}): Counts => ({ records: 0, recordDays: 0, returned: 0, moves: 0, moveDays: 0, ...over });

/** Answer the rule's statement with one network's counts, as the database returns them (INT8 as strings). */
function serve(over: Partial<Counts> = {}): void {
  const c = counts(over);
  m.db.mockImplementation(async (sql: string) =>
    isRule(sql)
      ? [{ records: String(c.records), record_days: String(c.recordDays), returned: String(c.returned), moves: String(c.moves), move_days: String(c.moveDays) }]
      : [],
  );
}

/** A network whose labs do not come back: 40 one-sitting records over nine days. */
const WIPING = { records: 40, recordDays: 9, returned: 2 };

beforeEach(() => {
  m.db.mockReset();
  m.db.mockResolvedValue([]);
  clearForgetfulCache();
  SAVE_LAB.enabled = true;
});

afterEach(() => {
  vi.restoreAllMocks(); // the console.warn spies
});

describe("the rule on a network's counts", () => {
  it("ships with the measured numbers", () => {
    expect(FORGETFUL).toEqual({ windowDays: 28, settleDays: 2, minRecords: 10, minDays: 3, maxReturnPct: 20, minMoves: 6 });
  });

  it("a wiping network passes (A): ten records on three days, at most 20% of them back on a later day", () => {
    expect(forgets(counts(WIPING))).toBe(true);
    expect(forgets(counts({ records: 10, recordDays: 3, returned: 0 }))).toBe(true);
    expect(forgets(counts({ records: 37, recordDays: 12, returned: 5 }))).toBe(true); // 13.5%, the highest measured
    expect(forgets(counts({ records: 10, recordDays: 3, returned: 2 }))).toBe(true); // exactly 20%
    expect(forgets(counts({ records: 15, recordDays: 3, returned: 3 }))).toBe(true); // exactly 20%, no rounding error
  });

  it("a keeping network does not", () => {
    expect(forgets(counts({ records: 100, recordDays: 20, returned: 31 }))).toBe(false); // the next network measured
    expect(forgets(counts({ records: 100, recordDays: 20, returned: 21 }))).toBe(false);
    expect(forgets(counts({ records: 10, recordDays: 3, returned: 3 }))).toBe(false);
    expect(forgets(counts({ records: 2_000, recordDays: 28, returned: 1_400 }))).toBe(false);
  });

  it("a brand-new network does not: under ten records, or under three days", () => {
    expect(forgets(counts())).toBe(false);
    expect(forgets(counts({ records: 9, recordDays: 9, returned: 0 }))).toBe(false);
    expect(forgets(counts({ records: 60, recordDays: 2, returned: 0 }))).toBe(false); // two big mornings
    expect(forgets(counts({ records: 1, recordDays: 1, returned: 0 }))).toBe(false); // a home
  });

  it("(B) passes on key moves alone: six fresh browsers left for another lab, on three days", () => {
    expect(forgets(counts({ moves: 6, moveDays: 3 }))).toBe(true);
    expect(forgets(counts({ moves: 5, moveDays: 5 }))).toBe(false);
    expect(forgets(counts({ moves: 30, moveDays: 2 }))).toBe(false);
    // It keeps a network flagged once (A) has run out of keyless records.
    expect(forgets(counts({ records: 4, recordDays: 2, returned: 0, moves: 40, moveDays: 8 }))).toBe(true);
    expect(forgets(counts({ records: 3, recordDays: 3, returned: 2, moves: 18, moveDays: 6 }))).toBe(true);
  });

  it("(B) yields to (A)'s own evidence: a school that keeps its players, where a few children type a key", () => {
    // The two such networks measured on 2026-12-14: 22 of 33 and 7 of 20 came back, with 8 and 7 moves.
    expect(forgets(counts({ records: 33, recordDays: 6, returned: 22, moves: 8, moveDays: 4 }))).toBe(false);
    expect(forgets(counts({ records: 20, recordDays: 8, returned: 7, moves: 7, moveDays: 7 }))).toBe(false);
    expect(forgets(counts({ records: 100, recordDays: 20, returned: 60, moves: 6, moveDays: 3 }))).toBe(false);
    // At the 20% line (A)'s records do not contradict it, and under ten records they say nothing.
    expect(forgets(counts({ records: 10, recordDays: 2, returned: 2, moves: 6, moveDays: 3 }))).toBe(true);
    expect(forgets(counts({ records: 9, recordDays: 2, returned: 9, moves: 6, moveDays: 3 }))).toBe(true);
    // Both clauses together, the largest forgetting school: 1 of 155 came back, 44 moves.
    expect(forgets(counts({ records: 155, recordDays: 15, returned: 1, moves: 44, moveDays: 5 }))).toBe(true);
  });
});

describe("forgetsFor (what bootstrap sends as saveLab.forgets)", () => {
  it("answers the rule for the request's network, from one statement", async () => {
    serve(WIPING);
    expect(await forgetsFor(NET, T0)).toBe(true);
    serve({ records: 100, recordDays: 20, returned: 31 });
    expect(await forgetsFor("net-hash-B", T0)).toBe(false);
    serve({ moves: 6, moveDays: 3 });
    expect(await forgetsFor("net-hash-C", T0)).toBe(true);
    expect(m.db).toHaveBeenCalledTimes(3);
    expect(sqls().every(isRule)).toBe(true);
  });

  it("reads the last 28 days of the network, and no row at all means it does not forget", async () => {
    expect(await forgetsFor(NET, T0)).toBe(false); // the fake's default: no row
    const [, params] = m.db.mock.calls[0]!;
    expect(params).toEqual([NET, "2026-11-16T15:00:00.000Z", "2026-12-12T15:00:00.000Z"]);
    expect(params).toEqual([NET, new Date(T0 - 28 * DAY_MS).toISOString(), new Date(T0 - 2 * DAY_MS).toISOString()]);
  });

  it("reads players only by the partial index, bounded, and writes nothing", async () => {
    const sql = forgetfulSql();
    // Every read of players is the one index scan: the network, the index's own predicate, the window.
    expect(sql.match(/test\.players\b/g)).toHaveLength(1);
    expect(sql).toContain("FROM test.players@players_created_net_idx AS p");
    expect(sql).toMatch(/WHERE p\.created_ip_hash = \$1 AND p\.created_ip_hash IS NOT NULL AND p\.created_at >= \$2::TIMESTAMPTZ\s+ORDER BY p\.created_at DESC LIMIT 3000/);
    // Each player's days by primary key.
    expect(sql.match(/test\.player_days\b/g)).toHaveLength(1);
    expect(sql).toContain("FROM born b INNER LOOKUP JOIN test.player_days d ON d.player_id = b.id");
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|UPSERT)\b/);
    serve(WIPING);
    await forgetsFor(NET, T0);
    expect(sqls()).toEqual([sql]);
  });

  it("records created in the last 2 days are not counted in (A), while their key moves count in (B)", () => {
    const sql = forgetfulSql();
    const lab = sql.slice(sql.indexOf("lab AS ("), sql.indexOf("kept AS ("));
    const moved = sql.slice(sql.indexOf("moved AS ("));
    expect(lab).toContain("WHERE b.created_at < $3::TIMESTAMPTZ");
    expect(sql.match(/\$3/g)).toHaveLength(1); // $3 is two days before now (the test above)
    expect(moved).toContain("FROM born");
    expect(moved).toContain("WHERE switched_away_at IS NOT NULL");
    expect(moved).not.toContain("$");
  });

  it("(A) counts real keyless players who combined on their first day, and a return is a later combining day", () => {
    const sql = forgetfulSql();
    const lab = sql.slice(sql.indexOf("lab AS ("), sql.indexOf("kept AS ("));
    const kept = sql.slice(sql.indexOf("kept AS ("), sql.indexOf("moved AS ("));
    // Real (not a bot, not left empty for another lab, not a legacy player) and never opened by a key.
    expect(lab).toContain("b.acq_ua_class IS DISTINCT FROM 'bot' AND b.switched_away_at IS NULL AND b.legacy_user_id IS NULL");
    expect(lab).toContain("AND b.lab_key_used_at IS NULL");
    expect(lab).toContain("min(d.day) AS day0");
    expect(lab).toContain("min(d.day) FILTER (WHERE d.combines > 0) AS first_combine");
    expect(lab).toContain("max(d.day) FILTER (WHERE d.combines > 0) AS last_combine");
    expect(lab).toContain("GROUP BY b.id, b.created_at");
    // Activated: combined on the first day, which came within two days of creation (the check-in's cohort).
    expect(kept).toContain("WHERE first_combine = day0 AND day0 <= born_day + 2");
    expect(kept).toContain("count(*) FILTER (WHERE last_combine > day0) AS returned");
    // Different UTC days of creation, for both floors.
    expect(kept).toContain("count(DISTINCT born_day) AS record_days");
    expect(lab).toContain("(b.created_at AT TIME ZONE 'UTC')::DATE AS born_day");
    expect(sql).toContain("count(DISTINCT (created_at AT TIME ZONE 'UTC')::DATE) AS move_days");
  });

  it("the cache answers the second call without a query, per network, and expires after ten minutes", async () => {
    serve(WIPING);
    expect(await forgetsFor(NET, T0)).toBe(true);
    serve(); // the network's counts change: the kept answer does not
    expect(await forgetsFor(NET, T0 + 1)).toBe(true);
    expect(await forgetsFor(NET, T0 + 10 * MINUTE - 1)).toBe(true);
    expect(m.db).toHaveBeenCalledTimes(1);
    expect(await forgetsFor("net-hash-B", T0 + 1)).toBe(false); // another network has its own entry
    expect(m.db).toHaveBeenCalledTimes(2);
    expect(await forgetsFor(NET, T0 + 10 * MINUTE)).toBe(false);
    expect(m.db).toHaveBeenCalledTimes(3);
    // The new answer's window is read from the new moment.
    expect(m.db.mock.calls[2]![1]).toEqual([NET, new Date(T0 + 10 * MINUTE - 28 * DAY_MS).toISOString(), new Date(T0 + 10 * MINUTE - 2 * DAY_MS).toISOString()]);
  });

  it("a class created together asks once", async () => {
    serve(WIPING);
    const answers = await Promise.all(Array.from({ length: 30 }, () => forgetsFor(NET, T0)));
    expect(answers.every((a) => a === true)).toBe(true);
    expect(m.db).toHaveBeenCalledTimes(1);
  });

  it("an error answers false, with one warning, and is not kept", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockRejectedValueOnce(new Error("connection reset"));
    // Thirty players created together share the failed read: one warning, thirty times false.
    const answers = await Promise.all(Array.from({ length: 30 }, () => forgetsFor(NET, T0)));
    expect(answers.every((a) => a === false)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[forgetful] rule not read", "connection reset");
    expect(JSON.stringify(warn.mock.calls)).not.toContain(NET); // the hash is never logged
    // The next player created there asks again.
    serve(WIPING);
    expect(await forgetsFor(NET, T0 + 1_000)).toBe(true);
    expect(m.db).toHaveBeenCalledTimes(2);
  });

  it("answers false before migration 0014 (no index): the statement fails instead of scanning the table", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockRejectedValue(Object.assign(new Error('index "players_created_net_idx" not found'), { code: "42704" }));
    expect(await forgetsFor(NET, T0)).toBe(false);
    expect(await forgetsFor(NET, T0 + 1_000)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("never throws, whatever is thrown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockImplementationOnce(() => {
      throw "not even an Error";
    });
    await expect(forgetsFor(NET, T0)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith("[forgetful] rule not read", "not even an Error");
  });

  it("asks nothing while the experiment is off", async () => {
    SAVE_LAB.enabled = false;
    serve(WIPING);
    expect(await forgetsFor(NET, T0)).toBe(false);
    expect(m.db).not.toHaveBeenCalled();
    // Nothing was kept from the time it was off.
    SAVE_LAB.enabled = true;
    expect(await forgetsFor(NET, T0 + 1)).toBe(true);
  });
});

describe("noteForgetful (the record of a flagged network-day)", () => {
  it("notes the network and the UTC day, and counts the player in the daily stat", async () => {
    await noteForgetful(NET, T0);
    const note = m.db.mock.calls.find((c) => isNote(String(c[0])))!;
    expect(String(note[0])).toBe("INSERT INTO test.forgetful_nets (net, day) VALUES ($1, $2::DATE) ON CONFLICT (net, day) DO NOTHING");
    expect(note[1]).toEqual([NET, "2026-12-14"]);
    const stat = m.db.mock.calls.find((c) => isStat(String(c[0])))!;
    expect((stat[1] as unknown[]).slice(0, 2)).toEqual([statKey("save:flagged", T0), 1]);
    expect(m.db).toHaveBeenCalledTimes(2);
  });

  it("the day is the UTC date, not the school's", async () => {
    await noteForgetful(NET, Date.parse("2026-12-15T00:30:00Z")); // 4:30 pm on the 14th in California
    expect(m.db.mock.calls.find((c) => isNote(String(c[0])))![1]).toEqual([NET, "2026-12-15"]);
  });

  it("writes one row attempt per flagged player: the primary key keeps one row a day", async () => {
    await noteForgetful(NET, T0);
    await noteForgetful(NET, T0 + MINUTE);
    expect(sqls().filter(isNote)).toHaveLength(2);
    expect(sqls().filter(isNote).every((sql) => sql.includes("ON CONFLICT (net, day) DO NOTHING"))).toBe(true);
    expect(sqls().filter(isStat)).toHaveLength(2);
  });

  it("never throws when the table is missing (before migration 0014), and still counts the player", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockImplementation(async (sql: string) => {
      if (isNote(sql)) throw Object.assign(new Error('relation "test.forgetful_nets" does not exist'), { code: "42P01" });
      return [];
    });
    await expect(noteForgetful(NET, T0)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[forgetful] network-day not noted", 'relation "test.forgetful_nets" does not exist');
    expect(sqls().filter(isStat)).toHaveLength(1);
  });

  it("never throws when every write fails, and never logs the network", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockRejectedValue(new Error("connection reset"));
    await expect(noteForgetful(NET, T0)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2); // the row and the stat (bumpStat logs its own)
    expect(JSON.stringify(warn.mock.calls)).not.toContain(NET);
  });
});
