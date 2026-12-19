import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ db: vi.fn(), capturePlaces: vi.fn() }));
vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = []) => m.db(text, params),
  q1: async (text: string, params: unknown[] = []) => ((await m.db(text, params)) as unknown[])[0],
}));
// The place ledger has tests of its own (places.test.ts); here only when the sweep calls it.
vi.mock("./places.ts", () => ({ capturePlaces: m.capturePlaces }));

const { SCHOOL_TODAY, WALL_TILES, clearSchoolCache, isSchool, isSchoolDay, netForDay, ownedAmong, schoolFor, schoolWall, sweepOldNets } =
  await import("./school.ts");

// 2026-11-30 is a Monday, 2026-12-04 a Friday, 2026-12-05 a Saturday, 2026-12-06 a Sunday.
const MONDAY = "2026-11-30";
const FRIDAY = "2026-12-04";
const SATURDAY = "2026-12-05";
const SUNDAY = "2026-12-06";
const NET = "net-hash-A";
const T0 = Date.parse("2026-11-30T15:00:00Z");

const sqls = () => m.db.mock.calls.map((c) => String(c[0]));
const isCount = (sql: string) => sql.includes("acq_ua_class");
const isWall = (sql: string) => sql.includes("row_number()");
const isFirsts = (sql: string) => sql.includes("e.discovered_by = d.player_id");
const undefinedColumn = () => Object.assign(new Error('column "net" does not exist'), { code: "42703" });

interface World {
  fleet?: { players: number; chromeos: number; mac: number };
  /** Wall rows, newest first, as the statement returns them. */
  wall?: { id: string | null; name: string; emoji?: string }[];
  discoveries?: number;
  firsts?: number;
}

const element = (id: string | null, name: string, discoveries: number, emoji = "✨") => ({
  discoveries: String(discoveries),
  id,
  name,
  emoji,
  description: `About ${name}.`,
  notable: false,
  depth: 3,
  steps: 4,
  is_starter: false,
  status: "active",
  image_status: "none",
  image_key: null,
});

/** Answer the three school statements from `world`. */
function serve(world: World): void {
  const fleet = world.fleet ?? { players: 0, chromeos: 0, mac: 0 };
  m.db.mockImplementation(async (sql: string) => {
    if (isCount(sql)) return [{ players: String(fleet.players), chromeos: String(fleet.chromeos), mac: String(fleet.mac) }];
    if (isWall(sql)) return (world.wall ?? []).map((w) => element(w.id, w.name, world.discoveries ?? world.wall!.length, w.emoji));
    if (isFirsts(sql)) return [{ n: String(world.firsts ?? 0) }];
    return [];
  });
}

beforeEach(() => {
  m.db.mockReset();
  m.db.mockResolvedValue([]);
  m.capturePlaces.mockReset();
  m.capturePlaces.mockResolvedValue(undefined);
  clearSchoolCache();
  SCHOOL_TODAY.enabled = true;
  SCHOOL_TODAY.minFleet = 5;
  delete process.env.SCHOOL_MIN_FLEET;
  delete process.env.CONTEXT;
  delete process.env.DB_SCHEMA;
});

afterEach(() => {
  delete process.env.SCHOOL_MIN_FLEET;
  delete process.env.CONTEXT;
  delete process.env.DB_SCHEMA;
});

