import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ db: vi.fn() }));
vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = []) => m.db(text, params),
  q1: async (text: string, params: unknown[] = []) => ((await m.db(text, params)) as unknown[])[0],
}));

const { activitySql, countActivity, createPlayer, library, recentElements, touchPlayer } = await import("./players.ts");

const undefinedColumn = () => Object.assign(new Error('column "first_at" does not exist'), { code: "42703" });
const sqls = () => m.db.mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  m.db.mockReset();
  m.db.mockResolvedValue([]);
});

describe("player_days timing", () => {
  it("starts a day with first_at = last_at = now() and one session", () => {
    const sql = activitySql("loads", true);
    expect(sql).toMatch(/\(player_id, day, loads, first_at, last_at, sessions, entry\)\s+VALUES \(\$1, \$2::DATE, 1, now\(\), now\(\), 1, \$3::STRING\)/);
  });

  it("counts sessions, active time and the first entry on later events, in the same statement", () => {
    const sql = activitySql("combines", true);
    expect(sql).toContain("combines = pd.combines + 1");
    expect(sql).toContain("sessions = pd.sessions + CASE WHEN now() - pd.last_at > INTERVAL '30 minutes' THEN 1 ELSE 0 END");
    expect(sql).toMatch(/active_secs = pd\.active_secs \+ CASE\s+WHEN now\(\) - pd\.last_at BETWEEN INTERVAL '0 seconds' AND INTERVAL '5 minutes'/);
    expect(sql).toContain("last_at = greatest(pd.last_at, now())");
    expect(sql).toContain("entry = COALESCE(pd.entry, excluded.entry)");
    // first_at is only ever set on insert: a row begun before 0009 stays untimed.
    expect(sql.split("ON CONFLICT")[1]).not.toContain("first_at");
  });

  it("passes the entry (bootstrap) or null (combine)", async () => {
    await countActivity("7", "loads", "2026-11-30", "search");
    await countActivity("7", "combines", "2026-11-30");
    expect(m.db.mock.calls.map((c) => c[1])).toEqual([
      ["7", "2026-11-30", "search"],
      ["7", "2026-11-30", null],
    ]);
  });

  it("still counts the event, untimed, before migration 0009", async () => {
    m.db.mockRejectedValueOnce(undefinedColumn());
    await countActivity("7", "loads", "2026-11-30", "direct");
    expect(sqls()).toHaveLength(2);
    expect(sqls()[1]).not.toContain("first_at");
    expect(m.db.mock.calls[1]![1]).toEqual(["7", "2026-11-30"]);
  });

  it("never throws", async () => {
    m.db.mockRejectedValue(new Error("connection reset"));
    await expect(countActivity("7", "combines", "2026-11-30")).resolves.toBeUndefined();
  });
});

describe("touchPlayer", () => {
  it("stamps standalone_at only for installed-app loads, in the last_seen_at update", async () => {
    await touchPlayer("7", "2026-11-30");
    expect(sqls().find((s) => s.includes("last_seen_at"))).not.toContain("standalone_at");
    m.db.mockClear();
    await touchPlayer("7", "2026-11-30", { standalone: true, entry: "standalone" });
    const seen = sqls().find((s) => s.includes("last_seen_at"))!;
    expect(seen).toContain("standalone_at = COALESCE(standalone_at, now())");
    expect(m.db.mock.calls.find((c) => String(c[0]).includes("player_days"))![1]).toEqual(["7", "2026-11-30", "standalone"]);
  });

  it("keeps the load when standalone_at is missing", async () => {
    m.db.mockImplementation(async (sql: string) => {
      if (sql.includes("standalone_at")) throw Object.assign(new Error('column "standalone_at" does not exist'), { code: "42703" });
      return [];
    });
    await touchPlayer("7", "2026-11-30", { standalone: true });
    expect(sqls().filter((s) => s.includes("last_seen_at"))).toHaveLength(2);
  });

  it("a resumed-tab refresh moves last_seen_at but writes no player_days row", async () => {
    await touchPlayer("7", "2026-11-30", { refresh: true });
    expect(sqls().some((s) => s.includes("last_seen_at"))).toBe(true);
    expect(sqls().some((s) => s.includes("player_days"))).toBe(false);
  });
});

