import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ db: vi.fn(), getChallenge: vi.fn() }));
vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = []) => m.db(text, params),
  q1: async (text: string, params: unknown[] = []) => ((await m.db(text, params)) as unknown[])[0],
}));
// The challenge rows behind todayTargets. The real getChallenge keeps its rows in a cache that
// would outlive a test, so each test says what a day's row is (none, unless it says so).
vi.mock("./challenges.ts", async (orig) => ({ ...(await orig<typeof import("./challenges.ts")>()), getChallenge: m.getChallenge }));

const { NIGHT_JAR } = await import("./arm.ts");
const { emojiSafety } = await import("../../src/shared/schoolSafety.ts");
const { toElementDTO } = await import("./dto.ts");
const {
  JAR_OFF_KEY,
  NEWEST,
  PARTNERS,
  choose,
  giveable,
  grantSql,
  jarFor,
  jarOffered,
  jarSql,
  newestSql,
  openSql,
  pairedSql,
  pickFor,
  plantSql,
  plantedDTO,
  plantingSql,
  ranked,
  tieBreak,
  todayTargets,
} = await import("./jar.ts");
type JarCandidate = import("./jar.ts").JarCandidate;

// The fake answers statements with rows: it does not run SQL. The statements' text is pinned
// below so that a change to one is deliberate. Their logic was run on CockroachDB when they were
// written (2026-12-15): every statement against the e2e schema inside a transaction that was
// rolled back (what each returns, a second planting and a second opening writing nothing), and
// the two pick statements read-only on production, where EXPLAIN ANALYZE showed lookup joins on
// recipes_ingredient_ids_key and no scan of recipes.

const PLAYER = "1232840299729715201";
const OTHER = "1236269363863519233";
const PLANTED = "867511793555439617";
/** Public ids whose hex digit at 0-based index 33 is odd (treatment) and even (control). */
const TREATED = "00000000-0000-4000-8000-000000000100";
const CONTROL = "00000000-0000-4000-8000-000010100000";

const norm = (sql: string) => sql.replace(/\s+/g, " ").trim();
const sqls = () => m.db.mock.calls.map((c) => norm(String(c[0])));

let nextRecipe = 500;
/** A painted, active, school-safe result at depth 3, as the statements return one. */
const cand = (id: string, over: Partial<JarCandidate> = {}): JarCandidate => ({
  id,
  name: `Element ${id}`,
  emoji: "✨",
  description: null,
  notable: false,
  depth: 3,
  steps: 4,
  is_starter: false,
  status: "active",
  image_status: "ready",
  image_key: "0123456789abcdef.webp",
  discovered_by: null,
  recipe_id: String(nextRecipe++),
  ...over,
});
const ids = (rows: readonly JarCandidate[]) => rows.map((r) => r.id);
/** No challenge target is in the way. */
const NO_TARGETS: ReadonlySet<string> = new Set<string>();
/** A day's challenge row with these three targets. */
const challenge = (day: string, easy: string, hard: string, expert: string) => ({ day, easy_id: easy, hard_id: hard, expert_id: expert, easy_steps: 3, hard_steps: 6, expert_steps: 9 });
/** `list` in the pick order of a player, when every element is at the same depth. */
const byTie = (playerId: string, list: readonly string[]) => [...list].sort((a, b) => tieBreak(playerId, a) - tieBreak(playerId, b));

beforeEach(() => {
  m.db.mockReset();
  m.db.mockResolvedValue([]);
  m.getChallenge.mockReset();
  m.getChallenge.mockResolvedValue(null);
  NIGHT_JAR.enabled = true;
});

afterEach(() => {
  vi.restoreAllMocks(); // the console.warn spies
});

describe("who has a jar", () => {
  it("the treatment arm of digit 33, while the experiment is on", () => {
    expect(TREATED.charAt(NIGHT_JAR.digit)).toBe("1");
    expect(jarOffered(TREATED)).toBe(true);
    expect(jarOffered(CONTROL)).toBe(false); // odd at 28 and 30, the other experiments' digits
    expect(jarOffered("pub-77")).toBe(false);
    NIGHT_JAR.enabled = false;
    expect(jarOffered(TREATED)).toBe(false);
  });
});