describe("the school rule", () => {
  const chromebooks = (n: number) => ({ players: n, chromeos: n, mac: 0 });
  const apple = (n: number) => ({ players: n, chromeos: 0, mac: n });

  it("holds on a weekday with five Chromebooks, or five Apple devices", () => {
    expect(isSchool(MONDAY, chromebooks(5))).toBe(true);
    expect(isSchool(FRIDAY, apple(5))).toBe(true);
    expect(isSchool(MONDAY, { players: 30, chromeos: 26, mac: 1 })).toBe(true);
  });

  it("needs five on ONE device type: four, or a mixed 3 + 3, is not a school", () => {
    expect(isSchool(MONDAY, chromebooks(4))).toBe(false);
    expect(isSchool(MONDAY, apple(4))).toBe(false);
    expect(isSchool(MONDAY, { players: 6, chromeos: 3, mac: 3 })).toBe(false);
    expect(isSchool(MONDAY, { players: 9, chromeos: 4, mac: 4 })).toBe(false);
    // Windows laptops and phones never count, however many.
    expect(isSchool(MONDAY, { players: 40, chromeos: 0, mac: 0 })).toBe(false);
  });

  it("never holds on a weekend", () => {
    expect(isSchoolDay(MONDAY)).toBe(true);
    expect(isSchoolDay(FRIDAY)).toBe(true);
    expect(isSchoolDay(SATURDAY)).toBe(false);
    expect(isSchoolDay(SUNDAY)).toBe(false);
    expect(isSchool(SATURDAY, chromebooks(25))).toBe(false);
    expect(isSchool(SUNDAY, apple(25))).toBe(false);
    expect(isSchoolDay("not-a-day")).toBe(false);
  });

  it("never holds while the feature is off", () => {
    SCHOOL_TODAY.enabled = false;
    expect(isSchool(MONDAY, chromebooks(25))).toBe(false);
  });

  it("follows the configured fleet size", () => {
    SCHOOL_TODAY.minFleet = 8;
    expect(isSchool(MONDAY, chromebooks(7))).toBe(false);
    expect(isSchool(MONDAY, chromebooks(8))).toBe(true);
  });
});

describe("the e2e knob (SCHOOL_MIN_FLEET)", () => {
  const one = { players: 1, chromeos: 0, mac: 0 };

  it("lets one player on any device and any day qualify, on the e2e schema only", () => {
    expect(isSchool(SATURDAY, one)).toBe(false);
    process.env.DB_SCHEMA = "alchemy_e2e";
    process.env.SCHOOL_MIN_FLEET = "1";
    expect(isSchoolDay(SATURDAY)).toBe(true);
    expect(isSchool(SATURDAY, one)).toBe(true);
    expect(isSchool(MONDAY, { players: 0, chromeos: 0, mac: 0 })).toBe(false);
    process.env.CONTEXT = "production"; // the second line: never in a production context either
    expect(isSchoolDay(SATURDAY)).toBe(false);
    expect(isSchool(MONDAY, one)).toBe(false);
    expect(isSchool(MONDAY, { players: 5, chromeos: 5, mac: 0 })).toBe(true); // the real rule still applies
  });

  // Netlify gives functions no CONTEXT at runtime, so the deployed site looks like this: the
  // variable set, CONTEXT unset, and the production schema (the default, or named).
  it("is ignored on any other schema, so it cannot switch the real rule off in production", async () => {
    process.env.SCHOOL_MIN_FLEET = "1";
    for (const schema of [undefined, "alchemy", "alchemy_e2e_copy", ""]) {
      if (schema === undefined) delete process.env.DB_SCHEMA;
      else process.env.DB_SCHEMA = schema;
      expect(isSchoolDay(SATURDAY), String(schema)).toBe(false);
      expect(netForDay(SATURDAY, NET), String(schema)).toBeNull();
      expect(isSchool(MONDAY, one), String(schema)).toBe(false);
      expect(isSchool(MONDAY, { players: 5, chromeos: 5, mac: 0 }), String(schema)).toBe(true);
    }
    // One player is not a school, and the count stays cached.
    delete process.env.DB_SCHEMA;
    serve({ fleet: one });
    expect(await schoolFor(MONDAY, NET, T0)).toBeNull();
    expect(await schoolFor(MONDAY, NET, T0 + 1)).toBeNull();
    expect(sqls().filter(isCount)).toHaveLength(1);
  });

  it("does not cache, so a test's own combine shows at once", async () => {
    process.env.DB_SCHEMA = "alchemy_e2e";
    process.env.SCHOOL_MIN_FLEET = "1";
    serve({ fleet: one });
    expect(await schoolFor(MONDAY, NET, T0)).toEqual({ players: 1 });
    expect(await schoolFor(MONDAY, NET, T0 + 1)).toEqual({ players: 1 });
    expect(sqls().filter(isCount)).toHaveLength(2);
  });

  it("is off for garbage values", () => {
    process.env.DB_SCHEMA = "alchemy_e2e";
    for (const v of ["0", "-3", "abc", ""]) {
      process.env.SCHOOL_MIN_FLEET = v;
      expect(isSchoolDay(SATURDAY), v).toBe(false);
    }
  });
});

