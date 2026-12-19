import type { Context } from "@netlify/functions";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageResponse } from "../../src/shared/api.ts";
import { BUDGETS, LIMITS, allowedAt, counterKey, dayTrafficShare, evaluate, imageCapToday, isBudget, statKey, type Hit, type Limit } from "../ratelimit.ts";
import { BACKLOG_HINT_MAX_MS, FRESH_MS, deferReason, requestImage } from "./images.ts";

const m = vi.hoisted(() => ({
  db: vi.fn(),
  hit: vi.fn(),
  bumpStat: vi.fn(),
  getChallenge: vi.fn(),
  paintElement: vi.fn(),
  putArt: vi.fn(),
}));

vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  q: (text: string, params: unknown[] = []) => m.db(text, params),
  q1: async (text: string, params: unknown[] = []) => ((await m.db(text, params)) as unknown[])[0],
}));
vi.mock("../ratelimit.ts", async (orig) => ({ ...(await orig<typeof import("../ratelimit.ts")>()), hit: m.hit, bumpStat: m.bumpStat }));
vi.mock("../session.ts", async (orig) => ({
  ...(await orig<typeof import("../session.ts")>()),
  requirePlayer: async () => ({ id: "77", public_id: "pub-77", legacy_user_id: null, created_at: new Date(), session_version: 1, legacy_import_count: 0 }),
}));
vi.mock("../ai/index.ts", async (orig) => ({ ...(await orig<typeof import("../ai/index.ts")>()), paintElement: m.paintElement }));
vi.mock("../blobs.ts", async (orig) => ({ ...(await orig<typeof import("../blobs.ts")>()), putArt: m.putArt }));
vi.mock("./challenges.ts", async (orig) => ({ ...(await orig<typeof import("./challenges.ts")>()), getChallenge: m.getChallenge }));

const ELEMENT = "1083333177628557313";
const DAY = 86_400_000;
/** The one statement imageCapToday sends (server/ratelimit.ts). */
const CAP_QUERY = /^SELECT key, count FROM \S+\.counters WHERE key = ANY\(\$1::STRING\[\]\)$/;
let discoveredAt: Date | null;
/** The player's image.player.day counter as the statement returns it: an INT8 string, null with no row. */
let had: string | null;
let outcomes: unknown[][];
/** The counter rows the image cap read finds (INT8 strings). None: no model calls, so the full cap. */
let capRows: { key: string; count: string }[];

function row() {
  return {
    id: ELEMENT,
    name: "Rain Forest",
    description: "A wet, green forest.",
    art_hint: null,
    notable: false,
    status: "active",
    image_status: "none",
    image_key: null,
    image_attempts: 0,
    leased: false,
    discovered_at: discoveredAt,
    had,
  };
}

async function ask(handler = requestImage): Promise<ImageResponse> {
  const res = await handler(
    new Request("https://alchemy.test/api/image", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ia-client": "1" },
      body: JSON.stringify({ id: ELEMENT }),
    }),
    { ip: "203.0.113.7" } as Context,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as ImageResponse;
}

const hitLimits = () => (m.hit.mock.calls[0]![0] as Hit[]).map((h) => h.limit);
const names = (limits: Limit[]) => limits.map((l) => l.name);
const lastHits = () => m.hit.mock.calls.at(-1)![0] as Hit[];
/** The paced image budget the latest request charged. */
const lastBudget = () => lastHits().find((h) => isBudget(h.limit))!.limit;
/** The image cap reads sent so far, as [sql, params]. */
const capReads = () => m.db.mock.calls.filter(([sql]) => CAP_QUERY.test(sql as string)) as [string, [string[]]][];

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  discoveredAt = new Date(Date.now() - 60_000);
  had = null;
  outcomes = [];
  capRows = [];
  m.hit.mockResolvedValue({ ok: true });
  m.bumpStat.mockResolvedValue(undefined);
  m.getChallenge.mockResolvedValue(null);
  m.paintElement.mockResolvedValue({ bytes: new Uint8Array([1]), ext: "webp", contentType: "image/webp" });
  m.putArt.mockResolvedValue(undefined);
  m.db.mockImplementation(async (sql: string, params: unknown[]) => {
    if (/SELECT e\.id, e\.name/.test(sql)) return [row()];
    if (/SET image_status = 'pending'/.test(sql)) return [{ image_attempts: 1 }];
    if (/image_attempts = image_attempts - 1/.test(sql)) return [];
    if (/SET image_status = \$2, image_key/.test(sql)) {
      outcomes.push([sql, params]);
      return [];
    }
    if (CAP_QUERY.test(sql)) return capRows;
    throw new Error(`unexpected query: ${sql}`);
  });
});