describe("the pick order", () => {
  it("the tie-break is stable for a player and an element, and differs between players", () => {
    expect(tieBreak(PLAYER, "10")).toBe(tieBreak(PLAYER, "10"));
    expect(Number.isInteger(tieBreak(PLAYER, "10"))).toBe(true);
    expect(tieBreak(PLAYER, "10")).toBeGreaterThanOrEqual(0);
    expect(tieBreak(PLAYER, "10")).toBeLessThan(2 ** 32);
    expect(tieBreak(PLAYER, "10")).not.toBe(tieBreak(OTHER, "10"));
    expect(tieBreak(PLAYER, "10")).not.toBe(tieBreak(PLAYER, "11"));
    // The player and the element are kept apart: ("1", "23") is not ("12", "3").
    expect(tieBreak("1", "23")).not.toBe(tieBreak("12", "3"));
  });

  it("gives the shallowest first, whatever order the rows come in", () => {
    const rows = [cand("40", { depth: 7 }), cand("10", { depth: 1 }), cand("30", { depth: 4 }), cand("20", { depth: 2 })];
    expect(ids(ranked(PLAYER, PLANTED, rows))).toEqual(["10", "20", "30", "40"]);
    expect(ids(ranked(PLAYER, PLANTED, [...rows].reverse()))).toEqual(["10", "20", "30", "40"]);
  });

  it("an unknown depth (missing, or negative from a corrupt row) comes last", () => {
    const rows = [cand("10", { depth: null }), cand("20", { depth: -3 }), cand("30", { depth: 12 }), cand("40", { depth: 0 })];
    expect(ids(ranked(PLAYER, PLANTED, rows)).slice(0, 2)).toEqual(["40", "30"]);
    expect(ids(ranked(PLAYER, PLANTED, rows)).slice(2).sort()).toEqual(["10", "20"]);
  });

  it("breaks ties by the hash, so two children who plant the same element do not get the same three", () => {
    const same = Array.from({ length: 12 }, (_, i) => String(100 + i));
    const rows = same.map((id) => cand(id));
    const mine = ids(ranked(PLAYER, PLANTED, rows));
    const theirs = ids(ranked(OTHER, PLANTED, rows));
    expect(mine).toEqual(byTie(PLAYER, same));
    expect(theirs).toEqual(byTie(OTHER, same));
    expect(mine.slice(0, 3)).not.toEqual(theirs.slice(0, 3));
    // Depth still comes first.
    const deep = [...rows, cand("99", { depth: 1 })];
    expect(ids(ranked(PLAYER, PLANTED, deep))[0]).toBe("99");
    expect(ids(ranked(OTHER, PLANTED, deep))[0]).toBe("99");
  });

  it("gives each element once, with the lowest recipe id (ids are INT8, compared as numbers beyond 2^53)", () => {
    const rows = [
      cand("10", { recipe_id: "9007199254740993" }),
      cand("10", { recipe_id: "9007199254740992" }),
      cand("10", { recipe_id: "9007199254740994" }),
      cand("20", { recipe_id: "100" }),
      cand("20", { recipe_id: "99" }), // "99" sorts after "100" as text
    ];
    const out = ranked(PLAYER, PLANTED, rows);
    expect(out).toHaveLength(2);
    expect(out.find((r) => r.id === "10")!.recipe_id).toBe("9007199254740992");
    expect(out.find((r) => r.id === "20")!.recipe_id).toBe("99");
  });

  it("never gives the planted element itself", () => {
    expect(ids(ranked(PLAYER, PLANTED, [cand(PLANTED), cand("10")]))).toEqual(["10"]);
  });

  it("never gives an element whose name or emoji fails the school filter", () => {
    const rows = [
      cand("10", { name: "Sword" }),
      cand("20", { name: "Machine Gun" }),
      cand("30", { name: "Hard Cider", emoji: "🍺" }),
      cand("40", { name: "Old Stone", emoji: "🪦" }),
      cand("50", { name: "Swordfish", emoji: "🐟" }), // a fish
      cand("60", { name: "Lantern", emoji: null }), // no emoji is fine: the art is ready
    ];
    expect(ids(ranked(PLAYER, PLANTED, rows)).sort()).toEqual(["50", "60"]);
    expect(giveable(cand("10", { name: "Sword" }))).toBe(false);
    expect(giveable(cand("50", { name: "Swordfish" }))).toBe(true);
  });

  it("never gives a name on NAME_DENY, also one the word lists let through", () => {
    for (const name of ["Concentration Camp", "Third Reich", "Lubricant", "cigarette butt"]) expect(giveable(cand("10", { name })), name).toBe(false);
    expect(ids(ranked(PLAYER, PLANTED, [cand("10", { name: "Gas Chamber", depth: 1 }), cand("20", { name: "Lantern", depth: 2 })]))).toEqual(["20"]);
  });

  it("never gives an element whose emoji is a skull or a skull and crossbones: the jar's own, stricter rule", () => {
    const SKULL = "\u{1F480}";
    const CROSSBONES = "\u2620";
    for (const emoji of [SKULL, CROSSBONES, `${CROSSBONES}\uFE0F`, `${CROSSBONES}\uFE0E`, `${SKULL}\uFE0F`, ` ${SKULL} `]) {
      expect(giveable(cand("10", { name: "Pirate", emoji })), JSON.stringify(emoji)).toBe(false);
    }
    expect(ids(ranked(PLAYER, PLANTED, [cand("10", { emoji: SKULL }), cand("20", { emoji: `${CROSSBONES}\uFE0F` }), cand("30", { emoji: "🦴" })]))).toEqual(["30"]);
    // Only the jar is stricter: the shared filter (the feed, the school wall, challenge targets) still allows both.
    for (const emoji of [SKULL, CROSSBONES, `${CROSSBONES}\uFE0F`]) expect(emojiSafety(emoji), JSON.stringify(emoji)).toEqual({ ok: true });
    // Every other emoji is as before. The rule is "is", not "contains": the pirate flag (a flag
    // joined to the crossbones) is another emoji and stays.
    for (const emoji of ["✨", "🦴", "👻", "🏴", "\u{1F3F4}\u200D\u2620\uFE0F", null]) expect(giveable(cand("10", { name: "Pirate", emoji })), JSON.stringify(emoji)).toBe(true);
  });

  it("never gives a target of a challenge that is today somewhere: the next candidate takes its place", () => {
    const rows = [cand("10", { depth: 1 }), cand("20", { depth: 2 }), cand("30", { depth: 3 }), cand("40", { depth: 4 })];
    expect(ids(ranked(PLAYER, PLANTED, rows, new Set(["10", "30"])))).toEqual(["20", "40"]);
    expect(ids(choose(PLAYER, PLANTED, 1, rows, [], new Set(["10"])))).toEqual(["20"]);
    expect(ids(choose(PLAYER, PLANTED, 3, rows, [], new Set(["10"])))).toEqual(["20", "30", "40"]);
    // Without targets it would have been the first one given.
    expect(ids(choose(PLAYER, PLANTED, 1, rows, [], NO_TARGETS))).toEqual(["10"]);
    expect(ids(choose(PLAYER, PLANTED, 1, rows))).toEqual(["10"]);
    // A target among the second statement's rows is skipped too, and its next candidate fills in.
    const more = [cand("50", { depth: 0 }), cand("60", { depth: 1 }), cand("70", { depth: 2 })];
    expect(ids(choose(PLAYER, PLANTED, 3, rows.slice(0, 2), more, new Set(["10", "50"])))).toEqual(["20", "60", "70"]);
    expect(ids(choose(PLAYER, PLANTED, 3, rows.slice(0, 2), more))).toEqual(["10", "20", "50"]);
    // Every candidate a target: nothing to give.
    expect(choose(PLAYER, PLANTED, 3, rows.slice(0, 1), more.slice(0, 1), new Set(["10", "50"]))).toEqual([]);
  });

  it("never gives an element that is not active or whose art is not ready, even if a statement returned it", () => {
    expect(giveable(cand("10"))).toBe(true);
    expect(giveable(cand("10", { status: "quarantined" }))).toBe(false);
    for (const image_status of ["none", "pending", "failed", "blocked"]) expect(giveable(cand("10", { image_status })), image_status).toBe(false);
    expect(giveable(cand("10", { image_key: null }))).toBe(false); // "ready" without a file is not served
    expect(ranked(PLAYER, PLANTED, [cand("10", { image_status: "pending" }), cand("20", { status: "quarantined" })])).toEqual([]);
  });

  it("choose takes the best of the planted element's own recipes", () => {
    const paired = [cand("10", { depth: 5 }), cand("20", { depth: 1 }), cand("30", { depth: 3 }), cand("40", { depth: 2 })];
    expect(ids(choose(PLAYER, PLANTED, 3, paired))).toEqual(["20", "40", "30"]);
    expect(ids(choose(PLAYER, PLANTED, 1, paired))).toEqual(["20"]);
    // Enough already: the second statement's rows are not used, however shallow.
    expect(ids(choose(PLAYER, PLANTED, 3, paired, [cand("90", { depth: 0 })]))).toEqual(["20", "40", "30"]);
  });

  it("choose fills what is missing from the second statement, after the first's, each element once", () => {
    const paired = [cand("10", { depth: 6 }), cand("20", { depth: 4 })];
    const more = [cand("20", { depth: 4 }), cand("30", { depth: 2 }), cand("40", { depth: 1 }), cand(PLANTED, { depth: 0 }), cand("50", { name: "Bomb", depth: 0 })];
    expect(ids(choose(PLAYER, PLANTED, 3, paired, more))).toEqual(["20", "10", "40"]);
    expect(ids(choose(PLAYER, PLANTED, 4, paired, more))).toEqual(["20", "10", "40", "30"]);
    expect(ids(choose(PLAYER, PLANTED, 9, paired, more))).toEqual(["20", "10", "40", "30"]); // all there is
    expect(ids(choose(PLAYER, PLANTED, 3, [], more))).toEqual(["40", "30", "20"]);
    expect(choose(PLAYER, PLANTED, 3, [], [])).toEqual([]);
    expect(choose(PLAYER, PLANTED, 0, paired, more)).toEqual([]);
  });
});