describe("schoolFor (the bootstrap field)", () => {
  it("answers the count when the rule holds, and null otherwise", async () => {
    serve({ fleet: { players: 14, chromeos: 12, mac: 2 } });
    expect(await schoolFor(MONDAY, NET, T0)).toEqual({ players: 14 });
    serve({ fleet: { players: 6, chromeos: 3, mac: 3 } });
    expect(await schoolFor(MONDAY, "net-hash-B", T0)).toBeNull();
  });

  it("counts players who combined today on that network, by the (day, net) index", async () => {
    serve({ fleet: { players: 5, chromeos: 5, mac: 0 } });
    await schoolFor(MONDAY, NET, T0);
    const [sql, params] = m.db.mock.calls[0]!;
    expect(params).toEqual([MONDAY, NET]);
    expect(String(sql)).toMatch(/FROM test\.player_days\s+WHERE day = \$1::DATE AND net = \$2 AND net IS NOT NULL AND combines > 0/);
    expect(String(sql)).toContain("INNER LOOKUP JOIN test.players p ON p.id = pd.player_id");
    expect(String(sql)).toContain("p.acq_ua_class IS DISTINCT FROM 'bot' AND p.switched_away_at IS NULL");
    expect(String(sql)).toMatch(/LIMIT \d+/);
  });

  it("asks the database once a minute per (day, network), however many players load", async () => {
    serve({ fleet: { players: 14, chromeos: 14, mac: 0 } });
    const answers = await Promise.all(Array.from({ length: 30 }, () => schoolFor(MONDAY, NET, T0)));
    expect(answers.every((a) => a?.players === 14)).toBe(true);
    await schoolFor(MONDAY, NET, T0 + 59_000);
    expect(sqls().filter(isCount)).toHaveLength(1);
    await schoolFor(MONDAY, NET, T0 + 60_000);
    expect(sqls().filter(isCount)).toHaveLength(2);
    await schoolFor(MONDAY, "net-hash-B", T0 + 60_000); // another network has its own entry
    await schoolFor(FRIDAY, NET, T0 + 60_000); // and so does another day
    expect(sqls().filter(isCount)).toHaveLength(4);
  });

  it("asks nothing on a weekend or while the feature is off", async () => {
    serve({ fleet: { players: 14, chromeos: 14, mac: 0 } });
    expect(await schoolFor(SATURDAY, NET, T0)).toBeNull();
    SCHOOL_TODAY.enabled = false;
    expect(await schoolFor(MONDAY, NET, T0)).toBeNull();
    expect(m.db).not.toHaveBeenCalled();
  });

  it("is null, quietly, before migration 0012", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    m.db.mockRejectedValue(undefinedColumn());
    expect(await schoolFor(MONDAY, NET, T0)).toBeNull();
    expect(await schoolFor(MONDAY, NET, T0 + 1_000)).toBeNull();
    expect(m.db).toHaveBeenCalledTimes(1); // "no column" is cached like any other answer
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("never throws, and does not cache a failure", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    m.db.mockRejectedValueOnce(new Error("connection reset"));
    expect(await schoolFor(MONDAY, NET, T0)).toBeNull();
    expect(JSON.stringify(log.mock.calls)).not.toContain(NET); // the hash is never logged
    serve({ fleet: { players: 5, chromeos: 0, mac: 5 } });
    expect(await schoolFor(MONDAY, NET, T0 + 1_000)).toEqual({ players: 5 });
    log.mockRestore();
  });
});

describe("netForDay (what the day's row keeps)", () => {
  it("keeps the network only on a day that can be a school day, while the feature is on", () => {
    expect(netForDay(MONDAY, NET)).toBe(NET);
    expect(netForDay(SATURDAY, NET)).toBeNull();
    expect(netForDay(MONDAY, undefined)).toBeNull();
    SCHOOL_TODAY.enabled = false;
    expect(netForDay(MONDAY, NET)).toBeNull();
  });
});

