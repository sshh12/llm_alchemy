import type { Context } from "@netlify/functions";
import type pg from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CombineResponse, SortSpec } from "../../src/shared/api.ts";
import { AiUnavailable, Fizzled, NAME_DENIED, type ElementProposal, type ScoreOutcome } from "../ai/index.ts";
import { HEDGE_AFTER_MS } from "../ai/llm.ts";
import { BUDGETS } from "../ratelimit.ts";
import { encodeSession, type PlayerRow } from "../session.ts";
import { AVOID_DRAW, NEVER_EMPTY } from "./arm.ts";
import { CombineSchema, FALLBACK_DAILY_MAX, avoidArm, combineElements, fizzleKind, resolveElement, scoreDiscovery } from "./combine.ts";

const m = vi.hoisted(() => ({
  /** Every limit and budget passes; the calls show what a request was charged. */
  enforce: vi.fn(async (_hits: { limit: { name: string } }[]) => {}),
  hit: vi.fn(),
  bumpStat: vi.fn(),
  proposeElement: vi.fn(),
  scoreElements: vi.fn(),
  playerForClaims: vi.fn(),
  completeTiers: vi.fn(),
  isTodayTarget: vi.fn(),
  /** Pool queries (no client passed); queries on an explicit client go to the real q/q1. */
  db: vi.fn(),
  /** The store transaction of a new recipe: answers with its outcome, without running it. */
  withTx: vi.fn(),
}));

vi.mock("../ratelimit.ts", async (orig) => ({
  ...(await orig<typeof import("../ratelimit.ts")>()),
  enforce: m.enforce,
  hit: m.hit,
  bumpStat: m.bumpStat,
}));
vi.mock("../ai/index.ts", async (orig) => ({
  ...(await orig<typeof import("../ai/index.ts")>()),
  scoreElements: m.scoreElements,
  proposeElement: m.proposeElement,
}));
vi.mock("../session.ts", async (orig) => ({ ...(await orig<typeof import("../session.ts")>()), playerForClaims: m.playerForClaims }));
vi.mock("./challenges.ts", async (orig) => ({
  ...(await orig<typeof import("./challenges.ts")>()),
  completeTiers: m.completeTiers,
  isTodayTarget: m.isTodayTarget,
}));
vi.mock("../db.ts", async (orig) => {
  const real = await orig<typeof import("../db.ts")>();
  return {
    ...real,
    q: (text: string, params: unknown[] = [], client?: pg.PoolClient) => (client ? real.q(text, params, client) : m.db(text, params)),
    q1: async (text: string, params: unknown[] = [], client?: pg.PoolClient) =>
      client ? real.q1(text, params, client) : ((await m.db(text, params)) as unknown[])[0],
    withTx: m.withTx,
  };
});

const proposal: ElementProposal = {
  name: "Rain Forest",
  key: "rain forest",
  foldKey: "rain forest",
  emoji: "🌳",
  description: "A wet, green forest.",
  notable: false,
  artHint: null,
};

const row = (over: Record<string, unknown> = {}) => ({
  id: "1083333177628557313",
  name: "Rain Forest",
  emoji: "🌳",
  description: "A wet, green forest.",
  notable: false,
  depth: null,
  steps: null,
  is_starter: false,
  status: "quarantined",
  image_status: "none",
  image_key: null,
  discovered_by: "77",
  ...over,
});

/** A fake client: each handler answers the first query whose SQL matches its pattern. */
function fakeClient(handlers: [RegExp, (params: unknown[]) => unknown[] | Error][]) {
  const seen: string[] = [];
  const client = {
    query: async (text: string, params: unknown[] = []) => {
      seen.push(text);
      const h = handlers.find(([re]) => re.test(text));
      if (!h) throw new Error(`unexpected query: ${text}`);
      const out = h[1](params);
      if (out instanceof Error) throw out;
      return { rows: out };
    },
  };
  return { client: client as unknown as pg.PoolClient, seen };
}

const byKey = /WHERE e\.name_key = \$1/;
const revive = /SET status = 'active', quarantine_reason = NULL/;
const lower = /SET depth = CASE/;
const savepoint = /SAVEPOINT lower_cost/;

describe("resolveElement and purged names", () => {
  it("reactivates an element quarantined as 'orphaned' and lowers its depth/steps", async () => {
    const { client, seen } = fakeClient([
      [byKey, () => [row()]],
      [revive, (p) => (p[0] === "1083333177628557313" ? [row({ status: "active" })] : [])],
      [lower, () => [{ depth: 3, steps: 4 }]],
      [savepoint, () => []],
    ]);
    const out = await resolveElement(client, proposal, { depth: 3, steps: 4 }, "99");
    expect(out.inserted).toBe(false);
    expect(out.element).toMatchObject({ id: "1083333177628557313", status: "active", depth: 3, steps: 4, discovered_by: "77" });
    expect(seen.some((q) => revive.test(q) && /quarantine_reason = 'orphaned'/.test(q))).toBe(true);
  });

  it("fizzles for any other quarantined name (legacy filter, review purge)", async () => {
    const { client, seen } = fakeClient([
      [byKey, () => [row()]],
      [revive, () => []], // the UPDATE matches only reason 'orphaned'
    ]);
    await expect(resolveElement(client, proposal, { depth: 1, steps: 1 }, "99")).rejects.toBeInstanceOf(Fizzled);
    expect(seen.some((q) => lower.test(q) || /INSERT/.test(q))).toBe(false);
  });

  it("fizzles (instead of failing) before migration 0004 adds quarantine_reason", async () => {
    const { client } = fakeClient([
      [byKey, () => [row()]],
      [revive, () => Object.assign(new Error('column "quarantine_reason" does not exist'), { code: "42703" })],
    ]);
    await expect(resolveElement(client, proposal, { depth: 1, steps: 1 }, "99")).rejects.toBeInstanceOf(Fizzled);
  });

  it("uses an active element as before without touching quarantine columns", async () => {
    const { client, seen } = fakeClient([
      [byKey, () => [row({ status: "active", depth: 2, steps: 2 })]],
      [lower, () => []],
    ]);
    const out = await resolveElement(client, proposal, { depth: 3, steps: 4 }, "99");
    expect(out.element).toMatchObject({ status: "active", depth: 2, steps: 2 });
    expect(seen.some((q) => revive.test(q))).toBe(false);
  });

  it("skips the write when this recipe lowers nothing", async () => {
    const { client, seen } = fakeClient([[byKey, () => [row({ status: "active", depth: 2, steps: 2 })]]]);
    await resolveElement(client, proposal, { depth: 3, steps: 4 }, "99");
    expect(seen.some((q) => lower.test(q) || savepoint.test(q))).toBe(false);
  });

  it("keeps the combine when lowering fails, and rolls back only the savepoint", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { client, seen } = fakeClient([
      [byKey, () => [row({ status: "active", depth: 9, steps: null })]],
      [lower, () => new Error("integer out of range for type int4")],
      [savepoint, () => []],
    ]);
    const out = await resolveElement(client, proposal, { depth: 3, steps: 2_147_483_647 }, "99");
    expect(out).toMatchObject({ inserted: false, element: { id: "1083333177628557313", depth: 9, steps: null } });
    expect(seen.some((q) => /ROLLBACK TO SAVEPOINT lower_cost/.test(q))).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("integer out of range"));
    warn.mockRestore();
  });

  it("still lets a transaction retry through", async () => {
    const { client } = fakeClient([
      [byKey, () => [row({ status: "active", depth: 9, steps: 9 })]],
      [lower, () => Object.assign(new Error("restart transaction"), { code: "40001" })],
      [savepoint, () => []],
    ]);
    await expect(resolveElement(client, proposal, { depth: 3, steps: 4 }, "99")).rejects.toMatchObject({ code: "40001" });
  });
});