describe("the pick statements", () => {
  const RESULTS =
    "SELECT r.id AS recipe_id, e.id, e.name, e.emoji, e.description, e.notable, e.depth, e.steps, e.is_starter, e.status, e.image_status, e.image_key, e.discovered_by " +
    "FROM keys k " +
    "INNER LOOKUP JOIN test.recipes r ON r.ingredient_ids = k.key " +
    "INNER LOOKUP JOIN test.elements e ON e.id = r.result_id " +
    "LEFT LOOKUP JOIN test.discoveries o ON o.player_id = $1::INT8 AND o.element_id = e.id " +
    "WHERE r.status = 'active' AND e.status = 'active' AND e.image_status = 'ready' AND e.image_key IS NOT NULL " +
    "AND e.id <> $2::INT8 AND o.element_id IS NULL";

  it("ship with the numbers of the rule", () => {
    expect([PARTNERS, NEWEST]).toEqual([120, 14]);
  });

  it("the first pairs the planted element with itself, the starters and the player's 120 newest discoveries", () => {
    expect(norm(pairedSql())).toBe(
      "WITH partners AS ( " +
        "SELECT n.id FROM (SELECT d.element_id AS id FROM test.discoveries d WHERE d.player_id = $1::INT8 ORDER BY d.discovered_at DESC, d.element_id DESC LIMIT 120) n " +
        "UNION SELECT s.id FROM test.elements s WHERE s.is_starter " +
        "UNION SELECT $2::INT8 " +
        "), keys AS ( " +
        // The two ids in numeric order: how a combine stores a recipe's key (sortIds).
        "SELECT ARRAY[least(p.id, $2::INT8), greatest(p.id, $2::INT8)] AS key FROM partners p " +
        ") " +
        RESULTS,
    );
  });

  it("the second pairs any two of the player's 14 newest elements, each pair once and each with itself", () => {
    expect(norm(newestSql())).toBe(
      "WITH newest AS ( " +
        "SELECT d.element_id AS id FROM test.discoveries d WHERE d.player_id = $1::INT8 ORDER BY d.discovered_at DESC, d.element_id DESC LIMIT 14 " +
        "), keys AS ( " +
        "SELECT ARRAY[a.id, b.id] AS key FROM newest a INNER JOIN newest b ON a.id <= b.id " +
        ") " +
        RESULTS,
    );
  });

  it("read recipes only through the unique index on ingredient_ids, one lookup a key, and write nothing", () => {
    for (const sql of [pairedSql(), newestSql()]) {
      expect(sql.match(/test\.recipes\b/g)).toHaveLength(1);
      expect(norm(sql)).toContain("FROM keys k INNER LOOKUP JOIN test.recipes r ON r.ingredient_ids = k.key");
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|UPSERT)\b/);
      // The player's own row is a hinted left join: NOT EXISTS has no plan under the lookup hints.
      expect(sql).not.toMatch(/NOT EXISTS/);
    }
  });

  it("pickFor asks the second statement only when the first leaves too few", async () => {
    const paired = [cand("10", { depth: 2 }), cand("20", { depth: 1 }), cand("30", { depth: 3 })];
    m.db.mockResolvedValueOnce(paired);
    expect(ids(await pickFor({} as never, PLAYER, PLANTED, 3, NO_TARGETS))).toEqual(["20", "10", "30"]);
    expect(sqls()).toEqual([norm(pairedSql())]);
    expect(m.db.mock.calls[0]![1]).toEqual([PLAYER, PLANTED]);

    m.db.mockClear();
    m.db.mockResolvedValueOnce(paired.slice(0, 2)).mockResolvedValueOnce([cand("40", { depth: 0 }), cand("10", { depth: 2 })]);
    expect(ids(await pickFor({} as never, PLAYER, PLANTED, 3, NO_TARGETS))).toEqual(["20", "10", "40"]);
    expect(sqls()).toEqual([norm(pairedSql()), norm(newestSql())]);
    expect(m.db.mock.calls[1]![1]).toEqual([PLAYER, PLANTED]);
  });

  it("pickFor counts what can be given, not what was found: unsafe rows do not fill the pick", async () => {
    m.db.mockResolvedValueOnce([cand("10", { name: "Dagger" }), cand("20", { name: "Bullet" }), cand("30")]).mockResolvedValueOnce([cand("40")]);
    expect(ids(await pickFor({} as never, PLAYER, PLANTED, 2, NO_TARGETS))).toEqual(["30", "40"]);
    expect(m.db).toHaveBeenCalledTimes(2);
  });

  it("pickFor gives nothing when the world has nothing, after both statements", async () => {
    expect(await pickFor({} as never, PLAYER, PLANTED, 1, NO_TARGETS)).toEqual([]);
    expect(m.db).toHaveBeenCalledTimes(2);
  });

  it("pickFor skips a target in the first statement's rows: the next candidate takes its place", async () => {
    const paired = [cand("10", { depth: 1 }), cand("20", { depth: 2 }), cand("30", { depth: 3 }), cand("40", { depth: 4 })];
    m.db.mockResolvedValueOnce(paired);
    expect(ids(await pickFor({} as never, PLAYER, PLANTED, 1, new Set(["10"])))).toEqual(["20"]);
    m.db.mockResolvedValueOnce(paired);
    expect(ids(await pickFor({} as never, PLAYER, PLANTED, 3, new Set(["10"])))).toEqual(["20", "30", "40"]);
    expect(sqls()).toEqual([norm(pairedSql()), norm(pairedSql())]); // enough without the target: no second statement
  });

  it("pickFor skips a target in the second statement's rows too, and a target does not count as found", async () => {
    // Three found by the first statement, one of them a target: that is too few, so the second is asked.
    const paired = [cand("10", { depth: 1 }), cand("20", { depth: 2 }), cand("30", { depth: 3 })];
    m.db.mockResolvedValueOnce(paired).mockResolvedValueOnce([cand("50", { depth: 0 }), cand("60", { depth: 5 }), cand("10", { depth: 1 })]);
    expect(ids(await pickFor({} as never, PLAYER, PLANTED, 3, new Set(["10", "50"])))).toEqual(["20", "30", "60"]);
    expect(sqls()).toEqual([norm(pairedSql()), norm(newestSql())]);
  });

  it("pickFor is given the targets: it reads no challenge row itself, whatever the number of candidates", async () => {
    m.db.mockResolvedValueOnce(Array.from({ length: 40 }, (_, i) => cand(String(100 + i))));
    expect(await pickFor({} as never, PLAYER, PLANTED, 3, new Set(["100", "101"]))).toHaveLength(3);
    expect(m.getChallenge).not.toHaveBeenCalled();
    expect(m.db).toHaveBeenCalledTimes(1);
  });
});

