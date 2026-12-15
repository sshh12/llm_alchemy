// POST /api/player {action: "jar-set" | "jar-open"}: the Night Jar (server/game/jar.ts).
import type { Context } from "@netlify/functions";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerResponse } from "../../src/shared/api.ts";
import { errors } from "../http.ts";
import { SESSION_COOKIE, encodeSession } from "../session.ts";

interface FakeElement {
  id: string;
  name: string;
  emoji: string | null;
  description: string | null;
  notable: boolean;
  depth: number | null;
  steps: number | null;
  is_starter: boolean;
  status: string;
  image_status: string;
  image_key: string | null;
  discovered_by: string | null;
}
interface FakeDiscovery {
  source: string;
  recipe_id: string | null;
  /** Order of discovery: higher is newer. */
  at: number;
}
interface FakeJar {
  player_id: string;
  seq: number;
  element_id: string;
  set_day: string;
  opened_day: string | null;
  opened: boolean;
  granted: number | null;
}
/** One transaction of the fake: how to take back what it wrote. */
interface FakeTx {
  undo: (() => void)[];
}

// An in-memory world behind the statements the jar sends: elements, recipes (keyed "low,high"),
// each player's library, the jars table and the meta keys. The fake does not run SQL: it answers
// each statement, recognised by its whole text, with what the statement means (server/game/
// jar.test.ts pins the texts, and their logic was run on CockroachDB when they were written).
const m = vi.hoisted(() => ({
  players: new Map<string, string>(), // id -> public id
  elements: new Map<string, FakeElement>(),
  recipes: new Map<string, { id: string; result: string; status: string }>(),
  libraries: new Map<string, Map<string, FakeDiscovery>>(),
  jars: [] as FakeJar[],
  meta: new Set<string>(),
  /** The challenge row of a day ("YYYY-MM-DD"), for the days that have one. */
  challenges: new Map<string, { day: string; easy_id: string; hard_id: string; expert_id: string; easy_steps: number; hard_steps: number; expert_steps: number }>(),
  /** Stands in for getChallenge (./challenges.ts): answers from `challenges` unless a test makes it fail. */
  getChallenge: vi.fn(),
  /** Every statement, in order. */
  sql: [] as string[],
  clock: 0,
  /** Runs before each statement: a test throws from it or changes the world. */
  before: null as ((sql: string) => void) | null,
  enforce: vi.fn(),
  bumpStat: vi.fn(),
}));

vi.mock("../db.ts", () => ({
  t: (name: string) => `test.${name}`,
  q: async (text: string, params?: unknown[], client?: FakeTx) => runSql(text, params, client),
  q1: async (text: string, params?: unknown[], client?: FakeTx) => runSql(text, params, client)[0],
  // As the real withTx: a failed transaction leaves nothing behind, and 40001 runs it again.
  withTx: async (fn: (c: FakeTx) => Promise<unknown>) => {
    for (let attempt = 0; ; attempt++) {
      const tx: FakeTx = { undo: [] };
      try {
        return await fn(tx);
      } catch (e) {
        for (const undo of tx.undo.reverse()) undo();
        if ((e as { code?: string }).code === "40001" && attempt < 6) continue;
        throw e;
      }
    }
  },
}));
vi.mock("../ratelimit.ts", async (orig) => ({ ...(await orig<typeof import("../ratelimit.ts")>()), enforce: m.enforce, bumpStat: m.bumpStat }));
// The jar asks for the cached challenge rows of the days that are "today" somewhere (jar.ts
// todayTargets). The real getChallenge keeps them in a cache that would outlive a test, so it is
// replaced: it is not a jar statement and does not appear in `m.sql`.
vi.mock("./challenges.ts", async (orig) => ({ ...(await orig<typeof import("./challenges.ts")>()), getChallenge: m.getChallenge }));

const { playerAction } = await import("./player.ts");
const { NIGHT_JAR } = await import("./arm.ts");
const { grantSql, jarSql, newestSql, openSql, pairedSql, plantSql, plantingSql, tieBreak } = await import("./jar.ts");

const norm = (sql: string) => sql.replace(/\s+/g, " ").trim();
const SQL = {
  planting: norm(plantingSql()),
  jar: norm(jarSql()),
  paired: norm(pairedSql()),
  newest: norm(newestSql()),
  plant: norm(plantSql()),
  grant: norm(grantSql()),
  open: norm(openSql()),
};

const numeric = (a: string, b: string) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
const keyOf = (a: string, b: string) => [a, b].sort(numeric).join(",");
const lib = (playerId: string) => m.libraries.get(playerId) ?? new Map<string, FakeDiscovery>();
const offRow = () => m.meta.has("jar:off");
const ELEMENT_NULLS = { id: null, name: null, emoji: null, description: null, notable: null, depth: null, steps: null, is_starter: null, status: null, image_status: null, image_key: null };
const elementCols = ({ discovered_by: _by, ...cols }: FakeElement) => cols;

/** The player's newest elements, as the statements order them. */
function newestOf(playerId: string, limit: number): string[] {
  return [...lib(playerId).entries()]
    .sort(([a, x], [b, y]) => (x.at !== y.at ? y.at - x.at : -numeric(a, b)))
    .slice(0, limit)
    .map(([id]) => id);
}

/** What the pick statements answer for a list of keys: usable results the player lacks. */
function resultsOf(playerId: string, plantedId: string, keys: string[]): unknown[] {
  const rows: unknown[] = [];
  for (const key of new Set(keys)) {
    const recipe = m.recipes.get(key);
    const e = recipe && m.elements.get(recipe.result);
    if (!recipe || !e || recipe.status !== "active") continue;
    if (e.status !== "active" || e.image_status !== "ready" || e.image_key === null) continue;
    if (e.id === plantedId || lib(playerId).has(e.id)) continue;
    rows.push({ recipe_id: recipe.id, ...e });
  }
  return rows;
}