// ---------------------------------------------------------------- custom-sort piggyback

const rankSpec: SortSpec = { kind: "rank", prompt: "spookiest" };
const groupSpec: SortSpec = { kind: "groups", groups: ["Animals", "Weather"] };
const MUD = { id: "1083333177628557399", name: "Mud" };
const outcome = (s: number): ScoreOutcome => ({ engine: "test/rx", scored: new Map([[MUD.id, { s }]]), retry: [], tokens: 1 });
const never = () => new Promise<never>(() => {});
/** A budget hit that answers `ok` after `ms` (fake timers). */
const budgetAfter = (ms: number, ok = true) => () =>
  new Promise((resolve) => setTimeout(() => resolve(ok ? { ok } : { ok, limit: BUDGETS.jev, retryAfterMs: 1_000 }), ms));

describe("scoreDiscovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    m.hit.mockResolvedValue({ ok: true });
    m.scoreElements.mockResolvedValue(outcome(812));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns the element's score, charging only the Jev budget", async () => {
    vi.useFakeTimers(); // a frozen clock: the whole cap is left for Jev
    expect(await scoreDiscovery(groupSpec, MUD)).toEqual({ s: 812 });
    expect(m.scoreElements).toHaveBeenCalledWith(groupSpec, [MUD], { deadlineMs: 800, retries: 0, split: false });
    expect(m.hit).toHaveBeenCalledWith([{ limit: BUDGETS.jev, subject: "all", cost: 2 }]);
    await scoreDiscovery(rankSpec, MUD);
    expect(m.hit).toHaveBeenLastCalledWith([{ limit: BUDGETS.jev, subject: "all", cost: 1 }]);
  });

  it("returns undefined without calling Jev when the budget is exhausted", async () => {
    m.hit.mockResolvedValue({ ok: false, limit: BUDGETS.jev, retryAfterMs: 1_000 });
    expect(await scoreDiscovery(rankSpec, MUD)).toBeUndefined();
    expect(m.hit).toHaveBeenCalledTimes(1);
    expect(m.scoreElements).not.toHaveBeenCalled(); // JEV_DAILY_CAP bounds piggyback spend too
  });

  it("returns undefined when scoring or the counter write throws, and never calls Jev without a counted budget", async () => {
    m.scoreElements.mockRejectedValue(new AiUnavailable("jev: nothing could be scored"));
    expect(await scoreDiscovery(rankSpec, MUD)).toBeUndefined();
    m.scoreElements.mockReset();
    m.scoreElements.mockResolvedValue(outcome(1));
    m.hit.mockRejectedValue(new Error("connection terminated"));
    expect(await scoreDiscovery(rankSpec, MUD)).toBeUndefined();
    m.hit.mockRejectedValue(undefined); // not even an Error
    expect(await scoreDiscovery(rankSpec, MUD)).toBeUndefined();
    expect(m.scoreElements).not.toHaveBeenCalled();
  });

  it("waits for the budget before starting Jev, and gives Jev only the time left in the cap", async () => {
    vi.useFakeTimers();
    m.hit.mockImplementation(budgetAfter(300));
    let result: unknown = "pending";
    void scoreDiscovery(groupSpec, MUD).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(299);
    expect(m.scoreElements).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toEqual({ s: 812 });
    expect(m.scoreElements).toHaveBeenCalledWith(groupSpec, [MUD], { deadlineMs: 500, retries: 0, split: false });
  });

  it("never starts Jev when the budget answers after the cap", async () => {
    vi.useFakeTimers();
    m.hit.mockImplementation(budgetAfter(900));
    let result: unknown = "pending";
    void scoreDiscovery(rankSpec, MUD).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(800);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(500); // the budget write lands late, with ok: true
    expect(m.scoreElements).not.toHaveBeenCalled();
  });

  it("returns undefined when the element was sent to retry", async () => {
    m.scoreElements.mockResolvedValue({ ...outcome(1), scored: new Map(), retry: [MUD.id] });
    expect(await scoreDiscovery(rankSpec, MUD)).toBeUndefined();
  });

  it("gives up after 800 ms even if the scorer or the budget write never answers", async () => {
    vi.useFakeTimers();
    for (const stuck of ["score", "hit"] as const) {
      if (stuck === "score") m.scoreElements.mockImplementation(never);
      else {
        m.scoreElements.mockResolvedValue(outcome(5));
        m.hit.mockImplementation(never);
      }
      let result: unknown = "pending";
      void scoreDiscovery(rankSpec, MUD).then((r) => (result = r));
      await vi.advanceTimersByTimeAsync(799);
      expect(result).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(result).toBeUndefined();
      if (stuck === "hit") expect(m.scoreElements).not.toHaveBeenCalled();
      m.scoreElements.mockClear();
    }
  });
});

describe("CombineSchema sort", () => {
  const base = { ids: ["1", "2"], clientDate: "2026-11-07" };

  it("accepts a valid spec and cleans it", () => {
    expect(CombineSchema.parse({ ...base, sort: { kind: "rank", prompt: "  spookiest " } }).sort).toEqual(rankSpec);
    expect(CombineSchema.parse(base).sort).toBeUndefined();
  });

  it("drops an invalid spec instead of failing the combine", () => {
    for (const sort of [{ kind: "rank", prompt: "" }, { kind: "groups", groups: ["Other", "Fire"] }, "spooky", 42]) {
      const parsed = CombineSchema.safeParse({ ...base, sort });
      expect(parsed.success).toBe(true);
      expect(parsed.data?.sort).toBeUndefined();
    }
    expect(CombineSchema.safeParse({ ...base, ids: ["1"], sort: rankSpec }).success).toBe(false); // the rest still validates
  });
});