describe("today's challenge targets (todayTargets)", () => {
  /** 18:00 UTC: it is the 16th from UTC-12 to UTC+5 and the 17th further east. */
  const TWO_DAYS = new Date("2026-12-16T18:00:00Z");
  /** 11:00 UTC: still the 15th at UTC-12, and already the 17th at UTC+14. */
  const THREE_DAYS = new Date("2026-12-16T11:00:00Z");
  const asked = () => m.getChallenge.mock.calls.map((c) => c[0] as string);

  it("are the easy, hard and expert targets of every day that is today somewhere, each day asked once", async () => {
    m.getChallenge.mockImplementation(async (day: string) => (day === "2026-12-16" ? challenge(day, "11", "12", "13") : day === "2026-12-17" ? challenge(day, "21", "22", "23") : null));
    expect([...(await todayTargets(TWO_DAYS))].sort()).toEqual(["11", "12", "13", "21", "22", "23"]);
    expect(asked()).toEqual(["2026-12-16", "2026-12-17"]);
    // The cached challenge rows are all it reads: no statement of its own.
    expect(m.db).not.toHaveBeenCalled();
  });

  it("cover three days when there are three dates on Earth, and not the days around them", async () => {
    m.getChallenge.mockImplementation(async (day: string) => challenge(day, `${day.slice(-2)}1`, `${day.slice(-2)}2`, `${day.slice(-2)}3`));
    expect([...(await todayTargets(THREE_DAYS))].sort()).toEqual(["151", "152", "153", "161", "162", "163", "171", "172", "173"]);
    expect(asked()).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
  });

  it("a day without a challenge has no targets", async () => {
    m.getChallenge.mockImplementation(async (day: string) => (day === "2026-12-17" ? challenge(day, "21", "22", "23") : null));
    expect([...(await todayTargets(TWO_DAYS))].sort()).toEqual(["21", "22", "23"]);
    m.getChallenge.mockResolvedValue(null);
    expect((await todayTargets(TWO_DAYS)).size).toBe(0);
  });

  it("holds the ids as text, as a candidate's id is", async () => {
    m.getChallenge.mockResolvedValue({ ...challenge("2026-12-16", "0", "0", "0"), easy_id: 867511793555439617n, hard_id: 12, expert_id: "13" });
    expect([...(await todayTargets(TWO_DAYS))].sort()).toEqual(["12", "13", "867511793555439617"]);
  });

  it("never throws: a failed lookup is logged once and means no targets", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.getChallenge.mockRejectedValue(new Error("connection terminated")); // every day's read fails
    const targets = await todayTargets(TWO_DAYS);
    expect(targets.size).toBe(0);
    expect(asked()).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[jar] challenge targets not read", "connection terminated");
    // One day's row read and the other failed: still no targets, and still one line.
    warn.mockClear();
    m.getChallenge.mockReset();
    m.getChallenge.mockResolvedValueOnce(challenge("2026-12-16", "11", "12", "13")).mockRejectedValueOnce("timeout");
    expect((await todayTargets(TWO_DAYS)).size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[jar] challenge targets not read", "timeout");
  });

  it("so a failed lookup still picks, as if no challenge were on", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    m.getChallenge.mockRejectedValue(new Error("connection terminated"));
    m.db.mockResolvedValueOnce([cand("10", { depth: 1 }), cand("20", { depth: 2 })]);
    expect(ids(await pickFor({} as never, PLAYER, PLANTED, 1, await todayTargets(TWO_DAYS)))).toEqual(["10"]);
  });
});