function runSql(text: string, params: unknown[] = [], tx?: FakeTx): unknown[] {
  const sql = norm(text);
  m.sql.push(sql);
  m.before?.(sql);
  const p = String(params[0]);
  if (/^SELECT id, public_id.* FROM test\.players WHERE id = \$1$/.test(sql)) {
    const publicId = m.players.get(p);
    return publicId ? [{ id: p, public_id: publicId, legacy_user_id: null, created_at: new Date(0), session_version: 1, legacy_import_count: 0 }] : [];
  }
  if (sql === SQL.planting) {
    const e = lib(p).has(String(params[1])) ? m.elements.get(String(params[1])) : undefined;
    const held = [...lib(p).keys()].filter((id) => m.elements.get(id)?.status === "active").length;
    return [
      {
        off: offRow(),
        growing: String(m.jars.filter((j) => j.player_id === p && !j.opened).length),
        held: String(Math.min(25, held)), // the statement counts no further
        ...(e && e.status === "active" ? elementCols(e) : ELEMENT_NULLS),
      },
    ];
  }
  if (sql === SQL.jar) {
    const j = m.jars.filter((x) => x.player_id === p && !x.opened).sort((a, b) => b.seq - a.seq)[0];
    const e = j && m.elements.get(j.element_id);
    return [{ off: offRow(), seq: j?.seq ?? null, set_day: j?.set_day ?? null, ...(e ? elementCols(e) : ELEMENT_NULLS) }];
  }
  if (sql === SQL.paired) {
    const planted = String(params[1]);
    const starters = [...m.elements.values()].filter((e) => e.is_starter).map((e) => e.id);
    const partners = new Set([...newestOf(p, 120), ...starters, planted]);
    return resultsOf(p, planted, [...partners].map((id) => keyOf(id, planted)));
  }
  if (sql === SQL.newest) {
    const newest = newestOf(p, 14);
    return resultsOf(p, String(params[1]), newest.flatMap((a) => newest.map((b) => keyOf(a, b))));
  }
  if (sql === SQL.plant) {
    const mine = m.jars.filter((j) => j.player_id === p);
    if (mine.some((j) => !j.opened)) return [];
    const jar: FakeJar = { player_id: p, seq: Math.max(0, ...mine.map((j) => j.seq)) + 1, element_id: String(params[1]), set_day: String(params[2]), opened_day: null, opened: false, granted: null };
    m.jars.push(jar);
    tx?.undo.push(() => void m.jars.splice(m.jars.indexOf(jar), 1));
    return [{ seq: jar.seq }];
  }
  if (sql === SQL.grant) {
    const [, elementIds, recipeIds] = params as [string, string[], string[]];
    if (!m.libraries.has(p)) m.libraries.set(p, new Map());
    const mine = m.libraries.get(p)!;
    const rows: unknown[] = [];
    elementIds.forEach((id, i) => {
      if (mine.has(id)) return; // ON CONFLICT DO NOTHING
      mine.set(id, { source: "jar", recipe_id: recipeIds[i]!, at: ++m.clock });
      tx?.undo.push(() => void mine.delete(id));
      rows.push({ element_id: id, discovered_at: new Date(Date.now()) });
    });
    return rows;
  }
  if (sql === SQL.open) {
    const jar = m.jars.find((j) => j.player_id === p && j.seq === Number(params[1]) && !j.opened);
    if (!jar) return [];
    Object.assign(jar, { opened: true, opened_day: String(params[2]), granted: Number(params[3]) });
    tx?.undo.push(() => void Object.assign(jar, { opened: false, opened_day: null, granted: null }));
    return [{ seq: jar.seq }];
  }
  throw new Error(`unexpected SQL: ${sql}`);
}

// ---------------------------------------------------------------- the world of these tests

const P = "77";
/** Public ids whose hex digit at 0-based index 33 is odd (the jar's treatment arm) and even. */
const TREATED = "00000000-0000-4000-8000-000000000100";
const CONTROL = "00000000-0000-4000-8000-000010100000";
const NOW = Date.parse("2026-12-16T18:00:00Z");
/** At NOW the local dates in use on Earth are these two. */
const TODAY = "2026-12-16";
const TOMORROW = "2026-12-17";
const DAY_MS = 86_400_000;
const STARTERS = ["1", "2", "3", "4", "5"];
const TIME = "5";
/** Twenty elements the player made by combining: ids 101 to 120, 120 the newest. */
const MADE = Array.from({ length: 20 }, (_, i) => String(101 + i));

let nextRecipe = 9_000;

function element(id: string, name: string, over: Partial<FakeElement> = {}): FakeElement {
  const e: FakeElement = {
    id,
    name,
    emoji: "✨",
    description: `About ${name}.`,
    notable: false,
    depth: 3,
    steps: 4,
    is_starter: false,
    status: "active",
    image_status: "none",
    image_key: null,
    discovered_by: null,
    ...over,
  };
  m.elements.set(id, e);
  return e;
}
/** An element another player made, with its art, that a jar can give. */
const painted = (id: string, name: string, over: Partial<FakeElement> = {}) =>
  element(id, name, { image_status: "ready", image_key: "0123456789abcdef.webp", discovered_by: "900", ...over });
/** An active recipe a + b = result, with a new id. */
function recipe(a: string, b: string, result: string, status = "active"): string {
  const id = String(nextRecipe++);
  m.recipes.set(keyOf(a, b), { id, result, status });
  return id;
}
function own(playerId: string, elementId: string, source = "combine"): void {
  if (!m.libraries.has(playerId)) m.libraries.set(playerId, new Map());
  m.libraries.get(playerId)!.set(elementId, { source, recipe_id: null, at: ++m.clock });
}
/** The challenge of `day`: its easy, hard and expert targets (the last two are no element of these tests unless given). */
function challenge(day: string, easy: string, hard = "9001", expert = "9002"): void {
  m.challenges.set(day, { day, easy_id: easy, hard_id: hard, expert_id: expert, easy_steps: 3, hard_steps: 6, expert_steps: 9 });
}
/** The days todayTargets asked for, in order. */
const daysAsked = () => m.getChallenge.mock.calls.map((c) => c[0] as string);
const jarsOf = (playerId = P) => m.jars.filter((j) => j.player_id === playerId);
const jarFinds = (playerId = P) => [...lib(playerId).entries()].filter(([, d]) => d.source === "jar").map(([id]) => id);
const stats = () => m.bumpStat.mock.calls.map((c) => c[0] as string);