describe("POST /api/image lanes", () => {
  it("paints a just-discovered element from the fresh lane and stamps image_ready_at", async () => {
    expect(await ask()).toMatchObject({ state: "ready", img: expect.stringContaining(`/img/${ELEMENT}/`) });
    const limits = hitLimits();
    expect(names(limits)).toEqual(["image.player.hour", "image.player.day", "image.ip.hour", "image.ip.day", "budget.image"]);
    expect(typeof limits[4]!.allowance).toBe("function"); // the paced daily budget is the only art budget
    expect(m.bumpStat).toHaveBeenCalledWith("art:fresh:started");
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]![0]).toMatch(/image_ready_at = CASE WHEN \$2 = 'ready' THEN now\(\)/);
    expect(m.getChallenge).not.toHaveBeenCalled(); // a fresh discovery needs no challenge lookup
  });

  it("charges the per-player backlog cap for older library tiles", async () => {
    discoveredAt = new Date(Date.now() - FRESH_MS - 1_000);
    await ask();
    expect(names(hitLimits())).toContain(LIMITS.imageBacklogPlayerDay.name);
    expect(m.bumpStat).toHaveBeenCalledWith("art:backlog:started");
  });

  it("treats today's challenge targets as fresh, owned or not", async () => {
    discoveredAt = null;
    m.getChallenge.mockResolvedValue({ day: "2026-11-23", easy_id: ELEMENT, hard_id: "2", expert_id: "3" });
    expect(await ask()).toMatchObject({ state: "ready" });
    expect(names(hitLimits())).not.toContain(LIMITS.imageBacklogPlayerDay.name);
    expect(m.bumpStat).toHaveBeenCalledWith("art:fresh:started");
  });

  it("refuses other players' elements", async () => {
    discoveredAt = null;
    await expect(ask()).rejects.toMatchObject({ status: 403, code: "forbidden" });
    expect(m.hit).not.toHaveBeenCalled();
  });

  it("answers 404 for an element whose name is on NAME_DENY, and paints nothing", async () => {
    const base = m.db.getMockImplementation()!;
    m.db.mockImplementation(async (sql: string, params: unknown[]) => (/SELECT e\.id, e\.name/.test(sql) ? [{ ...row(), name: "Gas Chamber" }] : base(sql, params)));
    await expect(ask()).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(m.hit).not.toHaveBeenCalled();
    expect(m.paintElement).not.toHaveBeenCalled();
  });

  it("defers over-pace art with the lane and reason, and gives the lease back", async () => {
    discoveredAt = new Date(Date.now() - 2 * FRESH_MS);
    m.hit.mockResolvedValue({ ok: false, limit: BUDGETS.image, retryAfterMs: 120_000, paced: true });
    expect(await ask()).toEqual({ state: "deferred", retryAfterMs: 120_000, limited: true, lane: "backlog", reason: "pace" });
    expect(m.db.mock.calls.some(([sql]) => /image_attempts = image_attempts - 1/.test(sql as string))).toBe(true);
    expect(m.bumpStat).toHaveBeenCalledWith("art:backlog:deferred_pace");
    expect(m.paintElement).not.toHaveBeenCalled();
  });

  it("caps a backlog denial's retry hint at 15 minutes, not a fresh one's", async () => {
    const endOfDay = 9 * 3_600_000;
    m.hit.mockResolvedValue({ ok: false, limit: LIMITS.imageBacklogPlayerDay, retryAfterMs: endOfDay });
    discoveredAt = new Date(Date.now() - 2 * FRESH_MS);
    expect(await ask()).toEqual({ state: "deferred", retryAfterMs: BACKLOG_HINT_MAX_MS, limited: true, lane: "backlog", reason: "player" });
    discoveredAt = new Date(Date.now() - 60_000);
    expect(await ask()).toMatchObject({ retryAfterMs: endOfDay, lane: "fresh" });
  });

  it("answers a failed generation with a short retry while attempts remain", async () => {
    m.paintElement.mockRejectedValue(new Error("provider 500"));
    expect(await ask()).toEqual({ state: "pending", retryAfterMs: 5_000 });
    expect(outcomes[0]![1]).toEqual([ELEMENT, "failed", null]);
  });

  it("still stores the art when migration 0008 is missing", async () => {
    m.db.mockImplementation(async (sql: string) => {
      if (/SELECT e\.id, e\.name/.test(sql)) return [row()];
      if (/SET image_status = 'pending'/.test(sql)) return [{ image_attempts: 1 }];
      if (CAP_QUERY.test(sql)) return capRows;
      if (/image_ready_at/.test(sql)) throw Object.assign(new Error('column "image_ready_at" does not exist'), { code: "42703" });
      if (/SET image_status = \$2, image_key/.test(sql)) {
        outcomes.push([sql]);
        return [];
      }
      throw new Error(`unexpected query: ${sql}`);
    });
    expect(await ask()).toMatchObject({ state: "ready" });
    expect(outcomes).toHaveLength(1);
  });
});