describe("createPlayer", () => {
  const row = { id: "9", public_id: "p", legacy_user_id: null, created_at: new Date(), session_version: 1, legacy_import_count: 0 };

  it("stores the touch hint, and no other hint column", async () => {
    m.db.mockResolvedValue([row]);
    await createPlayer("ip", { uaClass: "mac", touch: true });
    const [sql, params] = m.db.mock.calls[0]!;
    expect(String(sql)).toContain("acq_ua_class, acq_touch, pow_bits)");
    expect(String(sql)).not.toMatch(/acq_wide|acq_prior_local/);
    expect((params as unknown[]).slice(6)).toEqual(["mac", true, null]);
    await createPlayer("ip", { uaClass: "mac" });
    expect((m.db.mock.calls[1]![1] as unknown[]).slice(6)).toEqual(["mac", null, null]); // unknown = NULL
  });

  it("stores the bits of the proof-of-work challenge that created the player", async () => {
    m.db.mockResolvedValue([row]);
    await createPlayer("ip", { uaClass: "chromeos", powBits: 12 });
    const [sql, params] = m.db.mock.calls[0]!;
    expect(String(sql)).toContain("$9::INT2");
    expect((params as unknown[]).slice(6)).toEqual(["chromeos", null, 12]);
  });

  it("creates the player without its bits before migration 0017", async () => {
    m.db.mockRejectedValueOnce(Object.assign(new Error('column "pow_bits" does not exist'), { code: "42703" })).mockResolvedValueOnce([row]);
    expect(await createPlayer("ip", { touch: true, powBits: 16 })).toBe(row);
    expect(sqls()[1]).not.toContain("pow_bits");
    expect(sqls()[1]).toContain("acq_touch");
    expect((m.db.mock.calls[1]![1] as unknown[]).length).toBe(8);
  });

  it("does not hide other failures", async () => {
    m.db.mockRejectedValueOnce(new Error("boom"));
    await expect(createPlayer("ip")).rejects.toThrow("boom");
  });
});

describe("fresh feed", () => {
  const el = (id: number, name: string, emoji = "✨") => ({
    id: String(id),
    name,
    emoji,
    description: null,
    notable: false,
    depth: 3,
    steps: 3,
    is_starter: false,
    status: "active",
    image_status: "ready",
    image_key: `art/${id}`,
  });
  /** The newest painted elements the database returns (newest first); every other statement returns nothing. */
  const newest = (rows: ReturnType<typeof el>[]) => m.db.mockImplementation(async (sql: string) => (sql.includes("FROM test.elements") ? rows : []));
  const names = async () => (await recentElements()).map((r) => r.name);
  /** What was added to the daily stat "feed:hidden". */
  const hidden = () => m.db.mock.calls.map((c) => c[1] as unknown[]).filter((p) => /^stat:feed:hidden:\d+$/.test(String(p[0]))).map((p) => p[1]);

  // The feed is cached in the module for a minute, so every test starts five minutes later.
  let clock = Date.now();
  beforeEach(() => {
    clock += 5 * 60_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
  });
  afterEach(() => {
    vi.mocked(Date.now).mockRestore();
  });

  it("lists only elements whose art is ready, newest first, reading three times the limit", async () => {
    await recentElements();
    expect(sqls()[0]).toContain("e.image_status = 'ready'");
    expect(sqls()[0]).toContain("ORDER BY e.created_at DESC LIMIT $1");
    expect(m.db.mock.calls[0]![1]).toEqual([60]);
  });

  it("never shows a name that fails the school-safety check", async () => {
    newest([el(1, "Volcano"), el(2, "Machine Gun"), el(3, "Killer Whale"), el(4, "Cinnamon Whisky"), el(5, "zombies"), el(6, "Seaweed"), el(7, "Self-Harm")]);
    expect(await names()).toEqual(["Volcano", "Killer Whale", "Seaweed"]);
    expect(hidden()).toEqual([4]);
  });

  it("never shows a name on NAME_DENY, also one the word lists let through", async () => {
    newest([el(1, "Volcano"), el(2, "Concentration Camp"), el(3, "auschwitz"), el(4, "Geyser")]);
    expect(await names()).toEqual(["Volcano", "Geyser"]);
    expect(hidden()).toEqual([2]);
  });

  it("never shows an alcohol, tobacco, coffin or headstone emoji, whatever the name", async () => {
    newest([
      el(1, "Volcano", "🌋"),
      el(2, "Hard Cider", "🍺"),
      el(3, "Smoker", "🚬"),
      el(4, "Lemonade", "🍋"),
      el(5, "Crypt", "⚰️"),
      el(6, "Speakeasy", "🍸"),
      el(7, "Machine Gun", "🔫"),
    ]);
    expect(await names()).toEqual(["Volcano", "Lemonade"]);
    expect(hidden()).toEqual([5]); // four by emoji and one by name, in the one counter
  });

  it("still returns the limit, in order, when some of the newest rows are filtered", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => el(i, i % 5 === 0 ? `War ${i}` : `Cloud ${i}`));
    newest(rows);
    const feed = await recentElements();
    expect(feed).toHaveLength(20);
    expect(feed).toEqual(rows.filter((r) => r.name.startsWith("Cloud")).slice(0, 20));
    // Rows 0, 5, 10, 15 and 20 were skipped; row 25 is past the last one shown.
    expect(hidden()).toEqual([5]);
  });

  it("returns fewer than the limit rather than a denied name", async () => {
    newest(Array.from({ length: 60 }, (_, i) => el(i, i < 3 ? `Cloud ${i}` : `Bomb ${i}`)));
    expect(await names()).toEqual(["Cloud 0", "Cloud 1", "Cloud 2"]);
  });

  it("counts nothing when no name is skipped", async () => {
    newest(Array.from({ length: 60 }, (_, i) => el(i, `Cloud ${i}`)));
    expect(await names()).toHaveLength(20);
    expect(hidden()).toEqual([]);
    expect(sqls()).toHaveLength(1);
  });

  it("answers from its cache for a minute", async () => {
    newest([el(1, "Volcano"), el(2, "Gun")]);
    expect(await names()).toEqual(["Volcano"]);
    newest([el(3, "Geyser")]);
    clock += 59_000;
    m.db.mockClear();
    expect(await names()).toEqual(["Volcano"]);
    expect(sqls()).toHaveLength(0);
    clock += 2_000;
    expect(await names()).toEqual(["Geyser"]);
  });
});