const send = (body: unknown, opts: { cookie?: boolean; as?: string } = {}) =>
  playerAction(
    new Request("https://alchemy.test/api/player", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ia-client": "1",
        ...(opts.cookie === false ? {} : { cookie: `${SESSION_COOKIE}=${encodeSession(opts.as ?? P, 1)}` }),
      },
      body: JSON.stringify(body),
    }),
    { ip: "203.0.113.7" } as Context,
  );
const setJar = (id: string, clientDate = TODAY) => send({ action: "jar-set", id, clientDate });
const openJar = (clientDate = TOMORROW) => send({ action: "jar-open", clientDate });
type JarAnswer = Extract<PlayerResponse, { action: "jar-set" | "jar-open" }>;
const answer = async (res: Promise<Response>) => (await (await res).json()) as JarAnswer;
/** A request that must be refused: what route() would answer. */
const refusal = async (res: Promise<Response>) => {
  const e = (await res.then(
    () => null,
    (err: unknown) => err,
  )) as { status: number; code: string; message: string } | null;
  if (!e) throw new Error("expected the action to be refused");
  return { status: e.status, code: e.code, message: e.message };
};

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  m.players.clear();
  m.elements.clear();
  m.recipes.clear();
  m.libraries.clear();
  m.jars.length = 0;
  m.meta.clear();
  m.challenges.clear();
  m.getChallenge.mockReset();
  m.getChallenge.mockImplementation(async (day: string) => m.challenges.get(day) ?? null);
  m.sql.length = 0;
  m.clock = 0;
  m.before = null;
  m.enforce.mockResolvedValue(undefined);
  m.bumpStat.mockResolvedValue(undefined);
  NIGHT_JAR.enabled = true;

  // A treatment player with the five starters and twenty elements of their own: 25 in all.
  m.players.set(P, TREATED);
  ["Earth", "Water", "Air", "Fire", "Time"].forEach((name, i) => element(STARTERS[i]!, name, { is_starter: true, depth: 0, steps: 0 }));
  for (const id of STARTERS) own(P, id, "starter");
  MADE.forEach((id, i) => {
    element(id, `Made ${i + 1}`);
    own(P, id);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks(); // the console.warn spies
});

/** Four painted results of Time with a starter, the shallowest of them "Fossil". */
function timeRecipes(): Record<"fossil" | "ice" | "ash" | "eternity", string> {
  painted("201", "Fossil", { depth: 1 });
  painted("202", "Ice", { depth: 2 });
  painted("203", "Ash", { depth: 2 });
  painted("204", "Eternity", { depth: 2 });
  return { fossil: recipe(TIME, "1", "201"), ice: recipe(TIME, "2", "202"), ash: recipe(TIME, "4", "203"), eternity: recipe(TIME, TIME, "204") };
}