describe("POST /api/image fresh lead", () => {
  // Monday 12:00 UTC: 28% of a day's discoveries are made by now.
  const NOW = Date.parse("2026-12-07T12:00:00Z");
  const cap = BUDGETS.image.limit;
  const share = dayTrafficShare(NOW);
  const budgetKey = counterKey(BUDGETS.image, "all", NOW);
  /** What the paced budget of a request allows now, for a player whose counter row reads `count`. */
  const allowance = async (count: string | null) => {
    had = count;
    await ask();
    return allowedAt(lastBudget(), NOW);
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    discoveredAt = new Date(NOW - 60_000);
    // A warm instance: it has read today's image cap (no model calls on the days before, so 2,000).
    await imageCapToday(NOW);
    m.db.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the images the player has had started today from their image.player.day counter, with the element", async () => {
    await ask();
    const [sql, params] = m.db.mock.calls.find(([text]) => /SELECT e\.id, e\.name/.test(text as string))! as [string, unknown[]];
    expect(sql).toMatch(/\(SELECT c\.count FROM \S+\.counters c WHERE c\.key = \$3\) AS had/);
    expect(params).toEqual([ELEMENT, "77", "rl:image.player.day:77:20794"]); // 2026-12-07 is UTC day 20,794
    // It is the row the request then charges for this player.
    const charged = lastHits().find((h) => h.limit === LIMITS.imagePlayerDay)!;
    expect(counterKey(charged.limit, charged.subject, NOW)).toBe(params[2]);
    expect(m.db).toHaveBeenCalledTimes(3); // the element, the lease and the outcome: no extra round trip
  });

  it("allows a player's first image while the day is ahead of pace for a player who has had six", async () => {
    // 900 of the day's 2,000 are used: ahead of the pace line (560), behind a first image's line (1,208).
    const counts = new Map([[budgetKey, 901]]);
    m.hit.mockImplementation(async (hits: Hit[]) => evaluate(hits.filter((h) => isBudget(h.limit)), counts, Date.now()));
    expect(await ask()).toMatchObject({ state: "ready" });
    expect(m.bumpStat).toHaveBeenCalledWith("art:fresh:started");
    had = "6";
    const deferred = await ask();
    expect(deferred).toMatchObject({ state: "deferred", limited: true, lane: "fresh", reason: "pace" });
    // The hint is when the pace line reaches 901 (45.05% of the day's traffic): about 15:16 UTC.
    if (deferred.state !== "deferred") throw new Error("expected a deferral");
    expect(deferred.retryAfterMs / 60_000).toBeCloseTo(196.5, 0);
    expect(m.bumpStat).toHaveBeenCalledWith("art:fresh:deferred_pace");
    expect(m.paintElement).toHaveBeenCalledTimes(1);
    // With the cap itself spent it is the budget for everyone, until the UTC day ends.
    counts.set(budgetKey, cap + 1);
    had = null;
    expect(await ask()).toEqual({ state: "deferred", retryAfterMs: 12 * 3_600_000, limited: true, lane: "fresh", reason: "budget" });
  });

  it("follows the plain pace line from the sixth image on", async () => {
    expect(await allowance("4")).toBeCloseTo(cap * (share + 0.09 * (1 - share)), 6); // the fifth image: still 9% ahead
    expect(await allowance("5")).toBe(cap * share);
    expect(await allowance("6")).toBe(cap * share);
    expect(await allowance("59")).toBe(cap * share);
  });

  it("counts a missing counter row as no image yet", async () => {
    const first = cap * (share + 0.45 * (1 - share));
    expect(await allowance(null)).toBeCloseTo(first, 6);
    expect(await allowance("0")).toBeCloseTo(first, 6);
    expect(await allowance("1")).toBeCloseTo(cap * (share + 0.36 * (1 - share)), 6);
  });

  it("leaves backlog art and the per-player and per-IP charges as they were", async () => {
    discoveredAt = new Date(NOW - 2 * FRESH_MS);
    for (const count of [null, "6"]) expect(await allowance(count)).toBeCloseTo(cap * (share - 0.05), 6);
    expect(names(lastHits().map((h) => h.limit))).toEqual(["image.player.hour", "image.player.day", "image.backlog.player.day", "image.ip.hour", "image.ip.day", "budget.image"]);
    const subjects = lastHits().map((h) => h.subject);
    expect([subjects.slice(0, 3), subjects[3] === subjects[4], subjects[5]]).toEqual([["77", "77", "77"], true, "all"]);
  });
});