describe("combine with an active custom sort", () => {
  const PLAYER: PlayerRow = {
    id: "77",
    public_id: "pub-77",
    legacy_user_id: null,
    created_at: new Date("2026-11-01T00:00:00Z"),
    session_version: 1,
    legacy_import_count: 0,
  };
  const element = (id: string, name: string) => ({ ...row({ id, name, status: "active", depth: 1, steps: 1 }) });
  let isNew = true;

  const combine = async (body: Record<string, unknown>) => {
    const res = await combineElements(
      new Request("https://alchemy.test/api/combine", {
        method: "POST",
        headers: { "content-type": "application/json", "x-ia-client": "1", cookie: `ia_session=${encodeSession("77", 1)}` },
        body: JSON.stringify({ ids: ["1", "2"], clientDate: "2026-11-07", ...body }),
      }),
      { ip: "203.0.113.7" } as Context,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as CombineResponse;
  };

  beforeAll(() => {
    process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    isNew = true;
    m.playerForClaims.mockResolvedValue(PLAYER);
    m.completeTiers.mockResolvedValue({ completed: [], done: [] });
    m.hit.mockResolvedValue({ ok: true });
    m.scoreElements.mockResolvedValue(outcome(640));
    // A known recipe: Water (1) + Earth (2) → Mud.
    m.db.mockImplementation(async (sql: string) => {
      if (/FROM \S+discoveries d\s+JOIN/.test(sql)) return [element("1", "Water"), element("2", "Earth")];
      if (/WHERE r\.ingredient_ids = \$1::INT8\[\]/.test(sql)) {
        return [{ recipe_id: "500", recipe_status: "active", protected: false, ...element(MUD.id, "Mud") }];
      }
      if (/INSERT INTO \S+discoveries/.test(sql)) return isNew ? [{ discovered_at: new Date("2026-11-07T10:00:00Z") }] : [];
      if (/INSERT INTO \S+player_days/.test(sql)) return [];
      throw new Error(`unexpected query: ${sql}`);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("scores a new discovery and returns it as sortScore", async () => {
    const res = await combine({ sort: rankSpec });
    expect(res).toMatchObject({ newForPlayer: true, result: { id: MUD.id, name: "Mud" }, sortScore: { s: 640 } });
    expect(m.scoreElements).toHaveBeenCalledWith(rankSpec, [MUD], { deadlineMs: expect.any(Number), retries: 0, split: false });
    const { deadlineMs } = m.scoreElements.mock.calls[0]![2] as { deadlineMs: number };
    expect(deadlineMs).toBeGreaterThan(700); // what is left of the 800 ms cap after the budget write
    expect(deadlineMs).toBeLessThanOrEqual(800);
    expect(m.hit.mock.invocationCallOrder[0]).toBeLessThan(m.scoreElements.mock.invocationCallOrder[0]!);
  });

  it("does not score a result the player already owns, or a combine without a sort", async () => {
    isNew = false;
    expect((await combine({ sort: rankSpec })).sortScore).toBeUndefined();
    isNew = true;
    expect((await combine({})).sortScore).toBeUndefined();
    expect((await combine({ sort: { kind: "rank", prompt: " " } })).sortScore).toBeUndefined();
    expect(m.scoreElements).not.toHaveBeenCalled();
    expect(m.hit).not.toHaveBeenCalled();
  });

  it("still answers the combine when scoring fails or the budget is out", async () => {
    m.scoreElements.mockRejectedValue(new AiUnavailable("down"));
    const failed = await combine({ sort: rankSpec });
    expect(failed).toMatchObject({ newForPlayer: true, entry: { id: MUD.id } });
    expect(failed.sortScore).toBeUndefined();
    m.scoreElements.mockReset();
    m.scoreElements.mockResolvedValue(outcome(640));
    m.hit.mockResolvedValue({ ok: false, limit: BUDGETS.jev, retryAfterMs: 1_000 });
    expect((await combine({ sort: groupSpec })).sortScore).toBeUndefined();
    expect(m.scoreElements).not.toHaveBeenCalled();
  });

  it("answers within the 800 ms cap when scoring hangs", async () => {
    vi.useFakeTimers();
    m.scoreElements.mockImplementation(never);
    let res: CombineResponse | undefined;
    void combine({ sort: rankSpec }).then((r) => (res = r));
    await vi.advanceTimersByTimeAsync(799);
    expect(res).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(res).toMatchObject({ newForPlayer: true });
    expect(res!.sortScore).toBeUndefined();
  });
});

// ---------------------------------------------------------------- tiers done, first discoverer

describe("a combine's done tiers and first discoverer", () => {
  /** Who discovered Mud first, and whether this request adds it to the player's library. */
  let discoveredBy: string | null;
  let isNew: boolean;

  const combine = async () => {
    const res = await combineElements(
      new Request("https://alchemy.test/api/combine", {
        method: "POST",
        headers: { "content-type": "application/json", "x-ia-client": "1", cookie: `ia_session=${encodeSession("77", 1)}` },
        body: JSON.stringify({ ids: ["1", "2"], clientDate: "2026-11-07" }),
      }),
      { ip: "203.0.113.7" } as Context,
    );
    expect(res.status).toBe(200);
    return (await res.json()) as CombineResponse;
  };

  beforeEach(() => {
    process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
    vi.clearAllMocks();
    discoveredBy = "77";
    isNew = true;
    m.playerForClaims.mockResolvedValue({ id: "77", public_id: "pub-77", legacy_user_id: null, created_at: new Date(), session_version: 1, legacy_import_count: 0 });
    m.completeTiers.mockResolvedValue({ completed: [], done: [] });
    // A known recipe: Water (1) + Earth (2) make Mud.
    m.db.mockImplementation(async (sql: string) => {
      if (/FROM \S+discoveries d\s+JOIN/.test(sql)) return [row({ id: "1", name: "Water", status: "active" }), row({ id: "2", name: "Earth", status: "active" })];
      if (/WHERE r\.ingredient_ids = \$1::INT8\[\]/.test(sql)) {
        return [{ recipe_id: "500", recipe_status: "active", protected: false, ...row({ id: MUD.id, name: "Mud", status: "active", discovered_by: discoveredBy }) }];
      }
      if (/INSERT INTO \S+discoveries/.test(sql)) return isNew ? [{ discovered_at: new Date("2026-11-07T10:00:00Z") }] : [];
      if (/INSERT INTO \S+player_days/.test(sql)) return [];
      throw new Error(`unexpected query: ${sql}`);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends a tier this request completed as completed and as done", async () => {
    m.completeTiers.mockResolvedValue({ completed: ["easy"], done: ["easy"] });
    expect(await combine()).toMatchObject({ result: { name: "Mud" }, completed: ["easy"], done: ["easy"] });
    expect(m.completeTiers).toHaveBeenCalledTimes(1); // both lists from the one call
    expect(m.completeTiers).toHaveBeenCalledWith("77", expect.any(String), MUD.id);
  });

  it("sends a tier an earlier request completed as done only", async () => {
    isNew = false; // the player owns the target already and makes it again
    m.completeTiers.mockResolvedValue({ completed: [], done: ["hard"] });
    expect(await combine()).toMatchObject({ newForPlayer: false, completed: [], done: ["hard"] });
  });

  it("sends both lists empty for a result that is no target, and when the completion write fails", async () => {
    expect(await combine()).toMatchObject({ completed: [], done: [] });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    m.completeTiers.mockRejectedValue(new Error("connection terminated"));
    expect(await combine()).toMatchObject({ result: { name: "Mud" }, newForPlayer: true, completed: [], done: [] });
    expect(error).toHaveBeenCalledWith("[combine] challenge completion failed: connection terminated");
  });

  it("says on every response whether the player is the result's first discoverer", async () => {
    // New for the player: the same answer as the entry's.
    expect(await combine()).toMatchObject({ newForPlayer: true, firstEver: false, first: true, entry: { first: true } });
    // Made again: no entry, and firstEver is false, but `first` still says so.
    isNew = false;
    const again = await combine();
    expect(again).toMatchObject({ newForPlayer: false, firstEver: false, first: true });
    expect(again.entry).toBeUndefined();
    // Another player's discovery, or one with no discoverer (a starter, a legacy element), made again or new.
    for (const [other, added] of [["99", false], [null, true]] as const) {
      discoveredBy = other;
      isNew = added;
      expect(await combine()).toMatchObject({ newForPlayer: added, first: false });
    }
  });

  it("adds the two fields and leaves what older clients read as it was", async () => {
    m.completeTiers.mockResolvedValue({ completed: ["easy"], done: ["easy"] });
    const { done, first, ...old } = await combine();
    expect([done, first]).toEqual([["easy"], true]);
    expect(Object.keys(old)).toEqual(["result", "newForPlayer", "firstEver", "recipeNew", "completed", "entry"]);
    expect(old).toMatchObject({ newForPlayer: true, firstEver: false, recipeNew: false, completed: ["easy"] }); // completed: newly completed
  });
});

// ---------------------------------------------------------------- fizzles

describe("fizzle reasons", () => {
  it("names each kind of fizzle", () => {
    expect(fizzleKind('"Rain Forest" is quarantined')).toBe("quarantined_collision");
    expect(fizzleKind("that is what Fire + Water already makes; the result must need every ingredient")).toBe("subset_collision");
    expect(fizzleKind("the answer was incomplete (max_output_tokens)")).toBe("truncation");
    expect(fizzleKind("the answer was incomplete (content_filter)")).toBe("refusal");
    expect(fizzleKind("the answer was empty")).toBe("empty");
    expect(fizzleKind("the answer was not a JSON object with a string `name`")).toBe("not_json");
    expect(fizzleKind('"Fire" is one of the ingredients; the result must be something new')).toBe("validation");
    expect(fizzleKind("the name just glues ingredient words together")).toBe("validation");
    expect(fizzleKind("mock fizzle hook")).toBe("mock");
    expect(fizzleKind(`"Murder": ${NAME_DENIED}`)).toBe("denied");
    expect(fizzleKind(`"Murder": ${NAME_DENIED}; the name just glues ingredient words together`)).toBe("denied");
  });

});

// ---------------------------------------------------------------- new recipes (the model call)

describe("a new recipe's stats", () => {
  type Report = (event: string) => void;
  const invent = () =>
    combineElements(
      new Request("https://alchemy.test/api/combine", {
        method: "POST",
        headers: { "content-type": "application/json", "x-ia-client": "1", cookie: `ia_session=${encodeSession("77", 1)}` },
        body: JSON.stringify({ ids: ["1", "2"], clientDate: "2026-11-07" }),
      }),
      { ip: "203.0.113.7" } as Context,
    );
  const stats = () => m.bumpStat.mock.calls.map((c) => c[0] as string).sort();

  beforeEach(() => {
    process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
    vi.clearAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => {});
    m.playerForClaims.mockResolvedValue({ id: "77", public_id: "pub-77", legacy_user_id: null, created_at: new Date(), session_version: 1, legacy_import_count: 0 });
    m.completeTiers.mockResolvedValue({ completed: [], done: [] });
    m.bumpStat.mockResolvedValue(undefined);
    m.proposeElement.mockResolvedValue(proposal);
    m.withTx.mockResolvedValue({ result: row({ status: "active" }), recipeNew: true, firstEver: true, discoveredAt: new Date("2026-12-01T15:00:00Z") });
    m.db.mockImplementation(async (sql: string) => {
      if (/FROM \S+discoveries d\s+JOIN/.test(sql)) return [row({ id: "1", name: "Water", status: "active" }), row({ id: "2", name: "Earth", status: "active" })];
      // No recipe yet (ask the model), and nothing smaller to avoid.
      if (/WHERE r\.ingredient_ids = \$\d+::INT8\[\]/.test(sql)) return [];
      if (/INSERT INTO \S+player_days/.test(sql)) return [];
      throw new Error(`unexpected query: ${sql}`);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("counts a fizzled invention and tells the player to try something new", async () => {
    m.proposeElement.mockRejectedValue(new Fizzled('"Rain Forest" is quarantined'));
    await expect(invent()).rejects.toMatchObject({ status: 422, code: "fizzled", message: "That mix fizzled. Try something new." });
    expect(m.bumpStat).toHaveBeenCalledWith("fizzle:quarantined_collision");
  });

  it("counts nothing for an ordinary answer", async () => {
    const res = await invent();
    expect(await res.json()).toMatchObject({ firstEver: true, first: true, recipeNew: true, result: { name: "Rain Forest" } });
    expect(m.bumpStat).not.toHaveBeenCalled();
  });

  it("counts what the model call reported, once each", async () => {
    m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report: Report) => {
      report("hedged");
      report("hedge_won");
      report("late");
      return proposal;
    });
    expect((await invent()).status).toBe(200);
    expect(stats()).toEqual(["llm:hedge_won", "llm:hedged", "llm:late"]);
  });

  it("counts a retry and a corrective retry with no other wiring, and a hedge of each ask", async () => {
    m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report: Report) => {
      for (const event of ["retried", "late", "corrected", "hedged", "hedge_won"]) report(event);
      return proposal;
    });
    expect((await invent()).status).toBe(200);
    expect(stats()).toEqual(["llm:corrected", "llm:hedge_won", "llm:hedged", "llm:late", "llm:retried"]);
    m.bumpStat.mockClear();
    m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report: Report) => {
      for (const event of ["hedged", "late", "corrected", "hedged"]) report(event);
      return proposal;
    });
    expect((await invent()).status).toBe(200);
    expect(stats()).toEqual(["llm:corrected", "llm:hedged", "llm:hedged", "llm:late"]); // one per fallback call
  });

  it("counts alongside the store, and answers only once the counters are written", async () => {
    let written!: () => void;
    m.bumpStat.mockReturnValue(new Promise<void>((resolve) => (written = resolve)));
    m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report: Report) => {
      report("retried");
      return proposal;
    });
    let answered = false;
    const res = invent().then((r) => {
      answered = true;
      return r;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(m.withTx).toHaveBeenCalledTimes(1); // the store did not wait for the counter
    expect(answered).toBe(false);
    written();
    expect((await res).status).toBe(200);
  });

  it("counts a failed model call by kind, with what it reported before failing", async () => {
    m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report: Report) => {
      report("hedged");
      throw new AiUnavailable("combine request failed", { kind: "timeout" });
    });
    await expect(invent()).rejects.toMatchObject({ status: 503, code: "ai_unavailable" });
    expect(stats()).toEqual(["llm:fail:timeout", "llm:hedged"]);
    expect(m.withTx).not.toHaveBeenCalled();
    m.bumpStat.mockClear();
    m.proposeElement.mockRejectedValue(new AiUnavailable("combine ran out of time for a corrective retry", { kind: "late_invalid" }));
    await expect(invent()).rejects.toMatchObject({ code: "ai_unavailable" });
    expect(stats()).toEqual(["llm:fail:late_invalid"]);
  });

  it("counts a fizzle in the store without counting the model's events twice", async () => {
    m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report: Report) => {
      report("late");
      return proposal;
    });
    m.withTx.mockRejectedValue(new Fizzled('"Rain Forest" is quarantined'));
    await expect(invent()).rejects.toMatchObject({ code: "fizzled" });
    expect(stats()).toEqual(["fizzle:quarantined_collision", "llm:late"]);
  });

  describe("the avoid-list draw", () => {
    type Reporter = (event: string, kind?: string) => void;
    /** What Water + Water already makes: the avoid list of Water + Earth. */
    const LAKE = { ingredient_ids: ["1", "1"], name_key: "lake", name: "Lake" };
    let smaller: (typeof LAKE)[];
    const drawLines = () =>
      vi
        .mocked(console.info)
        .mock.calls.filter((c) => String(c[0]).startsWith("[combine] avoid-draw"))
        .map((c) => `${c[0]} ${c[1]}`);
    /** proposeElement's avoid list and avoidFirst (its seventh argument) on its first call. */
    const asked = () => {
      const call = m.proposeElement.mock.calls[0]!;
      return { avoid: call[2], avoidFirst: call[6] };
    };

    const shipped = { ...AVOID_DRAW };
    beforeEach(() => {
      AVOID_DRAW.enabled = true; // these tests read the draw while it runs; it ships switched off
      smaller = [LAKE];
      const plain = m.db.getMockImplementation()!;
      m.db.mockImplementation(async (sql: string, params: unknown[]) =>
        /SELECT r\.ingredient_ids, e\.name_key, e\.name/.test(sql) ? smaller : plain(sql, params),
      );
    });
    afterEach(() => {
      Object.assign(AVOID_DRAW, shipped);
    });

    it("draws only for a call with an avoid list, and only while switched on", () => {
      const avoid = [{ key: "lake", because: "that is what Water + Water already makes", name: "Lake" }];
      expect(avoidArm(avoid, () => 0.2)).toBe("treatment");
      expect(avoidArm(avoid, () => 0.7)).toBe("control");
      expect(avoidArm([], () => 0.2)).toBeUndefined();
      AVOID_DRAW.enabled = false;
      expect(avoidArm(avoid, () => 0.2)).toBeUndefined();
    });

    it("asks the treatment half with the avoid names in the first question, counts the ask, and logs the new recipe", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0.2);
      expect((await invent()).status).toBe(200);
      expect(asked()).toEqual({ avoid: [{ key: "lake", because: "that is what Water + Water already makes", name: "Lake" }], avoidFirst: true });
      expect(stats()).toEqual(["llm:avoid:first:treatment"]);
      expect(drawLines()).toEqual(["[combine] avoid-draw arm=treatment Water + Earth = Rain Forest"]);
    });

    it("asks the control half without them, with the same counts and log line under its own arm", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0.7);
      expect((await invent()).status).toBe(200);
      expect(asked().avoidFirst).toBe(false);
      expect(stats()).toEqual(["llm:avoid:first:control"]);
      expect(drawLines()).toEqual(["[combine] avoid-draw arm=control Water + Earth = Rain Forest"]);
    });

    it("draws again for every call, not once for the player", async () => {
      vi.spyOn(Math, "random").mockReturnValueOnce(0.2).mockReturnValueOnce(0.7).mockReturnValueOnce(0.1);
      for (let i = 0; i < 3; i++) expect((await invent()).status).toBe(200);
      expect(m.proposeElement.mock.calls.map((c) => c[6])).toEqual([true, false, true]);
      expect(drawLines().map((l) => l.split(" ")[2])).toEqual(["arm=treatment", "arm=control", "arm=treatment"]);
    });

    it("counts a corrective retry by its reason, and by arm", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0.7);
      m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report: Reporter) => {
        report("corrected", "subset_collision");
        return proposal;
      });
      expect((await invent()).status).toBe(200);
      expect(stats()).toEqual(["llm:avoid:corrected:control", "llm:avoid:first:control", "llm:corrected", "llm:corrected:subset_collision"]);
    });

    it("counts a fizzle by arm, and logs no recipe", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0.2);
      m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report: Reporter) => {
        report("corrected", "subset_collision");
        throw new Fizzled("that is what Water + Water already makes; the result must need every ingredient");
      });
      await expect(invent()).rejects.toMatchObject({ code: "fizzled" });
      expect(stats()).toEqual([
        "fizzle:subset_collision",
        "llm:avoid:corrected:treatment",
        "llm:avoid:first:treatment",
        "llm:avoid:fizzle:treatment",
        "llm:corrected",
        "llm:corrected:subset_collision",
      ]);
      expect(drawLines()).toEqual([]);
    });

    it("counts a failed call's first ask, but no fizzle", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0.2);
      m.proposeElement.mockRejectedValue(new AiUnavailable("combine request failed", { kind: "timeout" }));
      await expect(invent()).rejects.toMatchObject({ code: "ai_unavailable" });
      expect(stats()).toEqual(["llm:avoid:first:treatment", "llm:fail:timeout"]);
    });

    it("logs no line when another request stored the recipe first", async () => {
      vi.spyOn(Math, "random").mockReturnValue(0.2);
      m.withTx.mockResolvedValue({ result: row({ status: "active" }), recipeNew: false, firstEver: false, discoveredAt: null });
      expect((await invent()).status).toBe(200);
      expect(stats()).toEqual(["llm:avoid:first:treatment"]);
      expect(drawLines()).toEqual([]);
    });

    it("leaves a call with no avoid list out of both arms, and still counts its correction's reason", async () => {
      smaller = [];
      m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report: Reporter) => {
        report("corrected", "ingredient");
        return proposal;
      });
      expect((await invent()).status).toBe(200);
      expect(asked()).toEqual({ avoid: [], avoidFirst: false });
      expect(stats()).toEqual(["llm:corrected", "llm:corrected:ingredient"]);
      expect(drawLines()).toEqual([]);
    });

    it("is inert while switched off: no draw, no avoid names in the first question, no arm stat or line", async () => {
      AVOID_DRAW.enabled = false;
      const random = vi.spyOn(Math, "random").mockReturnValue(0.2);
      m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report: Reporter) => {
        report("corrected", "subset_collision");
        return proposal;
      });
      expect((await invent()).status).toBe(200);
      expect(random).not.toHaveBeenCalled();
      expect(asked().avoidFirst).toBe(false);
      expect(stats()).toEqual(["llm:corrected", "llm:corrected:subset_collision"]);
      expect(drawLines()).toEqual([]);
    });
  });

  describe("the daily ceiling on fallback calls", () => {
    const DAY_MS = 24 * 60 * 60 * 1_000;
    /** The gate invent() handed the model call (proposeElement's sixth argument). */
    const gateOf = async () => {
      expect((await invent()).status).toBe(200);
      return m.proposeElement.mock.calls[0]![5] as () => Promise<boolean>;
    };
    /** What the counters table holds for the two stats, as the driver returns INT8. */
    const counted = (...counts: number[]) => m.db.mockResolvedValueOnce(counts.map((n) => ({ count: String(n) })));

    beforeEach(() => {
      vi.useFakeTimers({ now: new Date("2026-12-15T16:25:00Z") });
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("hands the model call a gate, and reads nothing until the gate is asked", async () => {
      const gate = await gateOf();
      expect(gate).toEqual(expect.any(Function));
      expect(m.db.mock.calls.filter(([sql]) => /counters/.test(sql as string))).toEqual([]);
      expect(FALLBACK_DAILY_MAX).toBe(12_000);
    });

    it("reads today's hedged and retried counts in one statement", async () => {
      const gate = await gateOf();
      const day = Math.floor(Date.UTC(2026, 11, 15) / DAY_MS);
      m.db.mockReset();
      counted(1_200, 30);
      expect(await gate()).toBe(true);
      expect(m.db).toHaveBeenCalledTimes(1);
      const [sql, params] = m.db.mock.calls[0] as [string, unknown[]];
      expect(sql).toMatch(/^SELECT count FROM \S+counters WHERE key = ANY\(\$1::STRING\[\]\)$/);
      expect(params).toEqual([[`stat:llm:hedged:${day}`, `stat:llm:retried:${day}`]]);
      // The UTC day: the same keys to its last millisecond, the next day's from 00:00.
      for (const [at, index] of [
        ["2026-12-15T23:59:59.999Z", day],
        ["2026-12-16T00:00:00.000Z", day + 1],
      ] as const) {
        vi.setSystemTime(new Date(at));
        m.db.mockReset();
        counted();
        await gate();
        expect(m.db.mock.calls[0]![1]).toEqual([[`stat:llm:hedged:${index}`, `stat:llm:retried:${index}`]]);
      }
    });

    it("allows while the two together are under 12,000, and refuses from 12,000", async () => {
      const gate = await gateOf();
      const cases: [counts: number[], allowed: boolean][] = [
        [[], true], // no row yet today
        [[5_999], true],
        [[6_000], true], // the ceiling through 2026-12-17: no longer a stop
        [[6_655], true],
        [[11_999], true],
        [[12_000], false],
        [[11_000, 999], true],
        [[11_000, 1_000], false],
        [[0, 11_999], true],
        [[1, 11_999], false],
        [[5_999, 5_999], true],
        [[6_000, 6_000], false],
        [[40_000, 3], false],
      ];
      for (const [counts, allowed] of cases) {
        m.db.mockReset();
        counted(...counts);
        expect(await gate(), `counts ${counts.join(" + ")}`).toBe(allowed);
        expect(m.db).toHaveBeenCalledTimes(1); // one read each time it is asked: no cache
      }
      expect(console.warn).not.toHaveBeenCalled();
    });

    it("allows when the read fails, with a warning", async () => {
      const gate = await gateOf();
      m.db.mockReset();
      m.db.mockRejectedValueOnce(new Error("connection terminated"));
      await expect(gate()).resolves.toBe(true);
      expect(console.warn).toHaveBeenCalledWith("[combine] fallback ceiling read failed", "connection terminated");
    });
  });
});