describe('POST /api/player {action: "jar-set"}', () => {
  it("leaves the element in the jar and gives one new element at once", async () => {
    const recipes = timeRecipes();
    const body = await answer(setJar(TIME));
    expect(body).toEqual({
      ok: true,
      action: "jar-set",
      jar: {
        planted: { id: TIME, name: "Time", emoji: "✨", img: null, art: "missing", description: "About Time.", notable: false, depth: 0, rarity: "common", starter: true },
        setDay: TODAY,
      },
      granted: [
        {
          id: "201",
          name: "Fossil",
          emoji: "✨",
          img: "/img/201/0123456789abcdef.webp",
          art: "ready",
          description: "About Fossil.",
          notable: false,
          depth: 1,
          rarity: "common",
          starter: false,
          discoveredAt: new Date(NOW).toISOString(),
          first: false, // another player made it first: a jar never gives a world-first
        },
      ],
    });
    // One row in jars, on the player's local day, still growing.
    expect(jarsOf()).toEqual([{ player_id: P, seq: 1, element_id: TIME, set_day: TODAY, opened_day: null, opened: false, granted: null }]);
    // The new element is a discovery with source 'jar' and the recipe that makes it.
    expect(lib(P).get("201")).toMatchObject({ source: "jar", recipe_id: recipes.fossil });
    expect(lib(P).size).toBe(26);
    expect(stats()).toEqual(["jar:set"]);
  });

  it("uses nothing up: the planted element stays in the library", async () => {
    timeRecipes();
    own(P, "301");
    painted("301", "Lamp");
    painted("302", "Lightbulb");
    recipe("301", "1", "302");
    await answer(setJar("301"));
    expect(lib(P).has("301")).toBe(true);
    expect(jarsOf()[0]).toMatchObject({ element_id: "301" });
    expect(jarFinds()).toEqual(["302"]);
  });

  it("stores the player's local day from clientDate, bounded as for a combine", async () => {
    timeRecipes();
    await answer(setJar(TIME, TOMORROW)); // already tomorrow somewhere east
    expect(jarsOf()[0]!.set_day).toBe(TOMORROW);
    m.jars.length = 0;
    const body = await answer(setJar(TIME, "2031-01-01")); // not a local date anywhere right now
    expect(body.jar.setDay).toBe(TODAY); // today in UTC
    expect(jarsOf()[0]!.set_day).toBe(TODAY);
  });

  it("requires a session", async () => {
    timeRecipes();
    expect(await refusal(send({ action: "jar-set", id: TIME, clientDate: TODAY }, { cookie: false }))).toMatchObject({ status: 401, code: "unauthorized" });
    expect(m.enforce).not.toHaveBeenCalled();
    expect(jarsOf()).toEqual([]);
  });

  it("answers 404 to the control arm, with no jar query and no limit charged", async () => {
    timeRecipes();
    m.players.set(P, CONTROL);
    expect(await refusal(setJar(TIME))).toEqual({ status: 404, code: "not_found", message: "There is no Night Jar in this lab." });
    expect(await refusal(openJar())).toMatchObject({ status: 404, code: "not_found" });
    expect(m.sql).toHaveLength(2); // the session's player, twice
    expect(m.sql.every((s) => s.includes("FROM test.players WHERE id = $1"))).toBe(true);
    expect(m.getChallenge).not.toHaveBeenCalled(); // nor the challenge rows
    expect(m.enforce).not.toHaveBeenCalled();
    expect(stats()).toEqual([]);
    expect(jarsOf()).toEqual([]);
    expect(lib(P).size).toBe(25);
  });

  it("answers 404 to everyone while the experiment is off in code", async () => {
    timeRecipes();
    NIGHT_JAR.enabled = false;
    expect(await refusal(setJar(TIME))).toMatchObject({ status: 404, code: "not_found" });
    expect(await refusal(openJar())).toMatchObject({ status: 404, code: "not_found" });
    expect(m.sql).toHaveLength(2);
    expect(m.enforce).not.toHaveBeenCalled();
  });

  it("answers 404 while the row 'jar:off' exists, and stores nothing", async () => {
    timeRecipes();
    m.meta.add("jar:off");
    expect(await refusal(setJar(TIME))).toEqual({ status: 404, code: "not_found", message: "There is no Night Jar in this lab." });
    expect(m.sql.slice(1)).toEqual([SQL.planting]); // the switch is read with the checks: no pick, no write
    expect(jarsOf()).toEqual([]);
    expect(lib(P).size).toBe(25);
    expect(stats()).toEqual([]);
    // Deleting the row brings the jar back.
    m.meta.clear();
    expect((await answer(setJar(TIME))).granted).toHaveLength(1);
  });

  it("rejects a malformed request", async () => {
    for (const body of [
      { action: "jar-set", clientDate: TODAY },
      { action: "jar-set", id: "0", clientDate: TODAY },
      { action: "jar-set", id: "12a", clientDate: TODAY },
      { action: "jar-set", id: 5, clientDate: TODAY },
      { action: "jar-set", id: "99999999999999999999", clientDate: TODAY }, // beyond INT8
      { action: "jar-set", id: TIME },
      { action: "jar-set", id: TIME, clientDate: "x".repeat(33) },
    ]) {
      expect(await refusal(send(body)), JSON.stringify(body)).toMatchObject({ status: 400, code: "bad_request" });
    }
    expect(m.sql).toEqual([]); // refused before the session is even read
  });

  it("refuses an element the player does not have, or one that is quarantined", async () => {
    timeRecipes();
    element("400", "Not Mine");
    expect(await refusal(setJar("400"))).toEqual({ status: 400, code: "bad_request", message: "That element is not in your library." });
    expect(await refusal(setJar("123456789"))).toMatchObject({ status: 400, code: "bad_request" }); // no such element
    m.elements.get("120")!.status = "quarantined"; // theirs, hidden from the library
    own(P, "121");
    element("121", "Made 21"); // still 25 active
    expect(await refusal(setJar("120"))).toEqual({ status: 400, code: "bad_request", message: "That element is not in your library." });
    expect(jarsOf()).toEqual([]);
    expect(stats()).toEqual([]);
  });

  it("refuses under 25 elements, counting only active ones", async () => {
    timeRecipes();
    lib(P).delete("120"); // 24
    expect(await refusal(setJar(TIME))).toEqual({ status: 400, code: "bad_request", message: "The Night Jar needs 25 elements in your library." });
    own(P, "120");
    m.elements.get("119")!.status = "quarantined"; // 25 rows, 24 of them shown
    expect(await refusal(setJar(TIME))).toMatchObject({ status: 400, code: "bad_request" });
    expect(jarsOf()).toEqual([]);
    m.elements.get("119")!.status = "active";
    expect((await answer(setJar(TIME))).granted).toHaveLength(1); // exactly 25
  });

  it("refuses while a jar is growing: it must be opened first", async () => {
    timeRecipes();
    await answer(setJar(TIME));
    m.bumpStat.mockClear();
    expect(await refusal(setJar("101"))).toEqual({ status: 400, code: "bad_request", message: "The Night Jar is already growing. Open it first." });
    expect(await refusal(setJar(TIME))).toMatchObject({ status: 400, code: "bad_request" });
    expect(jarsOf()).toHaveLength(1);
    expect(jarFinds()).toEqual(["201"]);
    expect(stats()).toEqual([]);
  });

  it("when nothing can grow from the element: stores nothing, counts jar:refused, the jar stays empty", async () => {
    painted("201", "Fossil");
    recipe("1", "2", "201"); // not a recipe of the planted element, nor of two of the newest fourteen
    const body = await answer(setJar("101"));
    expect(body).toEqual({ ok: true, action: "jar-set", jar: { planted: null, setDay: null }, granted: [] });
    expect(jarsOf()).toEqual([]);
    expect(lib(P).size).toBe(25);
    expect(stats()).toEqual(["jar:refused"]);
    expect(m.sql.slice(1)).toEqual([SQL.planting, SQL.paired, SQL.newest]); // both statements looked, nothing was written
    // The player can try another element at once.
    recipe("102", "102", "201");
    expect((await answer(setJar("102"))).granted.map((e) => e.name)).toEqual(["Fossil"]);
  });

  it("gives the shallowest result, and never an owned, unpainted, quarantined or unsafe one", async () => {
    painted("201", "Deep Thing", { depth: 9 });
    painted("202", "Shallow Thing", { depth: 2 });
    painted("203", "Sword", { depth: 1 }); // fails the school name filter
    painted("204", "Tavern", { depth: 1, emoji: "🍺" }); // fails the emoji filter
    element("205", "No Art Yet", { depth: 1 });
    painted("206", "Gone", { depth: 1, status: "quarantined" });
    painted("207", "Have It", { depth: 1 });
    painted("208", "Old Recipe", { depth: 1 });
    own(P, "207");
    recipe("101", "1", "201");
    recipe("101", "2", "202");
    recipe("101", "3", "203");
    recipe("101", "4", "204");
    recipe("101", "5", "205");
    recipe("101", "102", "206");
    recipe("101", "103", "207");
    recipe("101", "104", "208", "quarantined");
    recipe("101", "101", "101"); // makes the planted element itself
    m.elements.get("101")!.image_status = "ready";
    m.elements.get("101")!.image_key = "0123456789abcdef.webp";
    expect((await answer(setJar("101"))).granted.map((e) => e.name)).toEqual(["Shallow Thing"]);
    expect(jarFinds()).toEqual(["202"]);
  });

  it("pairs the planted element with itself, the starters and the player's elements, in either key order", async () => {
    // Ids below and above the planted one: the recipe key is always (low, high).
    painted("90", "With A Lower Id", { depth: 1 });
    recipe("110", "3", "90"); // 3 < 110
    expect((await answer(setJar("110"))).granted.map((e) => e.name)).toEqual(["With A Lower Id"]);
    await answer(openJar());
    painted("91", "With A Higher Id", { depth: 1 });
    recipe("110", "118", "91"); // 110 < 118
    vi.setSystemTime(NOW + DAY_MS);
    expect((await answer(setJar("110", TOMORROW))).granted.map((e) => e.name)).toEqual(["With A Higher Id"]);
  });

  it("falls back to pairs of the player's newest fourteen elements when the planted element has no recipe", async () => {
    painted("201", "From The Newest", { depth: 4 });
    painted("202", "From Older Ones", { depth: 1 });
    recipe("119", "120", "201"); // two of the newest fourteen
    recipe("101", "102", "202"); // two of the oldest: not looked at
    const body = await answer(setJar(TIME));
    expect(body.granted.map((e) => e.name)).toEqual(["From The Newest"]);
    expect(m.sql.slice(1)).toEqual([SQL.planting, SQL.paired, SQL.newest, SQL.plant, SQL.grant]);
    expect(stats()).toEqual(["jar:set"]);
  });

  it("does not ask the second statement when the planted element's own recipes are enough", async () => {
    timeRecipes();
    await answer(setJar(TIME));
    expect(m.sql.slice(1)).toEqual([SQL.planting, SQL.paired, SQL.plant, SQL.grant]);
  });

  it("never gives a target of a challenge that is today somewhere: the next candidate comes out instead", async () => {
    timeRecipes();
    challenge(TODAY, "201"); // Fossil, the shallowest: without the rule it is what comes out
    const body = await answer(setJar(TIME));
    const next = ["202", "203", "204"].sort((a, b) => tieBreak(P, a) - tieBreak(P, b))[0]!;
    expect(body.granted.map((e) => e.id)).toEqual([next]);
    expect(lib(P).has("201")).toBe(false);
    expect(jarFinds()).toEqual([next]);
    expect(jarsOf()).toHaveLength(1);
    expect(stats()).toEqual(["jar:set"]);
    // The challenge rows were asked for once, for the two days that are "today" at 18:00 UTC,
    // however many candidates there were. The jar's own statements are the same as ever.
    expect(daysAsked()).toEqual([TODAY, TOMORROW]);
    expect(m.sql.slice(1)).toEqual([SQL.planting, SQL.paired, SQL.plant, SQL.grant]);
  });

  it("skips a hard and an expert target too, and a target of the day that has begun further east; no other day counts", async () => {
    timeRecipes();
    challenge(TODAY, "9000", "201"); // Fossil is today's hard target
    challenge(TOMORROW, "9000", "9001", "202"); // Ice is the expert target where it is already the 17th
    challenge("2026-12-15", "203"); // Ash was yesterday's target, and yesterday is over everywhere
    challenge("2026-12-18", "204"); // Eternity is the target in two days
    const next = ["203", "204"].sort((a, b) => tieBreak(P, a) - tieBreak(P, b))[0]!;
    expect((await answer(setJar(TIME))).granted.map((e) => e.id)).toEqual([next]);
    expect(daysAsked()).toEqual([TODAY, TOMORROW]);
  });

  it("skips a target among the second statement's results too", async () => {
    painted("201", "Target From The Newest", { depth: 1 });
    painted("202", "Other From The Newest", { depth: 4 });
    recipe("119", "120", "201"); // pairs of the newest fourteen: Time has no recipe of its own
    recipe("118", "120", "202");
    challenge(TODAY, "201");
    const body = await answer(setJar(TIME));
    expect(body.granted.map((e) => e.name)).toEqual(["Other From The Newest"]);
    expect(lib(P).has("201")).toBe(false);
    expect(m.sql.slice(1)).toEqual([SQL.planting, SQL.paired, SQL.newest, SQL.plant, SQL.grant]);
  });

  it("when only a target could grow: stores nothing and the jar stays empty, as when nothing can grow", async () => {
    painted("201", "Fossil", { depth: 1 });
    recipe(TIME, "1", "201");
    challenge(TODAY, "201");
    const body = await answer(setJar(TIME));
    expect(body).toEqual({ ok: true, action: "jar-set", jar: { planted: null, setDay: null }, granted: [] });
    expect(jarsOf()).toEqual([]);
    expect(lib(P).size).toBe(25);
    expect(stats()).toEqual(["jar:refused"]);
  });

  it("a failed challenge lookup does not fail the planting: the jar gives as if no challenge were on, and one line is logged", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    timeRecipes();
    challenge(TODAY, "201");
    m.getChallenge.mockRejectedValue(new Error("connection terminated"));
    const body = await answer(setJar(TIME));
    expect(body.granted.map((e) => e.name)).toEqual(["Fossil"]);
    expect(jarsOf()).toEqual([{ player_id: P, seq: 1, element_id: TIME, set_day: TODAY, opened_day: null, opened: false, granted: null }]);
    expect(stats()).toEqual(["jar:set"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[jar] challenge targets not read", "connection terminated");
  });

  it("is not activity: one limit of its own, the jar's stat, and no other write", async () => {
    timeRecipes();
    await answer(setJar(TIME));
    expect(m.enforce).toHaveBeenCalledTimes(1);
    expect(m.enforce).toHaveBeenCalledWith([{ limit: expect.objectContaining({ name: "jar.player", limit: 20, windowMs: 3_600_000 }), subject: P }]);
    expect(stats()).toEqual(["jar:set"]);
    // The session's player, then only jar statements: nothing names player_days or a counter.
    expect(m.sql.slice(1).every((s) => Object.values(SQL).includes(s))).toBe(true);
    expect(m.sql.some((s) => /player_days|counters/.test(s))).toBe(false);
    // What it gave is not a discovery by combining.
    expect([...lib(P).values()].filter((d) => d.source === "combine")).toHaveLength(20);
  });

  it("is limited per player, before anything is read or written", async () => {
    timeRecipes();
    m.enforce.mockRejectedValue(errors.rateLimited(120_000, "jar.player"));
    await expect(setJar(TIME)).rejects.toMatchObject({ status: 429, code: "rate_limited", extra: { limit: "jar.player", retryAfterMs: 120_000 } });
    await expect(openJar()).rejects.toMatchObject({ status: 429, code: "rate_limited" });
    expect(m.sql.every((s) => s.includes("FROM test.players WHERE id = $1"))).toBe(true);
    expect(jarsOf()).toEqual([]);
    expect(stats()).toEqual([]);
  });

  it("requests at once plant one jar and give one element", async () => {
    timeRecipes();
    painted("210", "Lamp");
    recipe("101", "1", "210"); // the third request plants another element that could grow too
    const results = await Promise.allSettled([setJar(TIME), setJar(TIME), setJar("101")]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ status: 400, code: "bad_request", message: "The Night Jar is already growing. Open it first." });
    expect(jarsOf()).toHaveLength(1);
    expect(jarFinds()).toHaveLength(1);
    expect(lib(P).size).toBe(26);
    expect(stats()).toEqual(["jar:set"]);
  });

  it("a request the database retries (40001) after another planted finds the jar growing, and leaves nothing of its own", async () => {
    timeRecipes();
    // This request reads an empty jar; then another request plants and commits; then the
    // database fails this one's write with a serialization error and withTx runs it again.
    let failed = false;
    m.before = (sql) => {
      if (sql !== SQL.plant || failed) return;
      failed = true;
      m.jars.push({ player_id: P, seq: 1, element_id: "101", set_day: TODAY, opened_day: null, opened: false, granted: null });
      throw Object.assign(new Error("restart transaction"), { code: "40001" });
    };
    expect(await refusal(setJar(TIME))).toMatchObject({ status: 400, code: "bad_request", message: "The Night Jar is already growing. Open it first." });
    expect(jarsOf().map((j) => j.element_id)).toEqual(["101"]);
    expect(jarFinds()).toEqual([]);
    expect(stats()).toEqual([]);
  });

  it("a lone request the database retries (40001) after its writes plants once and gives once", async () => {
    timeRecipes();
    let failed = false;
    m.before = (sql) => {
      // Fail the commit's worth of work once: after the jar row was written, before the grant.
      if (sql !== SQL.grant || failed) return;
      failed = true;
      throw Object.assign(new Error("restart transaction"), { code: "40001" });
    };
    const body = await answer(setJar(TIME));
    expect(body.granted.map((e) => e.name)).toEqual(["Fossil"]);
    expect(jarsOf()).toEqual([{ player_id: P, seq: 1, element_id: TIME, set_day: TODAY, opened_day: null, opened: false, granted: null }]);
    expect(jarFinds()).toEqual(["201"]);
    expect(stats()).toEqual(["jar:set"]);
  });

  it("picks again when a combine in another tab makes the picked element first", async () => {
    timeRecipes();
    let raced = false;
    m.before = (sql) => {
      if (sql !== SQL.grant || raced) return;
      raced = true;
      own(P, "201"); // Fossil, by combining, between the pick and the grant
    };
    const body = await answer(setJar(TIME));
    expect(body.granted).toHaveLength(1);
    expect(body.granted[0]!.name).not.toBe("Fossil");
    expect(lib(P).get("201")!.source).toBe("combine");
    expect(jarsOf()).toHaveLength(1); // the first try's jar row was rolled back with it
    expect(jarFinds()).toEqual([body.granted[0]!.id]);
    expect(stats()).toEqual(["jar:set"]);
    expect(daysAsked()).toEqual([TODAY, TOMORROW]); // the targets were asked for once, for both tries
  });

  it("a second pick after such a race still skips the target", async () => {
    timeRecipes();
    challenge(TODAY, "202"); // Ice
    let raced = false;
    m.before = (sql) => {
      if (sql !== SQL.grant || raced) return;
      raced = true;
      own(P, "201"); // Fossil, by combining, between the pick and the grant
    };
    const next = ["203", "204"].sort((a, b) => tieBreak(P, a) - tieBreak(P, b))[0]!;
    expect((await answer(setJar(TIME))).granted.map((e) => e.id)).toEqual([next]);
    expect(lib(P).has("202")).toBe(false);
  });

  it("any other failure leaves nothing behind and counts nothing", async () => {
    timeRecipes();
    m.before = (sql) => {
      if (sql === SQL.grant) throw new Error("connection terminated");
    };
    await expect(setJar(TIME)).rejects.toThrow("connection terminated");
    expect(jarsOf()).toEqual([]);
    expect(lib(P).size).toBe(25);
    expect(stats()).toEqual([]);
  });

  it("leaves the other actions alone", async () => {
    const res = await send({ action: "transfer-code" });
    expect(await res.json()).toMatchObject({ ok: true, action: "transfer-code" });
    expect(m.enforce).toHaveBeenCalledWith([{ limit: expect.objectContaining({ name: "transfer.player" }), subject: P }]);
  });
});