describe("POST /api/image under the OpenAI budget", () => {
  // Tuesday 12:00 UTC: 28% of a day's discoveries are made by now. Monday's 90,000 charged model
  // calls and 10,000 second asks leave 1,226 images today.
  const NOW = Date.parse("2026-12-08T12:00:00Z");
  const share = dayTrafficShare(NOW);
  const budgetKey = counterKey(BUDGETS.image, "all", NOW);
  /** The endpoint on a cold instance: its modules evaluated again, with no image cap read yet. */
  const coldEndpoint = async () => {
    vi.resetModules();
    vi.doMock("../ratelimit.ts", async () => ({ ...(await vi.importActual<typeof import("../ratelimit.ts")>("../ratelimit.ts")), hit: m.hit, bumpStat: m.bumpStat }));
    return (await import("./images.ts")).requestImage;
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    discoveredAt = new Date(NOW - 60_000);
    capRows = [
      { key: counterKey(BUDGETS.llm, "all", NOW - DAY), count: "90000" },
      { key: statKey("neh:reask", NOW - DAY), count: "10000" },
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the day's cap once, after the lease and before the charge, and paces against it", async () => {
    const endpoint = await coldEndpoint();
    expect(await ask(endpoint)).toMatchObject({ state: "ready" });
    const kind = (sql: string) => (CAP_QUERY.test(sql) ? "cap" : /SET image_status = 'pending'/.test(sql) ? "lease" : "other");
    expect(m.db.mock.calls.map(([sql]) => kind(sql as string))).toEqual(["other", "lease", "cap", "other"]);
    expect(m.db.mock.invocationCallOrder[2]!).toBeLessThan(m.hit.mock.invocationCallOrder[0]!);
    expect(lastBudget()).toMatchObject({ name: "budget.image", limit: 1_226, windowMs: DAY });
    expect(counterKey(lastBudget(), "all", NOW)).toBe(budgetKey); // the counter key and the window are unchanged
    expect(allowedAt(lastBudget(), NOW)).toBeCloseTo(1_226 * (share + 0.45 * (1 - share)), 6);
    // The day's later generations read nothing: the element, the lease and the outcome.
    m.db.mockClear();
    discoveredAt = new Date(NOW - 2 * FRESH_MS);
    expect(await ask(endpoint)).toMatchObject({ state: "ready" });
    expect(m.db).toHaveBeenCalledTimes(3);
    expect(capReads()).toHaveLength(0);
    expect(lastBudget().limit).toBe(1_226);
    expect(allowedAt(lastBudget(), NOW)).toBeCloseTo(1_226 * (share - 0.05), 6); // backlog art is paced against it too
  });

  it("defers with reason budget once the day's count reaches the reduced cap, and by pace below it", async () => {
    const counts = new Map([[budgetKey, 1_227]]); // post-increment: the 1,227th image of a day capped at 1,226
    m.hit.mockImplementation(async (hits: Hit[]) => evaluate(hits.filter((h) => isBudget(h.limit)), counts, Date.now()));
    // Under the full 2,000 this request would only be over pace. Now it waits for the next UTC day.
    expect(await ask()).toEqual({ state: "deferred", retryAfterMs: 12 * 3_600_000, limited: true, lane: "fresh", reason: "budget" });
    expect(m.bumpStat).toHaveBeenCalledWith("art:fresh:deferred_budget");
    expect(m.db.mock.calls.some(([sql]) => /image_attempts = image_attempts - 1/.test(sql as string))).toBe(true); // the lease is given back
    expect(m.paintElement).not.toHaveBeenCalled();
    // Backlog art too, with its hint capped at 15 minutes.
    discoveredAt = new Date(NOW - 2 * FRESH_MS);
    expect(await ask()).toEqual({ state: "deferred", retryAfterMs: BACKLOG_HINT_MAX_MS, limited: true, lane: "backlog", reason: "budget" });
    // Below the cap a first image is paced on the scaled line: 1,226 × 60.4% = 740.5 at 12:00,
    // and it reaches 800 at about 14:08 UTC.
    discoveredAt = new Date(NOW - 60_000);
    counts.set(budgetKey, 800);
    const paced = await ask();
    expect(paced).toMatchObject({ state: "deferred", limited: true, lane: "fresh", reason: "pace" });
    if (paced.state !== "deferred") throw new Error("expected a deferral");
    expect(paced.retryAfterMs / 60_000).toBeCloseTo(127.8, 0);
    expect(m.bumpStat).toHaveBeenCalledWith("art:fresh:deferred_pace");
    counts.set(budgetKey, 740);
    expect(await ask()).toMatchObject({ state: "ready" });
    // A player with five images started today is on the pace line, 1,226 × 28% = 343.3, which a
    // count is checked against rounded up: the 344th image passes and the 345th waits.
    had = "5";
    counts.set(budgetKey, 345);
    expect(await ask()).toMatchObject({ state: "deferred", reason: "pace" });
    counts.set(budgetKey, 344);
    expect(await ask()).toMatchObject({ state: "ready" });
  });

  it("paints at the full cap when the cap cannot be read", async () => {
    // A cold instance whose first read fails has nothing to fall back on but IMAGE_DAILY_CAP.
    const endpoint = await coldEndpoint();
    const answer = m.db.getMockImplementation()!;
    m.db.mockImplementation(async (sql: string, params: unknown[]) => {
      if (CAP_QUERY.test(sql)) throw new Error("connection refused");
      return answer(sql, params);
    });
    expect(await ask(endpoint)).toMatchObject({ state: "ready" });
    expect(lastBudget().limit).toBe(2_000);
    expect(console.warn).toHaveBeenCalledWith("[ratelimit] image cap read failed", "connection refused");
    expect(m.bumpStat).toHaveBeenCalledWith("art:fresh:started");
  });
});