describe("schoolWall", () => {
  const school = { players: 14, chromeos: 12, mac: 2 };

  it("is null when the rule fails, without reading any discovery", async () => {
    serve({ fleet: { players: 4, chromeos: 4, mac: 0 }, wall: [{ id: "1", name: "Steam" }] });
    expect(await schoolWall(MONDAY, NET, T0)).toBeNull();
    expect(await schoolWall(SATURDAY, NET, T0)).toBeNull();
    expect(sqls().some(isWall)).toBe(false);
    expect(sqls().some(isFirsts)).toBe(false);
  });

  it("answers the count, the day's totals and the elements, newest first", async () => {
    serve({ fleet: school, wall: [{ id: "30", name: "Geyser" }, { id: "20", name: "Cloud" }, { id: "10", name: "Steam" }], discoveries: 212, firsts: 9 });
    const wall = await schoolWall(MONDAY, NET, T0);
    expect(wall).toMatchObject({ players: 14, discoveries: 212, firsts: 9 });
    expect(wall!.elements.map((e) => e.name)).toEqual(["Geyser", "Cloud", "Steam"]);
    expect(wall!.elements[0]).toMatchObject({ id: "30", emoji: "✨", art: "missing", img: null, starter: false });
  });

  it("shows only names that pass the school-safety filter", async () => {
    serve({
      fleet: school,
      wall: [
        { id: "1", name: "Machine Gun" },
        { id: "2", name: "Rainbow" },
        { id: "3", name: "Beer" },
        { id: "4", name: "Root Beer" },
        { id: "5", name: "Zombie" },
        // NAME_DENY names, two of which the word lists let through.
        { id: "6", name: "Third Reich" },
        { id: "7", name: "Gas Chamber" },
        { id: "8", name: "Overdose" },
      ],
      discoveries: 8,
    });
    const wall = await schoolWall(MONDAY, NET, T0);
    expect(wall!.elements.map((e) => e.name)).toEqual(["Rainbow", "Root Beer"]);
    expect(wall!.discoveries).toBe(8); // the totals count every discovery
  });

  it("hides tiles whose emoji is alcohol, tobacco, a coffin or a headstone, whatever the name", async () => {
    serve({
      fleet: school,
      wall: [
        { id: "1", name: "Hard Cider", emoji: "🍺" },
        { id: "2", name: "Rainbow", emoji: "🌈" },
        { id: "3", name: "Smoker", emoji: "🚬" },
        { id: "4", name: "Jack Daniel's", emoji: "🥃" },
        { id: "5", name: "Crypt", emoji: "⚰️" },
        { id: "6", name: "Liqueur", emoji: "🍸" },
        { id: "7", name: "Cenotaph", emoji: "🪦" },
        { id: "8", name: "Happy Hour", emoji: "🍻" },
        { id: "9", name: "Vineyard", emoji: "🍷" },
      ],
      discoveries: 9,
    });
    const wall = await schoolWall(MONDAY, NET, T0);
    expect(wall!.elements.map((e) => e.name)).toEqual(["Rainbow"]);
    expect(wall!.discoveries).toBe(9); // the totals count every discovery
  });

  it("shows at most 36 tiles, reading extra candidates so filtered names do not leave gaps", async () => {
    const names = Array.from({ length: 72 }, (_, i) => (i % 9 === 0 ? `Sword ${i}` : `Lantern ${i}`));
    serve({ fleet: school, wall: names.map((name, i) => ({ id: String(1000 - i), name })), discoveries: 400 });
    const wall = await schoolWall(MONDAY, NET, T0);
    expect(wall!.elements).toHaveLength(WALL_TILES);
    expect(wall!.elements.every((e) => e.name.startsWith("Lantern"))).toBe(true);
    const [, params] = m.db.mock.calls.find((c) => isWall(String(c[0])))!;
    expect(params).toEqual([MONDAY, NET, 72]);
  });

  it("drops elements that are no longer active, and is empty before anything is found", async () => {
    serve({ fleet: school, wall: [{ id: null, name: "" }, { id: "2", name: "Mist" }], discoveries: 2 });
    expect((await schoolWall(MONDAY, NET, T0))!.elements.map((e) => e.name)).toEqual(["Mist"]);
    clearSchoolCache();
    serve({ fleet: school });
    expect(await schoolWall(MONDAY, NET, T0)).toEqual({ players: 14, discoveries: 0, firsts: 0, elements: [] });
  });

  it("reads each player's library by the discoveries primary key, bounded, today's combines only", async () => {
    serve({ fleet: school, wall: [{ id: "1", name: "Steam" }] });
    await schoolWall(MONDAY, NET, T0);
    const wallSql = sqls().find(isWall)!;
    const firstsSql = sqls().find(isFirsts)!;
    for (const sql of [wallSql, firstsSql]) {
      expect(sql).toMatch(/FROM test\.player_days\s+WHERE day = \$1::DATE AND net = \$2 AND net IS NOT NULL AND combines > 0\s+ORDER BY player_id LIMIT 200/);
      expect(sql).toContain("INNER LOOKUP JOIN test.discoveries d ON d.player_id = pd.player_id");
      expect(sql).toContain("d.source = 'combine' AND d.discovered_at >= pd.first_at - INTERVAL '1 minute'");
    }
    // Only the newest candidates are looked up in elements for the wall...
    expect(wallSql).toMatch(/WHERE r\.rn <= \$3\s+ORDER BY r\.rn/);
    expect(wallSql).toContain("e.status = 'active' AND NOT e.is_starter");
    // ...and only elements made since the day could have begun, for world firsts.
    expect(firstsSql).toContain("x.created_at >= $3::TIMESTAMPTZ ORDER BY x.created_at LIMIT 1");
    const [, params] = m.db.mock.calls.find((c) => isFirsts(String(c[0])))!;
    expect(params).toEqual([MONDAY, NET, "2026-11-29T09:59:00.000Z"]); // Monday 00:00 at UTC+14, less a minute
  });

  it("is shared by the network for a minute: one count and one wall however many players open it", async () => {
    serve({ fleet: school, wall: [{ id: "1", name: "Steam" }], discoveries: 3, firsts: 1 });
    const walls = await Promise.all(Array.from({ length: 20 }, () => schoolWall(MONDAY, NET, T0)));
    expect(walls.every((w) => w?.discoveries === 3)).toBe(true);
    await schoolWall(MONDAY, NET, T0 + 59_000);
    expect(sqls().filter(isCount)).toHaveLength(1);
    expect(sqls().filter(isWall)).toHaveLength(1);
    expect(sqls().filter(isFirsts)).toHaveLength(1);
    await schoolWall(MONDAY, NET, T0 + 61_000);
    expect(sqls().filter(isWall)).toHaveLength(2);
  });

  it("shares the count with bootstrap's lookup", async () => {
    serve({ fleet: school, wall: [] });
    await schoolFor(MONDAY, NET, T0);
    await schoolWall(MONDAY, NET, T0 + 5_000);
    expect(sqls().filter(isCount)).toHaveLength(1);
  });

  // Another instance has shown the chip; this one still holds the count from before the fifth player.
  it("counts once more before answering no from a cached count, so a class that has just reached five keeps its chip", async () => {
    serve({ fleet: { players: 4, chromeos: 4, mac: 0 } });
    expect(await schoolFor(MONDAY, NET, T0)).toBeNull();
    serve({ fleet: { players: 5, chromeos: 5, mac: 0 }, wall: [{ id: "1", name: "Steam" }] });
    const wall = await schoolWall(MONDAY, NET, T0 + 15_000);
    expect(wall).toMatchObject({ players: 5, discoveries: 1 });
    expect(sqls().filter(isCount)).toHaveLength(2);
    // The new count is the cached one now, for bootstrap too.
    expect(await schoolFor(MONDAY, NET, T0 + 16_000)).toEqual({ players: 5 });
    expect(sqls().filter(isCount)).toHaveLength(2);
  });

  it("answers no after that one new count, shared by players asking together, and reads no discovery", async () => {
    serve({ fleet: { players: 4, chromeos: 4, mac: 0 }, wall: [{ id: "1", name: "Steam" }] });
    expect(await schoolFor(MONDAY, NET, T0)).toBeNull();
    const answers = await Promise.all(Array.from({ length: 20 }, () => schoolWall(MONDAY, NET, T0 + 15_000)));
    expect(answers.every((w) => w === null)).toBe(true);
    expect(sqls().filter(isCount)).toHaveLength(2);
    expect(sqls().some(isWall)).toBe(false);
  });

  it("does not count again when its own count is new", async () => {
    serve({ fleet: { players: 4, chromeos: 4, mac: 0 } });
    expect(await schoolWall(MONDAY, NET, T0)).toBeNull(); // nothing cached: this count is current
    expect(sqls().filter(isCount)).toHaveLength(1);
    expect(await schoolWall(MONDAY, NET, T0 + 61_000)).toBeNull(); // expired: counted again, once
    expect(sqls().filter(isCount)).toHaveLength(2);
  });

  it("throws on a database failure (the sheet says so) and tries again next time", async () => {
    serve({ fleet: school });
    m.db.mockImplementation(async (sql: string) => {
      if (isCount(sql)) return [{ players: "14", chromeos: "14", mac: "0" }];
      throw new Error("statement timeout");
    });
    await expect(schoolWall(MONDAY, NET, T0)).rejects.toThrow("statement timeout");
    serve({ fleet: school, wall: [{ id: "1", name: "Steam" }] });
    expect((await schoolWall(MONDAY, NET, T0 + 1_000))!.elements).toHaveLength(1);
  });
});