describe('POST /api/player {action: "jar-open"}', () => {
  /** A jar with Time in it, planted today: Fossil came out, Ice, Ash and Eternity are left. */
  async function planted(): Promise<void> {
    timeRecipes();
    await answer(setJar(TIME, TODAY));
    m.bumpStat.mockClear();
    m.enforce.mockClear();
    m.sql.length = 0;
  }

  it("refuses when nothing is growing", async () => {
    timeRecipes();
    expect(await refusal(openJar())).toEqual({ status: 400, code: "bad_request", message: "Nothing is growing in the Night Jar." });
    expect(stats()).toEqual([]);
  });

  it("is not ready on the day it was planted, nor on an earlier one", async () => {
    await planted();
    expect(await refusal(openJar(TODAY))).toEqual({ status: 400, code: "bad_request", message: "The Night Jar is not ready yet. Open it tomorrow." });
    vi.setSystemTime(NOW - DAY_MS + 3_600_000); // the device's clock went back a day
    expect(await refusal(openJar("2026-12-15"))).toMatchObject({ status: 400, code: "bad_request" });
    // An implausible date falls back to today in UTC, which is the day it was planted.
    vi.setSystemTime(NOW);
    expect(await refusal(openJar("2031-01-01"))).toMatchObject({ status: 400, code: "bad_request" });
    expect(jarsOf()[0]).toMatchObject({ opened: false, opened_day: null });
    expect(jarFinds()).toEqual(["201"]);
    expect(stats()).toEqual([]);
    expect(m.sql.filter((s) => s === SQL.paired || s === SQL.grant || s === SQL.open)).toEqual([]); // nothing was picked or written
  });

  it("opens on a later local day: three new elements, and the jar is empty again", async () => {
    await planted();
    vi.setSystemTime(NOW + DAY_MS);
    const body = await answer(openJar(TOMORROW));
    expect(body.ok && body.action).toBe("jar-open");
    expect(body.jar).toEqual({ planted: null, setDay: null });
    expect(body.granted.map((e) => e.name).sort()).toEqual(["Ash", "Eternity", "Ice"]);
    for (const e of body.granted) expect(e).toMatchObject({ art: "ready", first: false, discoveredAt: new Date(NOW + DAY_MS).toISOString() });
    // Three discoveries with source 'jar' and their recipes; the jar's row is stamped.
    expect(jarFinds().sort()).toEqual(["201", "202", "203", "204"]);
    for (const id of ["202", "203", "204"]) expect(lib(P).get(id)).toMatchObject({ source: "jar", recipe_id: expect.stringMatching(/^9\d{3}$/) });
    expect(jarsOf()).toEqual([{ player_id: P, seq: 1, element_id: TIME, set_day: TODAY, opened_day: TOMORROW, opened: true, granted: 3 }]);
    expect(stats()).toEqual(["jar:opened"]);
    expect(m.sql.slice(1)).toEqual([SQL.jar, SQL.paired, SQL.grant, SQL.open]);
  });

  it("gives the elements in the pick order: shallowest first, then the player's own tie-break", async () => {
    await planted();
    painted("205", "Deeper", { depth: 6 });
    recipe(TIME, "3", "205");
    const body = await answer(openJar());
    const ties = ["202", "203", "204"].sort((a, b) => tieBreak(P, a) - tieBreak(P, b));
    expect(body.granted.map((e) => e.id)).toEqual(ties); // all at depth 2; the depth 6 one waits
    expect(lib(P).has("205")).toBe(false);
  });

  it("waits as long as it takes: it opens a month later just the same", async () => {
    await planted();
    vi.setSystemTime(NOW + 30 * DAY_MS);
    const body = await answer(openJar("2027-01-15"));
    expect(body.granted).toHaveLength(3);
    expect(jarsOf()[0]).toMatchObject({ opened: true, opened_day: "2027-01-15", granted: 3 });
  });

  it("picks now, not when it was planted: an element made by combining since is not given again", async () => {
    await planted();
    own(P, "202"); // Ice, made by combining in the meantime
    painted("205", "Weather", { depth: 5 });
    recipe(TIME, "3", "205"); // someone made Time + Air since
    const body = await answer(openJar());
    expect(body.granted.map((e) => e.name).sort()).toEqual(["Ash", "Eternity", "Weather"]);
    expect(lib(P).get("202")!.source).toBe("combine");
    expect(jarsOf()[0]).toMatchObject({ granted: 3 });
    expect(stats()).toEqual(["jar:opened"]);
  });

  it("never gives a target of a challenge that is today somewhere when it is opened: the next candidate takes its place", async () => {
    await planted(); // on the 16th, when Ice was no target
    painted("205", "Deeper", { depth: 6 });
    recipe(TIME, "3", "205");
    vi.setSystemTime(NOW + DAY_MS);
    challenge(TOMORROW, "202"); // Ice is the easy target of the day the jar is opened
    m.getChallenge.mockClear();
    const body = await answer(openJar(TOMORROW));
    expect(body.granted.map((e) => e.name).sort()).toEqual(["Ash", "Deeper", "Eternity"]);
    expect(lib(P).has("202")).toBe(false);
    expect(jarsOf()[0]).toMatchObject({ opened: true, granted: 3 });
    expect(stats()).toEqual(["jar:opened"]);
    // Asked once, for the two days that are "today" a day later; the jar's statements are the same.
    expect(daysAsked()).toEqual([TOMORROW, "2026-12-18"]);
    expect(m.sql.slice(1)).toEqual([SQL.jar, SQL.paired, SQL.grant, SQL.open]);
  });

  it("a target leaves the jar short when nothing else can take its place, in either statement's results", async () => {
    await planted();
    painted("210", "Target From The Newest", { depth: 1 });
    recipe("119", "120", "210");
    challenge(TODAY, "202", "210"); // Ice, and what the newest pairs would have added
    const body = await answer(openJar());
    expect(body.granted.map((e) => e.name).sort()).toEqual(["Ash", "Eternity"]);
    expect(jarsOf()[0]).toMatchObject({ opened: true, granted: 2 });
    expect(stats().sort()).toEqual(["jar:opened", "jar:short"]);
    expect(m.sql.slice(1)).toEqual([SQL.jar, SQL.paired, SQL.newest, SQL.grant, SQL.open]);
  });

  it("a failed challenge lookup does not fail the opening: three elements, and one line logged", async () => {
    await planted();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    challenge(TODAY, "202");
    m.getChallenge.mockRejectedValue(new Error("connection terminated"));
    const body = await answer(openJar());
    expect(body.granted.map((e) => e.name).sort()).toEqual(["Ash", "Eternity", "Ice"]);
    expect(jarsOf()[0]).toMatchObject({ opened: true, granted: 3 });
    expect(stats()).toEqual(["jar:opened"]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[jar] challenge targets not read", "connection terminated");
  });

  it("with fewer than three to give: gives them, and counts jar:short too", async () => {
    await planted();
    own(P, "203");
    own(P, "204");
    const body = await answer(openJar());
    expect(body.granted.map((e) => e.name)).toEqual(["Ice"]);
    expect(jarsOf()[0]).toMatchObject({ opened: true, granted: 1 });
    expect(stats().sort()).toEqual(["jar:opened", "jar:short"]);
  });

  it("with nothing to give: still opens the jar, so another element can be planted", async () => {
    await planted();
    for (const id of ["202", "203", "204"]) own(P, id);
    const body = await answer(openJar());
    expect(body).toEqual({ ok: true, action: "jar-open", jar: { planted: null, setDay: null }, granted: [] });
    expect(jarsOf()[0]).toMatchObject({ opened: true, opened_day: TOMORROW, granted: 0 });
    expect(stats().sort()).toEqual(["jar:opened", "jar:short"]);
    expect(m.sql.slice(1)).toEqual([SQL.jar, SQL.paired, SQL.newest, SQL.open]); // no empty grant statement
    // Planted again after opening: the next row of the player's jars.
    painted("206", "Dust", { depth: 1 });
    recipe("1", "3", "206");
    expect((await answer(setJar("1", TOMORROW))).granted.map((e) => e.name)).toEqual(["Dust"]);
    expect(jarsOf().map((j) => [j.seq, j.element_id, j.opened])).toEqual([
      [1, TIME, true],
      [2, "1", false],
    ]);
  });

  it("fills up from the player's newest pairs when the planted element has too few", async () => {
    await planted();
    own(P, "203");
    own(P, "204");
    painted("210", "From The Newest", { depth: 1 });
    recipe("119", "120", "210");
    const body = await answer(openJar());
    expect(body.granted.map((e) => e.name)).toEqual(["Ice", "From The Newest"]); // the jar's own first
    expect(stats().sort()).toEqual(["jar:opened", "jar:short"]);
  });

  it("two requests at once open the jar once and give each element once", async () => {
    await planted();
    const results = await Promise.allSettled([openJar(), openJar()]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ status: 400, code: "bad_request", message: "Nothing is growing in the Night Jar." });
    expect(jarFinds().sort()).toEqual(["201", "202", "203", "204"]);
    expect(lib(P).size).toBe(29);
    expect(jarsOf()).toHaveLength(1);
    expect(jarsOf()[0]).toMatchObject({ opened: true, granted: 3 });
    expect(stats()).toEqual(["jar:opened"]);
  });

  it("a request the database retries (40001) after another opened the jar finds nothing growing", async () => {
    await planted();
    let failed = false;
    m.before = (sql) => {
      if (sql !== SQL.grant || failed) return;
      failed = true;
      // The other request's commit: the three elements and the closed jar.
      for (const id of ["202", "203", "204"]) m.libraries.get(P)!.set(id, { source: "jar", recipe_id: "1", at: ++m.clock });
      Object.assign(m.jars[0]!, { opened: true, opened_day: TOMORROW, granted: 3 });
      throw Object.assign(new Error("restart transaction"), { code: "40001" });
    };
    expect(await refusal(openJar())).toMatchObject({ status: 400, code: "bad_request", message: "Nothing is growing in the Night Jar." });
    expect(jarFinds().sort()).toEqual(["201", "202", "203", "204"]);
    expect(stats()).toEqual([]);
  });

  it("a failure after the grant leaves the jar growing and gives nothing", async () => {
    await planted();
    m.before = (sql) => {
      if (sql === SQL.open) throw new Error("connection terminated");
    };
    await expect(openJar()).rejects.toThrow("connection terminated");
    expect(jarFinds()).toEqual(["201"]);
    expect(jarsOf()[0]).toMatchObject({ opened: false, granted: null });
    expect(stats()).toEqual([]);
    m.before = null;
    expect((await answer(openJar())).granted).toHaveLength(3); // the next try opens it
  });

  it("answers 404 while the row 'jar:off' exists and keeps the jar growing", async () => {
    await planted();
    m.meta.add("jar:off");
    expect(await refusal(openJar())).toEqual({ status: 404, code: "not_found", message: "There is no Night Jar in this lab." });
    expect(m.sql.slice(1)).toEqual([SQL.jar]);
    expect(jarsOf()[0]).toMatchObject({ opened: false });
    expect(stats()).toEqual([]);
    m.meta.clear();
    expect((await answer(openJar())).granted).toHaveLength(3);
  });

  it("opens a jar whose element was quarantined since, with whatever its recipes still give", async () => {
    await planted();
    m.elements.get(TIME)!.status = "quarantined";
    const body = await answer(openJar());
    expect(body.granted).toHaveLength(3);
    expect(jarsOf()[0]).toMatchObject({ opened: true });
  });

  it("is not activity: the jar's limit, the jar's stats, and only jar statements", async () => {
    await planted();
    await answer(openJar());
    expect(m.enforce).toHaveBeenCalledTimes(1);
    expect(m.enforce).toHaveBeenCalledWith([{ limit: expect.objectContaining({ name: "jar.player", limit: 20, windowMs: 3_600_000 }), subject: P }]);
    expect(m.sql.slice(1).every((s) => Object.values(SQL).includes(s))).toBe(true);
    expect(m.sql.some((s) => /player_days|counters/.test(s))).toBe(false);
    expect([...lib(P).values()].filter((d) => d.source === "combine")).toHaveLength(20);
    expect(stats().every((s) => s.startsWith("jar:"))).toBe(true);
  });

  it("requires a session and a client date", async () => {
    await planted();
    expect(await refusal(send({ action: "jar-open", clientDate: TOMORROW }, { cookie: false }))).toMatchObject({ status: 401, code: "unauthorized" });
    expect(await refusal(send({ action: "jar-open" }))).toMatchObject({ status: 400, code: "bad_request" });
    expect(jarsOf()[0]).toMatchObject({ opened: false });
  });

  it("each player has their own jar", async () => {
    await planted();
    m.players.set("88", TREATED);
    expect(await refusal(send({ action: "jar-open", clientDate: TOMORROW }, { as: "88" }))).toMatchObject({ status: 400, message: "Nothing is growing in the Night Jar." });
    expect(jarsOf()[0]).toMatchObject({ opened: false });
  });
});