describe("the jar's own statements", () => {
  const ELEMENT = "e.id, e.name, e.emoji, e.description, e.notable, e.depth, e.steps, e.is_starter, e.status, e.image_status, e.image_key";
  const OFF = "(SELECT EXISTS (SELECT 1 FROM test.meta WHERE key = 'jar:off') AS off) o";

  it("the switch is the meta row 'jar:off'", () => {
    expect(JAR_OFF_KEY).toBe("jar:off");
  });

  it("jarSql reads the off switch and the growing jar with its element in one statement", () => {
    expect(norm(jarSql())).toBe(
      `SELECT o.off, j.seq, j.set_day::STRING AS set_day, ${ELEMENT} FROM ${OFF} ` +
        "LEFT JOIN test.jars j ON j.player_id = $1::INT8 AND j.opened_at IS NULL " +
        "LEFT JOIN test.elements e ON e.id = j.element_id " +
        "ORDER BY j.seq DESC LIMIT 1",
    );
  });

  it("plantingSql reads everything jar-set checks: the switch, a growing jar, 25 active elements, the owned element", () => {
    expect(norm(plantingSql())).toBe(
      "SELECT o.off, " +
        "(SELECT count(*) FROM test.jars j WHERE j.player_id = $1::INT8 AND j.opened_at IS NULL) AS growing, " +
        "(SELECT count(*) FROM ( SELECT 1 FROM test.discoveries h INNER LOOKUP JOIN test.elements he ON he.id = h.element_id " +
        "WHERE h.player_id = $1::INT8 AND he.status = 'active' LIMIT 25) AS counted) AS held, " +
        `${ELEMENT} FROM ${OFF} ` +
        "LEFT JOIN test.discoveries d ON d.player_id = $1::INT8 AND d.element_id = $2::INT8 " +
        "LEFT JOIN test.elements e ON e.id = d.element_id AND e.status = 'active'",
    );
  });

  it("plantSql writes the next jar only while none is growing, and never over a row", () => {
    expect(norm(plantSql())).toBe(
      "INSERT INTO test.jars (player_id, seq, element_id, set_day) " +
        "SELECT $1::INT8, COALESCE(max(j.seq), 0) + 1, $2::INT8, $3::DATE FROM test.jars j WHERE j.player_id = $1::INT8 " +
        "HAVING count(*) FILTER (WHERE j.opened_at IS NULL) = 0 " +
        "ON CONFLICT (player_id, seq) DO NOTHING RETURNING seq",
    );
  });

  it("grantSql stores discoveries with source 'jar' and their recipe, and skips what the player has", () => {
    expect(norm(grantSql())).toBe(
      "INSERT INTO test.discoveries (player_id, element_id, source, recipe_id) " +
        "SELECT $1::INT8, u.element_id, 'jar', u.recipe_id FROM unnest($2::INT8[], $3::INT8[]) AS u(element_id, recipe_id) " +
        "ON CONFLICT (player_id, element_id) DO NOTHING RETURNING element_id, discovered_at",
    );
    expect(grantSql()).not.toContain("'combine'");
  });

  it("openSql closes only a jar that is still growing", () => {
    expect(norm(openSql())).toBe(
      "UPDATE test.jars SET opened_day = $3::DATE, opened_at = now(), granted = $4::INT8 " +
        "WHERE player_id = $1::INT8 AND seq = $2::INT8 AND opened_at IS NULL RETURNING seq",
    );
  });

  it("no jar statement touches player_days or the counters (a jar action is not activity)", () => {
    for (const sql of [pairedSql(), newestSql(), jarSql(), plantingSql(), plantSql(), grantSql(), openSql()]) {
      expect(sql).not.toMatch(/player_days|counters/);
    }
  });
});