describe("ownedAmong (the requester's marks)", () => {
  it("looks the wall's ids up in the player's own library", async () => {
    m.db.mockResolvedValue([{ element_id: "20" }]);
    const owned = await ownedAmong("77", ["30", "20", "10"]);
    expect([...owned]).toEqual(["20"]);
    const [sql, params] = m.db.mock.calls[0]!;
    expect(String(sql)).toContain("FROM test.discoveries WHERE player_id = $1 AND element_id = ANY($2::INT8[])");
    expect(params).toEqual(["77", ["30", "20", "10"]]);
  });

  it("asks nothing for an empty wall", async () => {
    expect((await ownedAmong("77", [])).size).toBe(0);
    expect(m.db).not.toHaveBeenCalled();
  });
});

describe("sweepOldNets (forgetting old networks)", () => {
  const NOW = new Date("2026-12-03T18:30:00Z");

  it("runs about one call in 50", async () => {
    await sweepOldNets(0.02, NOW);
    await sweepOldNets(0.5, NOW);
    await sweepOldNets(0.999, NOW);
    expect(m.db).not.toHaveBeenCalled();
    await sweepOldNets(0.0199, NOW);
    await sweepOldNets(0, NOW);
    expect(m.db).toHaveBeenCalledTimes(2);
  });

  it("clears the network from rows more than two days old, in one bounded statement", async () => {
    await sweepOldNets(0, NOW);
    const [sql, params] = m.db.mock.calls[0]!;
    expect(String(sql)).toBe("UPDATE test.player_days SET net = NULL WHERE day < $1::DATE AND net IS NOT NULL LIMIT 500");
    // 12-03 UTC: 12-01, 12-02 and 12-03 are kept (a day is "today" at most one day behind UTC).
    expect(params).toEqual(["2026-12-01"]);
  });

  it("clears first, then writes the place ledger at the same odds, whatever the clearing did", async () => {
    await sweepOldNets(0.5, NOW);
    expect(m.capturePlaces).not.toHaveBeenCalled();
    const order: string[] = [];
    m.capturePlaces.mockImplementation(async () => void order.push("ledger"));
    m.db.mockImplementation(async () => (order.push("clear"), []));
    await sweepOldNets(0, NOW);
    expect(order).toEqual(["clear", "ledger"]);
    expect(m.capturePlaces).toHaveBeenCalledWith(NOW);
    m.db.mockRejectedValueOnce(new Error("connection reset"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await sweepOldNets(0, NOW);
    expect(m.capturePlaces).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it("still runs while the feature is off, so the column empties", async () => {
    SCHOOL_TODAY.enabled = false;
    await sweepOldNets(0, NOW);
    expect(m.db).toHaveBeenCalledTimes(1);
  });

  it("never throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    m.db.mockRejectedValueOnce(new Error("connection reset"));
    await expect(sweepOldNets(0, NOW)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    m.db.mockRejectedValueOnce(undefinedColumn()); // before migration 0012: nothing to clear, nothing to report
    await expect(sweepOldNets(0, NOW)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});