describe("imageCapToday", () => {
  // Thursday 2026-12-10 is UTC day 20,797.
  const NOW = Date.parse("2026-12-10T09:00:00Z");
  const llmKey = (daysAgo: number) => `rl:budget.llm:all:${20_797 - daysAgo}`;
  const reaskKey = (daysAgo: number) => `stat:neh:reask:${20_797 - daysAgo}`;
  /** A cold instance: the module itself (not the mock above), evaluated again with nothing read yet. */
  let cold: typeof import("../ratelimit.ts");

  beforeEach(async () => {
    vi.resetModules();
    cold = await vi.importActual<typeof import("../ratelimit.ts")>("../ratelimit.ts");
  });

  it("reads the model calls of the 7 days before today in one statement", async () => {
    capRows = [
      { key: llmKey(1), count: "60000" },
      { key: llmKey(3), count: "90000" },
      { key: reaskKey(3), count: "10000" },
      { key: reaskKey(5), count: "99000" },
    ];
    // The busiest day had 90,000 charged calls and 10,000 second asks: 100,000 leave 1,226 images.
    expect(await cold.imageCapToday(NOW)).toBe(1_226);
    expect(m.db).toHaveBeenCalledTimes(1);
    const [sql, params] = m.db.mock.calls[0]! as [string, [string[]]];
    expect(sql).toBe("SELECT key, count FROM alchemy.counters WHERE key = ANY($1::STRING[])");
    expect(params).toEqual([[1, 2, 3, 4, 5, 6, 7].flatMap((daysAgo) => [llmKey(daysAgo), reaskKey(daysAgo)])]);
    expect([params[0][0], params[0].at(-1)]).toEqual(["rl:budget.llm:all:20796", "stat:neh:reask:20790"]);
    // They are the rows a new recipe charges and a second ask counts on those days, never today's.
    expect(params[0]).toContain(counterKey(BUDGETS.llm, "all", NOW - DAY));
    expect(params[0]).toContain(statKey("neh:reask", NOW - 7 * DAY));
    expect(params[0]).not.toContain(counterKey(BUDGETS.llm, "all", NOW));
    expect(params[0]).not.toContain(counterKey(BUDGETS.llm, "all", NOW - 8 * DAY));
  });

  it("takes the busiest day, each with its charged calls plus its second asks", async () => {
    const capWith = async (rows: typeof capRows) => {
      vi.resetModules();
      capRows = rows;
      return (await vi.importActual<typeof import("../ratelimit.ts")>("../ratelimit.ts")).imageCapToday(NOW);
    };
    expect(await capWith([])).toBe(2_000); // no rows: no model calls
    expect(await capWith([{ key: llmKey(7), count: "57492" }])).toBe(2_000);
    expect(await capWith([{ key: llmKey(2), count: "75000" }, { key: llmKey(6), count: "60000" }])).toBe(1_698);
    expect(await capWith([{ key: llmKey(2), count: "60000" }, { key: reaskKey(2), count: "15000" }])).toBe(1_698);
    expect(await capWith([{ key: reaskKey(4), count: "100000" }])).toBe(1_226); // a day with second asks only
    // Days are not added up: 60,000 and 60,000 are a busiest day of 60,000.
    expect(await capWith([{ key: llmKey(1), count: "60000" }, { key: llmKey(2), count: "60000" }])).toBe(1_981);
    expect(await capWith([{ key: llmKey(1), count: "500000" }])).toBe(500);
  });

  it("keeps the answer for the UTC day and reads again on the next", async () => {
    capRows = [{ key: llmKey(1), count: "75000" }];
    expect(await cold.imageCapToday(NOW)).toBe(1_698);
    capRows = [{ key: llmKey(1), count: "100000" }]; // not seen again today
    expect(await cold.imageCapToday(NOW + 60_000)).toBe(1_698);
    expect(await cold.imageCapToday(Date.parse("2026-12-10T00:00:00Z"))).toBe(1_698);
    expect(await cold.imageCapToday(Date.parse("2026-12-10T23:59:59.999Z"))).toBe(1_698);
    expect(capReads()).toHaveLength(1);
    // 00:00 UTC starts a new day: its 7 days end with the one that just finished.
    const next = Date.parse("2026-12-11T00:00:00Z");
    capRows = [{ key: "rl:budget.llm:all:20797", count: "100000" }];
    expect(await cold.imageCapToday(next)).toBe(1_226);
    expect(capReads()).toHaveLength(2);
    expect(capReads()[1]![1][0].slice(0, 2)).toEqual(["rl:budget.llm:all:20797", "stat:neh:reask:20797"]);
    expect(await cold.imageCapToday(next + 3_600_000)).toBe(1_226);
    expect(capReads()).toHaveLength(2);
  });

  it("follows the settings without another read", async () => {
    capRows = [{ key: llmKey(1), count: "100000" }];
    expect(await cold.imageCapToday(NOW)).toBe(1_226);
    process.env.IMAGE_DAILY_CAP = "1000";
    try {
      expect(await cold.imageCapToday(NOW)).toBe(1_000);
    } finally {
      delete process.env.IMAGE_DAILY_CAP;
    }
    expect(capReads()).toHaveLength(1);
  });

  it("falls back and never throws when the read fails", async () => {
    m.db.mockRejectedValue(new Error("connection refused"));
    // Nothing read yet: IMAGE_DAILY_CAP.
    await expect(cold.imageCapToday(NOW)).resolves.toBe(2_000);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith("[ratelimit] image cap read failed", "connection refused");
    // A failure is not kept: the next call reads again.
    m.db.mockResolvedValue([{ key: llmKey(1), count: "75000" }]);
    expect(await cold.imageCapToday(NOW)).toBe(1_698);
    // The next day's read fails: the last answer stands, with one warning for each failed read.
    m.db.mockRejectedValue(new Error("statement timeout"));
    await expect(cold.imageCapToday(NOW + DAY)).resolves.toBe(1_698);
    await expect(cold.imageCapToday(NOW + DAY)).resolves.toBe(1_698);
    expect(m.db).toHaveBeenCalledTimes(4);
    expect(console.warn).toHaveBeenCalledTimes(3);
    // Once a read works again the day has its own cap.
    m.db.mockResolvedValue([]);
    expect(await cold.imageCapToday(NOW + DAY)).toBe(2_000);
  });
});

describe("deferReason", () => {
  it("names the limit family", () => {
    const deny = (limit: Limit, paced?: true) => ({ ok: false as const, limit, retryAfterMs: 1, ...(paced ? { paced } : {}) });
    expect(deferReason(deny(BUDGETS.image, true))).toBe("pace");
    expect(deferReason(deny(BUDGETS.image))).toBe("budget");
    expect(deferReason(deny(LIMITS.imagePlayerHour))).toBe("player");
    expect(deferReason(deny(LIMITS.imageBacklogPlayerDay))).toBe("player");
    expect(deferReason(deny(LIMITS.imageIpDay))).toBe("ip");
  });
});