describe("jarFor (what bootstrap sends as jar)", () => {
  const player = (public_id: string) => ({ id: "77", public_id });
  const nothing = { off: false, seq: null, set_day: null, id: null, name: null, emoji: null, description: null, notable: null, depth: null, steps: null, is_starter: null, status: null, image_status: null, image_key: null };
  const growing = {
    off: false,
    seq: 2,
    set_day: "2026-12-16",
    id: "30",
    name: "Lamp",
    emoji: "💡",
    description: "A light in the dark.",
    notable: false,
    depth: 3,
    steps: 4,
    is_starter: false,
    status: "active",
    image_status: "ready",
    image_key: "0123456789abcdef.webp",
  };

  it("sends an empty jar to a treatment player with nothing growing, from one statement", async () => {
    m.db.mockResolvedValue([nothing]);
    expect(await jarFor(player(TREATED))).toEqual({ planted: null, setDay: null });
    expect(sqls()).toEqual([norm(jarSql())]);
    expect(m.db.mock.calls[0]![1]).toEqual(["77"]);
  });

  it("sends the growing jar: the planted element and the local day it was put in", async () => {
    m.db.mockResolvedValue([growing]);
    expect(await jarFor(player(TREATED))).toEqual({
      planted: { id: "30", name: "Lamp", emoji: "💡", img: "/img/30/0123456789abcdef.webp", art: "ready", description: "A light in the dark.", notable: false, depth: 3, rarity: "common", starter: false },
      setDay: "2026-12-16",
    });
    expect(m.db).toHaveBeenCalledTimes(1);
  });

  it("still sends a jar whose element was quarantined after it was planted, so it can be opened, with a neutral stand-in for the element", async () => {
    m.db.mockResolvedValue([{ ...growing, status: "quarantined", notable: true, depth: 9 }]);
    const jar = await jarFor(player(TREATED));
    expect(jar).toEqual({
      planted: { id: "30", name: "Your element", emoji: null, img: null, art: "blocked", description: null, notable: false, depth: null, rarity: "common", starter: false },
      setDay: "2026-12-16", // growing as before: it opens on any later day
    });
    // Nothing of the element but its id leaves the server.
    for (const gone of ["Lamp", "💡", "0123456789abcdef", "/img/", "A light in the dark."]) expect(JSON.stringify(jar), gone).not.toContain(gone);
    expect(m.db).toHaveBeenCalledTimes(1);
  });

  it("plantedDTO: an active element as it is, any other status as the stand-in, whatever its art", () => {
    expect(plantedDTO(growing)).toEqual(toElementDTO(growing));
    expect(plantedDTO(growing)).toMatchObject({ name: "Lamp", emoji: "💡", img: "/img/30/0123456789abcdef.webp", art: "ready" });
    const standIn = { id: "30", name: "Your element", emoji: null, img: null, art: "blocked", description: null, notable: false, depth: null, rarity: "common", starter: false };
    // The schema knows "active" and "quarantined": whatever is not active is hidden.
    for (const status of ["quarantined", "anything-else", ""]) expect(plantedDTO({ ...growing, status }), status).toEqual(standIn);
    // An active element whose name is on NAME_DENY is hidden from the library, and so from the jar.
    expect(plantedDTO({ ...growing, name: "Overdose" })).toEqual(standIn);
    expect(plantedDTO({ ...growing, name: "Overdose Mystery" })).toMatchObject({ name: "Overdose Mystery" });
    for (const image_status of ["none", "pending", "failed", "blocked", "ready"]) {
      // "blocked" is the art state of an element that will never have a picture: the client keeps
      // its placeholder and never asks for one.
      expect(plantedDTO({ ...growing, status: "quarantined", image_status }), image_status).toEqual(standIn);
    }
  });

  it("sends nothing to the control arm, and runs no query", async () => {
    m.db.mockResolvedValue([growing]);
    expect(await jarFor(player(CONTROL))).toBeUndefined();
    expect(await jarFor(player("pub-77"))).toBeUndefined();
    expect(m.db).not.toHaveBeenCalled();
  });

  it("sends nothing and runs no query while the experiment is off", async () => {
    NIGHT_JAR.enabled = false;
    m.db.mockResolvedValue([growing]);
    expect(await jarFor(player(TREATED))).toBeUndefined();
    expect(m.db).not.toHaveBeenCalled();
  });

  it("sends nothing while the row 'jar:off' exists, growing jar or not", async () => {
    m.db.mockResolvedValue([{ ...nothing, off: true }]);
    expect(await jarFor(player(TREATED))).toBeUndefined();
    m.db.mockResolvedValue([{ ...growing, off: true }]);
    expect(await jarFor(player(TREATED))).toBeUndefined();
  });

  it("never throws: a failed read is logged and sends no jar", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockRejectedValue(new Error("connection terminated"));
    expect(await jarFor(player(TREATED))).toBeUndefined();
    expect(warn).toHaveBeenCalledWith("[jar] not read", "connection terminated");
  });

  it("a missing table (migration 0015 not applied) sends no jar", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockRejectedValue(Object.assign(new Error('relation "test.jars" does not exist'), { code: "42P01" }));
    expect(await jarFor(player(TREATED))).toBeUndefined();
    expect(warn).toHaveBeenCalledWith("[jar] not read", 'relation "test.jars" does not exist');
  });

  it("sends no jar when the statement answers no row, or a jar with no element row", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockResolvedValue([]);
    expect(await jarFor(player(TREATED))).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    m.db.mockResolvedValue([{ ...nothing, seq: 4, set_day: "2026-12-16" }]);
    expect(await jarFor(player(TREATED))).toBeUndefined();
    expect(warn).toHaveBeenCalledWith("[jar] not read", "jar 4 holds an unknown element");
  });
});