describe("player_days.net (the day's network, for \"Your school today\")", () => {
  const NET = "net-hash-A";
  // 2026-11-30 is a Monday; 2026-11-29 a Sunday.

  it("is set to the request's network in the same upsert, on every load and combine", async () => {
    await countActivity("7", "combines", "2026-11-30", undefined, NET);
    await touchPlayer("7", "2026-11-30", { entry: "direct", net: NET });
    const days = m.db.mock.calls.filter((c) => String(c[0]).includes("player_days"));
    expect(days).toHaveLength(2); // one statement each: no extra round trip
    for (const [sql] of days) {
      expect(String(sql)).toContain("sessions, entry, net)");
      expect(String(sql)).toContain("$3::STRING, $4::STRING)");
      expect(String(sql)).toContain("net = excluded.net");
    }
    expect(days.map((c) => c[1])).toEqual([
      ["7", "2026-11-30", null, NET],
      ["7", "2026-11-30", "direct", NET],
    ]);
  });

  it("is not written on a weekend, or without a network", async () => {
    await countActivity("7", "combines", "2026-11-29", undefined, NET);
    await countActivity("7", "loads", "2026-11-30", "search");
    expect(sqls().some((s) => /\bnet\b/.test(s))).toBe(false);
    expect(m.db.mock.calls.map((c) => c[1])).toEqual([
      ["7", "2026-11-29", null],
      ["7", "2026-11-30", "search"],
    ]);
  });

  it("still counts the event before migration 0012 (and before 0009 too), then leaves the column out for a minute", async () => {
    // A clock in the past, so the minute this test starts never reaches the other tests.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2020-01-01T00:00:00Z"));
    try {
      m.db.mockRejectedValueOnce(undefinedColumn());
      await countActivity("7", "combines", "2026-11-30", undefined, NET);
      expect(sqls()).toHaveLength(2);
      expect(sqls()[1]).toContain("first_at");
      expect(sqls()[1]).not.toMatch(/\bnet\b/);
      expect(m.db.mock.calls[1]![1]).toEqual(["7", "2026-11-30", null]);

      // The next events on this instance do not pay for the failing statement again...
      m.db.mockClear();
      vi.setSystemTime(new Date("2020-01-01T00:00:59Z"));
      await countActivity("7", "combines", "2026-11-30", undefined, NET);
      expect(sqls()).toHaveLength(1);
      expect(sqls()[0]).not.toMatch(/\bnet\b/);

      // ...until a minute later, when it is tried again (here with 0009 missing as well).
      m.db.mockClear();
      vi.setSystemTime(new Date("2020-01-01T00:01:01Z"));
      m.db.mockRejectedValueOnce(undefinedColumn()).mockRejectedValueOnce(undefinedColumn());
      await countActivity("7", "combines", "2026-11-30", undefined, NET);
      expect(sqls()).toHaveLength(3);
      expect(sqls()[0]).toContain("net = excluded.net");
      expect(sqls()[2]).not.toContain("first_at");
      expect(m.db.mock.calls[2]![1]).toEqual(["7", "2026-11-30"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a resumed-tab refresh writes no network (it writes no row)", async () => {
    await touchPlayer("7", "2026-11-30", { refresh: true, net: NET });
    expect(sqls().some((s) => s.includes("player_days"))).toBe(false);
  });
});

describe("library", () => {
  const entry = (id: number, name: string) => ({ id: String(id), name, emoji: "✨", status: "active", discovered_at: new Date(1_700_000_000_000 + id) });

  it("leaves out an element whose name is on NAME_DENY, in any case, and keeps everything else in order", async () => {
    m.db.mockResolvedValue([entry(1, "Water"), entry(2, "Murder"), entry(3, "Murder Mystery"), entry(4, "GAS CHAMBER"), entry(5, "Zombie"), entry(6, "War")]);
    expect((await library("77")).map((r) => r.name)).toEqual(["Water", "Murder Mystery", "Zombie", "War"]);
    // Read-only: the discovery rows stay, so the tiles come back if a name leaves the list.
    expect(sqls()).toHaveLength(1);
    expect(sqls()[0]).toMatch(/^\s*SELECT/);
    expect(sqls()[0]).toContain("e.status = 'active'");
  });
});