// ---------------------------------------------------------------- never empty-handed

describe("never empty-handed", () => {
  type Report = (event: string) => void;
  /** Public ids whose hex digit at index 30 is odd (treatment) and even (control, every other digit odd). */
  const TREATMENT = "00000000-0000-4000-8000-000000100000";
  const CONTROL = "11111111-1111-4111-9111-111111011111";
  const answer = (name: string): ElementProposal => ({ ...proposal, name, key: name.toLowerCase(), foldKey: name.toLowerCase() });
  const STEAM = answer("Steam");
  const GEYSER = answer("Geyser");
  const OWNED_REASON = "the player already has that; give the next most natural result";

  /** Elements that exist, by name key: active or quarantined, and whether the player has them. */
  let world: Record<string, { name: string; status: string; owned: boolean }>;
  /** What the first recipe lookup finds for the mix. */
  let recipe: Record<string, unknown>[];
  /** Name keys the standing lookup was asked about, in order. */
  let lookups: string[];
  let lookupFails: (key: string) => boolean;

  const mix = () =>
    combineElements(
      new Request("https://alchemy.test/api/combine", {
        method: "POST",
        headers: { "content-type": "application/json", "x-ia-client": "1", cookie: `ia_session=${encodeSession("77", 1)}` },
        body: JSON.stringify({ ids: ["1", "2"], clientDate: "2026-12-04" }),
      }),
      { ip: "203.0.113.7" } as Context,
    );
  const mixed = async () => {
    const res = await mix();
    expect(res.status).toBe(200);
    return (await res.json()) as CombineResponse;
  };
  const stats = () => m.bumpStat.mock.calls.map((c) => c[0] as string).sort();
  const asks = () => m.proposeElement.mock.calls.length;
  const player = (publicId: string) =>
    m.playerForClaims.mockResolvedValue({ id: "77", public_id: publicId, legacy_user_id: null, created_at: new Date(), session_version: 1, legacy_import_count: 0 });
  const reaskLines = () => vi.mocked(console.info).mock.calls.filter((c) => c[0] === "[combine] reask").map((c) => c[1] as string);

  beforeEach(() => {
    process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
    vi.clearAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    NEVER_EMPTY.enabled = true;
    world = { steam: { name: "Steam", status: "active", owned: true } };
    recipe = [];
    lookups = [];
    lookupFails = () => false;
    player(TREATMENT);
    m.completeTiers.mockResolvedValue({ completed: [], done: [] });
    m.isTodayTarget.mockReset();
    m.isTodayTarget.mockResolvedValue(false);
    m.bumpStat.mockResolvedValue(undefined);
    m.proposeElement.mockReset();
    m.proposeElement.mockResolvedValueOnce(STEAM).mockResolvedValueOnce(GEYSER);
    m.db.mockImplementation(async (sql: string, params: unknown[]) => {
      if (/LEFT JOIN \S+discoveries d ON d\.player_id = \$1/.test(sql)) {
        const key = params[1] as string;
        lookups.push(key);
        if (lookupFails(key)) throw new Error("connection terminated");
        const e = world[key];
        return e ? [{ via: "name", id: "901", status: e.status, owned: e.owned }] : []; // the id the store's client gives it
      }
      if (/FROM \S+discoveries d\s+JOIN/.test(sql)) return [row({ id: "1", name: "Water", status: "active" }), row({ id: "2", name: "Earth", status: "active" })];
      if (/SELECT r\.id AS recipe_id/.test(sql)) return recipe;
      if (/SELECT r\.ingredient_ids, e\.name_key/.test(sql)) return []; // nothing smaller to avoid
      if (/INSERT INTO \S+discoveries/.test(sql)) return [];
      if (/INSERT INTO \S+player_days/.test(sql)) return [];
      throw new Error(`unexpected query: ${sql}`);
    });
    // The store runs for real against a client that knows `world`, so the response names what was stored.
    m.withTx.mockImplementation((fn: (c: pg.PoolClient) => Promise<unknown>) =>
      fn(
        fakeClient([
          [/SELECT r\.id AS recipe_id/, () => []],
          [byKey, (p) => (world[p[0] as string] ? [row({ id: "901", ...world[p[0] as string] })] : [])],
          [revive, () => []],
          [/e\.fold_key = \$1/, () => []],
          [lower, () => []],
          [/INSERT INTO \S+elements/, (p) => [row({ id: "900", name: p[0], status: "active" })]],
          [/INSERT INTO \S+recipes/, () => [{ id: "700" }]],
          [/INSERT INTO \S+discoveries/, () => [{ discovered_at: new Date("2026-12-04T15:00:00Z") }]],
        ]).client,
      ),
    );
  });
  afterEach(() => {
    NEVER_EMPTY.enabled = false;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("is inert while switched off: one ask, no lookup, no stat, in either arm", async () => {
    NEVER_EMPTY.enabled = false;
    for (const id of [TREATMENT, CONTROL]) {
      player(id);
      m.proposeElement.mockReset();
      m.proposeElement.mockResolvedValue(STEAM);
      expect(await mixed()).toMatchObject({ result: { name: "Steam" }, recipeNew: true });
      expect(asks()).toBe(1);
    }
    expect(lookups).toEqual([]);
    expect(m.bumpStat).not.toHaveBeenCalled();
    expect(reaskLines()).toEqual([]);
  });

  it("never asks the control arm again", async () => {
    player(CONTROL);
    expect(await mixed()).toMatchObject({ result: { name: "Steam" } });
    expect(asks()).toBe(1);
    expect(lookups).toEqual([]);
    expect(m.bumpStat).not.toHaveBeenCalled();
  });

  it("asks the treatment arm once when the first answer is not something the player owns", async () => {
    for (const steam of [undefined, { name: "Steam", status: "active", owned: false }]) {
      world = steam ? { steam } : {};
      m.proposeElement.mockReset();
      m.proposeElement.mockResolvedValue(STEAM);
      expect(await mixed()).toMatchObject({ result: { name: "Steam" }, firstEver: !steam });
      expect(asks()).toBe(1);
    }
    expect(lookups).toEqual(["steam", "steam"]);
    expect(m.bumpStat).not.toHaveBeenCalled();
    expect(m.isTodayTarget).not.toHaveBeenCalled();
    // A quarantined first answer fizzles in the store, as it always did.
    world = { steam: { name: "Steam", status: "quarantined", owned: true } };
    m.proposeElement.mockReset();
    m.proposeElement.mockResolvedValue(STEAM);
    await expect(mix()).rejects.toMatchObject({ code: "fizzled" });
    expect(asks()).toBe(1);
    expect(stats()).toEqual(["fizzle:quarantined_collision"]);
  });

  it("asks again when the first answer is owned, and stores a second answer the player does not own", async () => {
    for (const geyser of [undefined, { name: "Geyser", status: "active", owned: false }]) {
      vi.clearAllMocks();
      lookups = [];
      world = { steam: world.steam!, ...(geyser ? { geyser } : {}) };
      m.proposeElement.mockReset();
      m.proposeElement.mockResolvedValueOnce(STEAM).mockResolvedValueOnce(GEYSER);
      expect(await mixed()).toMatchObject({ result: { name: "Geyser" }, newForPlayer: true, recipeNew: true, firstEver: !geyser });
      expect(asks()).toBe(2);
      const [first, second] = m.proposeElement.mock.calls as [unknown[], unknown[]];
      expect(second.slice(0, 4)).toEqual([["Water", "Earth"], first[1], [{ key: "steam", because: OWNED_REASON }], undefined]);
      expect(second[4]).toBe(first[4]); // the same run: one deadline for both asks
      expect(second[4]).toEqual({ started: expect.any(Number) });
      expect(first[5]).toEqual(expect.any(Function)); // the gate of the daily ceiling on fallback calls
      expect(second[5]).toBe(first[5]); // the same gate for the second ask
      expect(lookups).toEqual(["steam", "geyser"]);
      expect(m.isTodayTarget.mock.calls).toEqual([["901"]]); // the first answer only
      // A used second answer that is a brand-new element is counted as that too.
      expect(stats()).toEqual(geyser ? ["neh:converted", "neh:reask"] : ["neh:converted", "neh:new", "neh:reask"]);
      expect(reaskLines()).toEqual(["Water + Earth: Steam -> Geyser, converted"]);
      // One combine, one charge: the second ask goes through no limit or budget.
      expect(m.enforce.mock.calls.filter(([hits]) => hits.some((h) => h.limit.name === BUDGETS.llm.name))).toHaveLength(1);
      expect(m.enforce).toHaveBeenCalledTimes(2); // the combine limits, then the model limits
    }
  });

  it("keeps the first answer when the second is owned, quarantined, invalid or failed, and never asks a third time", async () => {
    const cases: [why: string, arrange: () => void][] = [
      ["Geyser, kept (owned)", () => (world.geyser = { name: "Geyser", status: "active", owned: true })],
      ["Geyser, kept (quarantined)", () => (world.geyser = { name: "Geyser", status: "quarantined", owned: false })],
      ["nothing, kept (fizzled: the name just glues ingredient words together)", () => m.proposeElement.mockRejectedValueOnce(new Fizzled("the name just glues ingredient words together"))],
      ["nothing, kept (failed: timeout)", () => m.proposeElement.mockRejectedValueOnce(new AiUnavailable("combine request failed", { kind: "timeout" }))],
      ["nothing, kept (failed: boom)", () => m.proposeElement.mockRejectedValueOnce(new Error("boom"))],
      ["Geyser, kept (failed: connection terminated)", () => (lookupFails = (key) => key === "geyser")],
    ];
    for (const [why, arrange] of cases) {
      vi.clearAllMocks();
      world = { steam: world.steam! };
      lookupFails = () => false;
      m.proposeElement.mockReset();
      m.proposeElement.mockResolvedValueOnce(STEAM);
      arrange();
      m.proposeElement.mockResolvedValue(GEYSER);
      expect(await mixed()).toMatchObject({ result: { name: "Steam" }, recipeNew: true, firstEver: false });
      expect(asks()).toBe(2);
      expect(stats()).toEqual(["neh:kept", "neh:reask"]); // no fizzle and no llm:fail: the combine did not fail
      expect(reaskLines()).toEqual([`Water + Earth: Steam -> ${why}`]);
    }
  });

  /** On the fake clock: the first ask takes `ms`, and the lookup of its answer `lookupMs` more. */
  const firstTakes = (ms: number, lookupMs = 0) => {
    vi.clearAllMocks();
    m.proposeElement.mockReset();
    m.proposeElement.mockImplementationOnce(async () => (vi.setSystemTime(Date.now() + ms), STEAM)).mockResolvedValueOnce(GEYSER);
    lookupFails = (key) => (key === "steam" && vi.setSystemTime(Date.now() + lookupMs), false);
  };
  const skipped = async () => {
    expect(await mixed()).toMatchObject({ result: { name: "Steam" } });
    expect(asks()).toBe(1);
    expect(stats()).toEqual(["neh:kept"]); // an owned first answer that is not asked about again
    expect(reaskLines()).toEqual([]);
  };
  const asked = async () => {
    expect(await mixed()).toMatchObject({ result: { name: "Geyser" } });
    expect(asks()).toBe(2);
    expect(stats()).toEqual(["neh:converted", "neh:new", "neh:reask"]);
  };

  it("asks again only after a quick first answer: within 3 s, and with 3.5 s of the 12 s deadline left", async () => {
    vi.useFakeTimers();
    // Past 3 s (REASK_MAX_FIRST_MS) the provider is slow: a second ask could run to the deadline.
    firstTakes(3_001);
    await skipped();
    firstTakes(8_501);
    await skipped();
    firstTakes(3_000);
    await asked();
    // The lookups are not part of that 3 s, but they do use up the deadline.
    firstTakes(3_000, 5_501);
    await skipped();
    firstTakes(3_000, 5_500);
    await asked();
  });

  it("still skips the second ask for a first answer slower than 3 s, though the model call's fallback now waits 5 s", async () => {
    vi.useFakeTimers();
    // The experiment's rule began as the hedge delay and did not move with it: a first answer that
    // took between the two is not hedged any more, and is still not asked about again.
    expect(HEDGE_AFTER_MS).toBeGreaterThan(3_001);
    for (const ms of [3_001, 4_000, HEDGE_AFTER_MS - 1, HEDGE_AFTER_MS, HEDGE_AFTER_MS + 1]) {
      firstTakes(ms);
      await skipped();
    }
    for (const ms of [0, 1_500, 2_999, 3_000]) {
      firstTakes(ms);
      await asked();
    }
  });

  it("counts what the first ask reported, and hears nothing from the second", async () => {
    m.proposeElement.mockReset();
    m.proposeElement.mockImplementation(async (_names: string[], _sid: string, _avoid: unknown, report?: Report) => {
      report?.("hedged");
      return asks() === 1 ? STEAM : GEYSER;
    });
    expect(await mixed()).toMatchObject({ result: { name: "Geyser" } });
    expect(stats()).toEqual(["llm:hedged", "neh:converted", "neh:new", "neh:reask"]);
  });

  it("leaves a first answer that cannot be looked up as it is", async () => {
    lookupFails = () => true;
    expect(await mixed()).toMatchObject({ result: { name: "Steam" } });
    expect(asks()).toBe(1);
    expect(m.bumpStat).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith("[combine] reask lookup failed", "connection terminated");
  });

  it("keeps an owned first answer that is a challenge target, so the mix still completes the tier", async () => {
    m.isTodayTarget.mockImplementation(async (id: string) => id === "901");
    m.completeTiers.mockResolvedValue({ completed: ["easy"], done: ["easy"] });
    expect(await mixed()).toMatchObject({ result: { name: "Steam" }, recipeNew: true, completed: ["easy"], done: ["easy"] });
    expect(asks()).toBe(1);
    expect(lookups).toEqual(["steam"]);
    expect(m.isTodayTarget.mock.calls).toEqual([["901"]]);
    expect(m.completeTiers).toHaveBeenCalledWith("77", expect.any(String), "901");
    // Not an answer the experiment would change, so no neh stat: a "neh:kept" here would read as a slow first answer in the check-in.
    expect(m.bumpStat).not.toHaveBeenCalled();
    expect(reaskLines()).toEqual([]);
  });

  it("leaves the first answer as it is when the challenge cannot be read", async () => {
    m.isTodayTarget.mockRejectedValue(new Error("connection terminated"));
    expect(await mixed()).toMatchObject({ result: { name: "Steam" }, completed: [] });
    expect(asks()).toBe(1);
    expect(m.bumpStat).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith("[combine] reask lookup failed", "connection terminated");
  });

  it("never touches a recipe that exists: a known one is served, one being healed gets its one ask", async () => {
    const mud = row({ id: MUD.id, name: "Mud", status: "active" });
    recipe = [{ recipe_id: "500", recipe_status: "active", protected: false, ...mud }];
    expect(await mixed()).toMatchObject({ result: { name: "Mud" }, recipeNew: false, newForPlayer: false });
    expect(asks()).toBe(0);
    recipe = [{ recipe_id: "500", recipe_status: "active", protected: false, ...mud, status: "quarantined" }];
    expect(await mixed()).toMatchObject({ result: { name: "Steam" } });
    expect(asks()).toBe(1);
    expect(lookups).toEqual([]);
    expect(m.bumpStat).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- names a teacher would object to

describe("names on NAME_DENY", () => {
  /** What the recipe lookup finds for the mix, and the player's two ingredients. */
  let recipe: Record<string, unknown>[];
  let owned: Record<string, unknown>[];
  /** SQL the store transaction ran, in order. */
  let stored: string[];

  const mix = () =>
    combineElements(
      new Request("https://alchemy.test/api/combine", {
        method: "POST",
        headers: { "content-type": "application/json", "x-ia-client": "1", cookie: `ia_session=${encodeSession("77", 1)}` },
        body: JSON.stringify({ ids: ["1", "2"], clientDate: "2026-12-21" }),
      }),
      { ip: "203.0.113.7" } as Context,
    );

  beforeEach(() => {
    process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
    vi.clearAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.playerForClaims.mockResolvedValue({ id: "77", public_id: "pub-77", legacy_user_id: null, created_at: new Date(), session_version: 1, legacy_import_count: 0 });
    m.completeTiers.mockResolvedValue({ completed: [], done: [] });
    m.bumpStat.mockResolvedValue(undefined);
    m.proposeElement.mockReset();
    m.proposeElement.mockResolvedValue(proposal);
    recipe = [];
    owned = [row({ id: "1", name: "Human", status: "active" }), row({ id: "2", name: "Poison", status: "active" })];
    stored = [];
    m.db.mockImplementation(async (sql: string) => {
      if (/FROM \S+discoveries d\s+JOIN/.test(sql)) return owned;
      if (/SELECT r\.id AS recipe_id/.test(sql)) return recipe;
      if (/SELECT r\.ingredient_ids, e\.name_key/.test(sql)) return [];
      if (/INSERT INTO \S+discoveries/.test(sql)) return [{ discovered_at: new Date("2026-12-21T15:00:00Z") }];
      if (/INSERT INTO \S+player_days/.test(sql)) return [];
      throw new Error(`unexpected query: ${sql}`);
    });
    // The store runs for real: the recipe it finds is the one the lookup found.
    m.withTx.mockImplementation((fn: (c: pg.PoolClient) => Promise<unknown>) => {
      const fake = fakeClient([
        [/SELECT r\.id AS recipe_id/, () => recipe],
        [byKey, () => []],
        [/e\.fold_key = \$1/, () => []],
        [/INSERT INTO \S+elements/, (p) => [row({ id: "900", name: p[0], status: "active" })]],
        [/UPDATE \S+recipes SET result_id/, () => [{ id: "500" }]],
        [/INSERT INTO \S+recipes/, () => [{ id: "700" }]],
        [/INSERT INTO \S+discoveries/, () => [{ discovered_at: new Date("2026-12-21T15:00:00Z") }]],
      ]);
      stored = fake.seen;
      return fn(fake.client);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("asks the model again for a known recipe whose result is denied, as for a quarantined result, and keeps the element", async () => {
    recipe = [{ recipe_id: "500", recipe_status: "active", protected: false, ...row({ id: "800", name: "Murder", status: "active" }) }];
    const res = await mix();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: { name: "Rain Forest" }, recipeNew: true, firstEver: true });
    expect(m.proposeElement).toHaveBeenCalledTimes(1);
    // The recipe row now makes the new answer; the denied element itself is never written.
    expect(stored.some((q) => /UPDATE \S+recipes SET result_id/.test(q))).toBe(true);
    expect(stored.some((q) => /UPDATE \S+elements/.test(q) || /DELETE/.test(q))).toBe(false);
  });

  it("matches the result's name in any case", async () => {
    recipe = [{ recipe_id: "500", recipe_status: "active", protected: false, ...row({ id: "800", name: "GAS CHAMBER", status: "active" }) }];
    expect((await mix()).status).toBe(200);
    expect(m.proposeElement).toHaveBeenCalledTimes(1);
  });

  it("still serves a known recipe whose result is not denied, without asking the model", async () => {
    recipe = [{ recipe_id: "500", recipe_status: "active", protected: false, ...row({ id: "800", name: "Murder Mystery", status: "active" }) }];
    const res = await mix();
    expect(await res.json()).toMatchObject({ result: { name: "Murder Mystery" }, recipeNew: false });
    expect(m.proposeElement).not.toHaveBeenCalled();
  });

  it("makes nothing from a protected recipe whose result is denied, and logs it as expected", async () => {
    recipe = [{ recipe_id: "501", recipe_status: "active", protected: true, ...row({ id: "801", name: "Poison Gas", status: "active" }) }];
    await expect(mix()).rejects.toMatchObject({ status: 422, code: "fizzled" });
    expect(m.proposeElement).not.toHaveBeenCalled();
    expect(m.bumpStat).toHaveBeenCalledWith("fizzle:protected_unusable");
    expect(console.info).toHaveBeenCalledWith("[combine] protected recipe makes a denied name", "501");
    expect(console.error).not.toHaveBeenCalled();
  });

  it("treats a denied element in the player's library as not owned, so it cannot be mixed", async () => {
    owned = [row({ id: "1", name: "Human", status: "active" }), row({ id: "2", name: "Overdose", status: "active" })];
    await expect(mix()).rejects.toMatchObject({ status: 403, code: "not_owned" });
    expect(m.proposeElement).not.toHaveBeenCalled();
  });

  it("counts a denied answer whose corrective retry was denied too as fizzle:denied", async () => {
    m.proposeElement.mockRejectedValue(new Fizzled(`"Murder": ${NAME_DENIED}`));
    await expect(mix()).rejects.toMatchObject({ status: 422, code: "fizzled" });
    expect(m.bumpStat).toHaveBeenCalledWith("fizzle:denied");
  });
});
