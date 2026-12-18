import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUDGETS,
  FALLBACK_CALL_WEIGHT,
  FALLBACK_COUNTED_FROM,
  LIMITS,
  allowedAt,
  bumpStat,
  counterKey,
  dayTrafficShare,
  enforce,
  evaluate,
  hit,
  imageBudget,
  imageCapFor,
  statKey,
  windowOf,
  type Limit,
} from "./ratelimit.ts";

// An in-memory counters table behind the statements hit() and bumpStat() send: the multi-row
// upsert (keys, costs, expiries), the refund UPDATE (keys, costs) and the single-row stat upsert.
// It also answers the one read imageCapToday() sends (keys), with the rows that exist.
const db = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  expires: new Map<string, string>(),
  /** Keys of each charging upsert, in order. */
  statements: [] as string[][],
  refunds: [] as string[][],
  /** Keys of each image cap read, in order. */
  reads: [] as string[][],
  /** While set, an image cap read fails with this message. */
  readError: null as string | null,
}));
vi.mock("./db.ts", () => ({
  t: (name: string) => `test.${name}`,
  q: async (sql: string, params: unknown[]) => {
    if (/^SELECT key, count FROM /.test(sql)) {
      const [keys] = params as [string[]];
      db.reads.push(keys);
      if (db.readError) throw new Error(db.readError);
      return keys.filter((key) => db.counts.has(key)).map((key) => ({ key, count: String(db.counts.get(key)) }));
    }
    if (/^\s*UPDATE/.test(sql)) {
      const [keys, costs] = params as [string[], number[]];
      db.refunds.push(keys);
      keys.forEach((k, i) => db.counts.has(k) && db.counts.set(k, db.counts.get(k)! - costs[i]!));
      return [];
    }
    if (/VALUES \(\$1, \$2, \$3\)/.test(sql)) {
      const [key, n, expiresAt] = params as [string, number, string];
      db.counts.set(key, (db.counts.get(key) ?? 0) + n);
      db.expires.set(key, expiresAt);
      return [];
    }
    const [keys, costs, expiries] = params as [string[], number[], string[]];
    db.statements.push(keys);
    // ON CONFLICT keeps the stored expiry unless the statement moves it (to the later of the two).
    const extends_ = /expires_at = greatest\(c\.expires_at, excluded\.expires_at\)/.test(sql);
    return keys.map((key, i) => {
      const prev = db.expires.get(key);
      db.counts.set(key, (db.counts.get(key) ?? 0) + costs[i]!);
      if (prev === undefined) db.expires.set(key, expiries[i]!);
      else if (extends_ && Date.parse(expiries[i]!) > Date.parse(prev)) db.expires.set(key, expiries[i]!);
      return { key, count: String(db.counts.get(key)) };
    });
  },
}));

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const lim = (limit: number, windowMs = MIN): Limit => ({ name: "t", limit, windowMs });
const stat = (name: string, nowMs: number) => db.counts.get(`stat:${name}:${Math.floor(nowMs / DAY)}`) ?? 0;

beforeEach(() => {
  db.counts.clear();
  db.expires.clear();
  db.statements.length = 0;
  db.refunds.length = 0;
  db.reads.length = 0;
  db.readError = null;
  delete process.env.IMAGE_DAILY_CAP;
  delete process.env.OPENAI_DAILY_USD;
});

describe("fixed windows", () => {
  it("aligns windows to the epoch", () => {
    expect(windowOf(0, MIN)).toEqual({ index: 0, startsAt: 0, endsAt: MIN });
    expect(windowOf(MIN - 1, MIN).index).toBe(0);
    expect(windowOf(MIN, MIN).index).toBe(1);
    // Daily windows are UTC days.
    const t = Date.parse("2026-11-06T23:59:59Z");
    expect(new Date(windowOf(t, DAY).startsAt).toISOString()).toBe("2026-11-06T00:00:00.000Z");
    expect(new Date(windowOf(t, DAY).endsAt).toISOString()).toBe("2026-11-07T00:00:00.000Z");
  });

  it("changes keys per window and per subject", () => {
    const l = lim(5);
    expect(counterKey(l, "p1", 10)).toBe(counterKey(l, "p1", MIN - 1));
    expect(counterKey(l, "p1", 10)).not.toBe(counterKey(l, "p1", MIN));
    expect(counterKey(l, "p1", 10)).not.toBe(counterKey(l, "p2", 10));
  });

  it("allows up to the limit and reports time to reset", () => {
    const l = lim(3);
    const now = 5 * MIN + 15_000;
    const key = counterKey(l, "s", now);
    expect(evaluate([{ limit: l, subject: "s" }], new Map([[key, 3]]), now)).toEqual({ ok: true });
    expect(evaluate([{ limit: l, subject: "s" }], new Map([[key, 4]]), now)).toEqual({
      ok: false,
      limit: l,
      retryAfterMs: 45_000,
    });
  });

  it("reports the longest wait among violated limits", () => {
    const short = { name: "a", limit: 1, windowMs: MIN };
    const long = { name: "b", limit: 1, windowMs: 60 * MIN };
    const now = 30_000;
    const counts = new Map([
      [counterKey(short, "s", now), 2],
      [counterKey(long, "s", now), 2],
    ]);
    const r = evaluate([{ limit: short, subject: "s" }, { limit: long, subject: "s" }], counts, now);
    expect(r).toMatchObject({ ok: false, limit: long, retryAfterMs: 60 * MIN - 30_000 });
  });

  it("never asks to retry in under a second", () => {
    const l = lim(0);
    const now = MIN - 1;
    const r = evaluate([{ limit: l, subject: "s" }], new Map([[counterKey(l, "s", now), 1]]), now);
    expect(r).toMatchObject({ ok: false, retryAfterMs: 1_000 });
  });

  it("has unique rule names", () => {
    const names = Object.values(LIMITS).map((l) => l.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("hit", () => {
  const now = Date.parse("2026-11-07T12:00:00Z");
  const player = { limit: { name: "p", limit: 2, windowMs: MIN }, subject: "p1" };
  const playerHour = { limit: { name: "p.hour", limit: 100, windowMs: HOUR }, subject: "p1" };
  const budget = { limit: { name: "budget.x", limit: 100, windowMs: DAY }, subject: "all" };
  const count = (h: { limit: Limit; subject: string }) => db.counts.get(counterKey(h.limit, h.subject, now)) ?? 0;

  it("charges a global budget only after the per-subject limits pass", async () => {
    expect(await hit([player, budget], now)).toEqual({ ok: true });
    expect(await hit([player, budget], now)).toEqual({ ok: true });
    expect(count(budget)).toBe(2);
    // Over the per-player limit: rejected, and the budget is untouched (however often it repeats).
    for (let i = 0; i < 5; i++) expect(await hit([player, budget], now)).toMatchObject({ ok: false, limit: player.limit });
    expect(count(budget)).toBe(2);
    expect(count(player)).toBe(7); // the violated rule keeps every attempt: hammering stays limited
  });

  it("refunds the other local limits when one is violated, so a minute throttle never becomes an hour lock", async () => {
    await hit([player, playerHour], now);
    await hit([player, playerHour], now);
    for (let i = 0; i < 10; i++) expect(await hit([player, playerHour], now)).toMatchObject({ ok: false, limit: player.limit });
    expect(count(player)).toBe(12);
    expect(count(playerHour)).toBe(2);
    expect(db.refunds).toHaveLength(10);
    expect(db.refunds[0]).toEqual([counterKey(playerHour.limit, "p1", now)]);
  });

  it("refunds every counter of a request a global budget rejects", async () => {
    const tight = { limit: { ...budget.limit, limit: 1 }, subject: "all" };
    expect(await hit([player, playerHour, tight], now)).toEqual({ ok: true });
    const other = [
      { ...player, subject: "p2" },
      { ...playerHour, subject: "p2" },
    ];
    expect(await hit([...other, tight], now)).toMatchObject({ ok: false, limit: tight.limit });
    expect(count(tight)).toBe(1);
    expect(other.map(count)).toEqual([0, 0]); // per-player caps count only served requests
  });

  it("refunds weighted costs", async () => {
    const items = { limit: { name: "items", limit: 1_000, windowMs: HOUR }, subject: "p1" };
    const jev = { limit: { name: "budget.j", limit: 2_500, windowMs: DAY }, subject: "all" };
    expect(await hit([{ ...items, cost: 900 }, { ...jev, cost: 900 }], now)).toEqual({ ok: true });
    expect(await hit([{ ...items, subject: "p2", cost: 900 }, { ...jev, cost: 900 }], now)).toEqual({ ok: true });
    expect(await hit([{ ...items, subject: "p3", cost: 900 }, { ...jev, cost: 900 }], now)).toMatchObject({ ok: false, limit: jev.limit });
    expect(count(jev)).toBe(1_800);
    expect(count({ ...items, subject: "p3" })).toBe(0);
  });

  it("uses one statement unless budgets and local limits are mixed", async () => {
    await hit([player], now);
    await hit([budget], now);
    expect(db.statements).toHaveLength(2);
    await hit([player, budget], now);
    expect(db.statements.slice(2)).toEqual([[counterKey(player.limit, "p1", now)], [counterKey(budget.limit, "all", now)]]);
    expect(db.refunds).toHaveLength(0); // refunds only on the denial path
  });

  it("reports an exhausted budget", async () => {
    const tight = { limit: { ...budget.limit, limit: 1 }, subject: "all" };
    await hit([player, tight], now);
    expect(await hit([{ ...player, subject: "p2" }, tight], now)).toMatchObject({ ok: false, limit: tight.limit });
  });

  it("counts every denial under its rule's daily stat", async () => {
    const tight = { limit: { ...budget.limit, name: "budget.tight", limit: 1 }, subject: "all" };
    await hit([player, tight], now);
    await hit([{ ...player, subject: "p2" }, tight], now); // budget denial
    await hit([player], now);
    await hit([player], now); // local denial
    expect(stat("denied:budget.tight", now)).toBe(1);
    expect(stat("denied:p", now)).toBe(1);
  });

  it("keeps global budget rows 90 days past their window, local rows a minute", async () => {
    await hit([player, budget], now);
    expect(db.expires.get(counterKey(budget.limit, "all", now))).toBe(new Date(windowOf(now, DAY).endsAt + 90 * DAY).toISOString());
    expect(db.expires.get(counterKey(player.limit, "p1", now))).toBe(new Date(windowOf(now, MIN).endsAt + MIN).toISOString());
  });

  it("gives a budget row written before the 90-day history its history expiry on the next charge", async () => {
    const key = counterKey(budget.limit, "all", now);
    const { endsAt } = windowOf(now, DAY);
    db.counts.set(key, 40);
    db.expires.set(key, new Date(endsAt + MIN).toISOString()); // the old "window end + 1 min"
    await hit([player, budget], now);
    expect(db.counts.get(key)).toBe(41);
    expect(db.expires.get(key)).toBe(new Date(endsAt + 90 * DAY).toISOString());
    // Never moved earlier.
    db.expires.set(key, new Date(endsAt + 100 * DAY).toISOString());
    await hit([{ ...player, subject: "p2" }, budget], now);
    expect(db.expires.get(key)).toBe(new Date(endsAt + 100 * DAY).toISOString());
  });

  it("treats every BUDGETS entry as a global budget", () => {
    for (const b of [BUDGETS.llm, BUDGETS.image, BUDGETS.players, BUDGETS.jev, imageBudget("fresh")]) {
      expect(b.name).toMatch(/^budget\./);
    }
    for (const l of Object.values(LIMITS)) expect(l.name).not.toMatch(/^budget\./);
  });

  it("charges weighted sort costs, and the Jev budget only after the sort item limits pass", async () => {
    const cost = 1_500;
    const sortHits = [
      { limit: LIMITS.sortItemsPlayerHour, subject: "p9", cost },
      { limit: LIMITS.sortItemsIpDay, subject: "ip9", cost },
      { limit: BUDGETS.jev, subject: "all", cost },
    ];
    expect(await hit(sortHits, now)).toEqual({ ok: true });
    expect(db.counts.get(counterKey(BUDGETS.jev, "all", now))).toBe(cost);
    // 50,000 / 1,500 → the 34th request breaks the hourly item limit and must not reach the budget.
    for (let i = 1; i < 33; i++) await hit(sortHits, now);
    expect(await hit(sortHits, now)).toMatchObject({ ok: false, limit: LIMITS.sortItemsPlayerHour });
    expect(db.counts.get(counterKey(BUDGETS.jev, "all", now))).toBe(33 * cost);
    expect(db.counts.get(counterKey(LIMITS.sortItemsIpDay, "ip9", now))).toBe(33 * cost); // refunded
    expect(BUDGETS.jev).toMatchObject({ limit: 2_500_000, windowMs: 86_400_000 });
  });

  it("enforce names the tripped rule", async () => {
    await enforce([player], now);
    await enforce([player], now);
    await expect(enforce([player], now)).rejects.toMatchObject({ status: 429, extra: { limit: "p" } });
    const tight = { limit: { ...budget.limit, limit: 0 }, subject: "all" };
    await expect(enforce([tight], now)).rejects.toMatchObject({ status: 503, code: "budget_exhausted", extra: { limit: "budget.x" } });
  });
});

describe("lab key limits", () => {
  const now = Date.parse("2026-12-07T14:00:00Z");

  it("lets a whole class type its keys from one address, and stops the 151st try of the hour", async () => {
    expect(LIMITS.labKeyRedeemIp).toEqual({ name: "labkey.redeem.ip", limit: 150, windowMs: HOUR });
    const tries = { limit: LIMITS.labKeyRedeemIp, subject: "school" };
    for (let i = 0; i < 150; i++) expect(await hit([tries], now)).toEqual({ ok: true });
    expect(await hit([tries], now)).toEqual({ ok: false, limit: LIMITS.labKeyRedeemIp, retryAfterMs: HOUR });
    await expect(enforce([tries], now)).rejects.toMatchObject({ status: 429, extra: { limit: "labkey.redeem.ip" } });
    // Another address is not affected, and the next hour starts fresh.
    expect(await hit([{ ...tries, subject: "home" }], now)).toEqual({ ok: true });
    expect(await hit([tries], now + HOUR)).toEqual({ ok: true });
    expect(stat("denied:labkey.redeem.ip", now)).toBe(2);
  });

  it("limits showing a key per player, like transfer codes", async () => {
    expect(LIMITS.labKeyPlayer).toEqual({ name: "labkey.player", limit: LIMITS.transferPlayer.limit, windowMs: LIMITS.transferPlayer.windowMs });
    const show = { limit: LIMITS.labKeyPlayer, subject: "p1" };
    for (let i = 0; i < 30; i++) expect(await hit([show], now)).toEqual({ ok: true });
    expect(await hit([show], now)).toMatchObject({ ok: false, limit: LIMITS.labKeyPlayer });
    expect(await hit([{ ...show, subject: "p2" }], now)).toEqual({ ok: true });
  });
});

describe("the Night Jar's limit", () => {
  const now = Date.parse("2026-12-16T18:00:00Z");

  it("allows 20 jar actions an hour per player, and stops the 21st", async () => {
    expect(LIMITS.jarPlayer).toEqual({ name: "jar.player", limit: 20, windowMs: HOUR });
    const action = { limit: LIMITS.jarPlayer, subject: "p1" };
    for (let i = 0; i < 20; i++) expect(await hit([action], now)).toEqual({ ok: true });
    expect(await hit([action], now)).toMatchObject({ ok: false, limit: LIMITS.jarPlayer });
    await expect(enforce([action], now)).rejects.toMatchObject({ status: 429, code: "rate_limited", extra: { limit: "jar.player" } });
    // Another player is not affected, and the next hour starts fresh.
    expect(await hit([{ ...action, subject: "p2" }], now)).toEqual({ ok: true });
    expect(await hit([action], now + HOUR)).toEqual({ ok: true });
    expect(stat("denied:jar.player", now)).toBe(2);
  });

  it("is a limit of its own: it shares no counter with combining or the model", () => {
    const key = counterKey(LIMITS.jarPlayer, "p1", now);
    expect(key).toBe(`rl:jar.player:p1:${Math.floor(now / HOUR)}`);
    for (const [name, limit] of Object.entries(LIMITS)) {
      if (name !== "jarPlayer") expect(counterKey(limit, "p1", now), name).not.toBe(key);
    }
  });
});

describe("bumpStat", () => {
  it("adds to a per-UTC-day key kept 90 days", async () => {
    const now = Date.parse("2026-11-22T20:00:00Z");
    await bumpStat("fizzle:validation", 1, now);
    await bumpStat("fizzle:validation", 2, now);
    const key = `stat:fizzle:validation:${Math.floor(now / DAY)}`;
    expect(db.counts.get(key)).toBe(3);
    expect(db.expires.get(key)).toBe("2027-02-21T00:00:00.000Z");
    // statKey names the same row, for readers of a stat (imageCapToday).
    expect(statKey("fizzle:validation", now)).toBe(key);
    expect(statKey("neh:reask", now - DAY)).toBe(`stat:neh:reask:${Math.floor(now / DAY) - 1}`);
  });

  it("keeps the Night Jar's four stats under their own keys", async () => {
    const now = Date.parse("2026-12-16T18:00:00Z");
    for (const name of ["jar:set", "jar:opened", "jar:refused", "jar:short", "jar:set"]) await bumpStat(name, 1, now);
    expect([stat("jar:set", now), stat("jar:opened", now), stat("jar:refused", now), stat("jar:short", now)]).toEqual([2, 1, 1, 1]);
    expect(statKey("jar:set", now)).toBe(`stat:jar:set:${Math.floor(now / DAY)}`);
  });
});

describe("the day's image cap", () => {
  it("gives images what the busiest day's model calls leave of the OpenAI budget", () => {
    expect(imageCapFor(0)).toBe(2_000);
    expect(imageCapFor(57_492)).toBe(2_000); // the busiest day so far leaves 2,028
    expect(imageCapFor(59_000)).toBe(2_000); // $5.90 of calls leave exactly $10.60, not 1,999.99…
    expect(imageCapFor(59_001)).toBe(1_999);
    expect(imageCapFor(75_000)).toBe(1_698); // $9.00 / $0.0053
    expect(imageCapFor(100_000)).toBe(1_226); // $6.50 / $0.0053
    expect(imageCapFor(138_447)).toBe(501);
    for (const calls of [138_448, 138_500, 138_501, 165_000, 200_000, 1e9]) expect(imageCapFor(calls)).toBe(500);
  });

  it("is never above the cap or below the floor, and only falls as calls grow", () => {
    let prev = 2_000;
    for (let calls = -1_000; calls <= 300_000; calls += 53) {
      const cap = imageCapFor(calls);
      expect(Number.isInteger(cap)).toBe(true);
      expect(cap).toBeGreaterThanOrEqual(500);
      expect(cap).toBeLessThanOrEqual(prev);
      prev = cap;
    }
    expect(imageCapFor(-5)).toBe(2_000);
    expect(imageCapFor(74_999.5)).toBe(1_698);
  });

  it("gives the cap for a count that is not a finite number", () => {
    for (const calls of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) expect(imageCapFor(calls)).toBe(2_000);
    expect(imageCapFor(Number.NaN, 1_450)).toBe(1_450);
  });

  it("follows IMAGE_DAILY_CAP and OPENAI_DAILY_USD, read lazily", () => {
    process.env.IMAGE_DAILY_CAP = "1450";
    expect([0, 75_000, 100_000].map((calls) => imageCapFor(calls))).toEqual([1_450, 1_450, 1_226]);
    // The floor never lifts a day above IMAGE_DAILY_CAP.
    process.env.IMAGE_DAILY_CAP = "300";
    expect([0, 200_000].map((calls) => imageCapFor(calls))).toEqual([300, 300]);
    delete process.env.IMAGE_DAILY_CAP;
    process.env.OPENAI_DAILY_USD = "20";
    expect([75_000, 100_000, 200_000].map((calls) => imageCapFor(calls))).toEqual([2_000, 1_886, 500]);
    process.env.OPENAI_DAILY_USD = "12.5";
    expect(imageCapFor(57_492)).toBe(1_273);
    // Not a positive, finite number: the default, $16.50.
    for (const bad of ["", "0", "-5", "abc", "Infinity", "16,5"]) {
      process.env.OPENAI_DAILY_USD = bad;
      expect(imageCapFor(100_000)).toBe(1_226);
    }
    // A caller with its own settings (the check-in) passes them.
    expect(imageCapFor(12_000, 2_000, 8)).toBe(1_283);
    expect(imageCapFor(12_000, 1_000, 8)).toBe(1_000);
  });
});

describe("the day's image cap pays for fallback calls", () => {
  // Thursday 2026-12-24: the 7 days before it, 12-17 to 12-23, all count their fallback calls.
  const NOW = Date.parse("2026-12-24T09:00:00Z");
  /** A moment in the UTC day `ymd`. */
  const on = (ymd: string) => Date.parse(`${ymd}T15:00:00Z`);
  /** Set rows of one UTC day: charged calls (budget.llm), second asks and the two fallback stats. */
  const day = (ymd: string, rows: { llm?: number; reask?: number; hedged?: number; retried?: number }) => {
    if (rows.llm !== undefined) db.counts.set(counterKey(BUDGETS.llm, "all", on(ymd)), rows.llm);
    if (rows.reask !== undefined) db.counts.set(statKey("neh:reask", on(ymd)), rows.reask);
    if (rows.hedged !== undefined) db.counts.set(statKey("llm:hedged", on(ymd)), rows.hedged);
    if (rows.retried !== undefined) db.counts.set(statKey("llm:retried", on(ymd)), rows.retried);
  };
  /** A cold instance: the module evaluated again, with no cap read yet. */
  const cold = async () => {
    vi.resetModules();
    return import("./ratelimit.ts");
  };
  /** The cap of the day of `nowMs` as a cold instance works it out from the table. */
  const capAt = async (nowMs = NOW) => (await cold()).imageCapToday(nowMs);

  it("is lower by what a prior day's fallback calls cost", async () => {
    day("2026-12-23", { llm: 70_000 });
    expect(await capAt()).toBe(1_792); // no fallback calls: $7.00 of calls leave $9.50
    // The ceiling's 12,000 fallback calls on that day are 60,000 more calls: $13.00 leave $3.50.
    day("2026-12-23", { hedged: 8_000, retried: 4_000 });
    expect(await capAt()).toBe(660);
    expect(imageCapFor(70_000 + 5 * 12_000)).toBe(660); // still above the floor of 500
    // The same day with its fallback calls gone again is back at the first cap.
    day("2026-12-23", { hedged: 0, retried: 0 });
    expect(await capAt()).toBe(1_792);
  });

  it("counts a fallback call as five model calls, hedged and retried alike", async () => {
    expect(FALLBACK_CALL_WEIGHT).toBe(5);
    // 50,000 calls and 5,000 fallback calls are 75,000 (at 4 each: 1,792 images; at 6 each: 1,603).
    for (const fallback of [{ hedged: 5_000 }, { retried: 5_000 }, { hedged: 2_000, retried: 3_000 }]) {
      db.counts.clear();
      day("2026-12-20", { llm: 50_000, ...fallback });
      expect(await capAt(), JSON.stringify(fallback)).toBe(1_698);
    }
    // To the image: one image is 53 main calls, and 1,999 images are left up to 59,053 calls.
    db.counts.clear();
    day("2026-12-20", { llm: 59_048, hedged: 1 });
    expect(await capAt()).toBe(1_999); // 59,048 + 5
    day("2026-12-20", { llm: 59_049 });
    expect(await capAt()).toBe(1_998); // 59,049 + 5
    day("2026-12-20", { llm: 59_043, hedged: 1, retried: 1 });
    expect(await capAt()).toBe(1_999); // 59,043 + 10
    day("2026-12-20", { llm: 59_044 });
    expect(await capAt()).toBe(1_998);
  });

  it("adds them to the day's charged calls and second asks", async () => {
    day("2026-12-19", { llm: 60_000, reask: 5_000, hedged: 1_500, retried: 500 });
    expect(await capAt()).toBe(1_698); // 60,000 + 5,000 + 5 × 2,000 = 75,000
  });

  it("reads a row that does not exist as 0", async () => {
    expect(await capAt()).toBe(2_000); // no rows at all
    day("2026-12-19", { llm: 75_000 }); // a day with no stat rows
    expect(await capAt()).toBe(1_698);
    db.counts.clear();
    day("2026-12-19", { llm: 60_000, hedged: 3_000 }); // no second asks, nothing retried
    expect(await capAt()).toBe(1_698);
    db.counts.clear();
    day("2026-12-19", { retried: 20_000 }); // fallback calls and no other row: 100,000 calls
    expect(await capAt()).toBe(1_226);
  });

  it("takes the busiest day after the fallback calls are weighted", async () => {
    day("2026-12-18", { llm: 80_000 });
    day("2026-12-21", { llm: 60_000, reask: 2_000, hedged: 5_000, retried: 600 });
    // By the calls counted one for one 12-18 is the busiest day (80,000: 1,603 images). With
    // its fallback calls 12-21 is: 62,000 + 5 × 5,600 = 90,000.
    expect(await capAt()).toBe(1_415);
    // With fewer of them 12-21 comes to 62,000 + 5 × 2,600 = 75,000 and 12-18 is the busiest
    // again: days are not added up.
    day("2026-12-21", { hedged: 2_000 });
    expect(await capAt()).toBe(1_603);
  });

  it("adds nothing for a day before 2026-12-16, whatever its hedged and retried stats", async () => {
    expect(FALLBACK_COUNTED_FROM).toBe("2026-12-16");
    // Thursday 2026-12-17: of the 7 days before it only 12-16 counts its fallback calls.
    const thursday = Date.parse("2026-12-17T09:00:00Z");
    day("2026-12-15", { llm: 60_000, hedged: 6_000, retried: 2_000 }); // identical main-model calls then
    day("2026-12-10", { llm: 40_000, retried: 30_000 });
    expect(await capAt(thursday)).toBe(1_981); // 60,000 calls, as before this arithmetic
    day("2026-12-16", { llm: 50_000, hedged: 2_500, retried: 500 });
    expect(await capAt(thursday)).toBe(1_886); // 50,000 + 5 × 3,000 = 65,000
    // The two stats of the earlier days are not even read.
    expect(db.reads.at(-1)!.filter((key) => key.startsWith("stat:llm:"))).toEqual([
      statKey("llm:hedged", on("2026-12-16")),
      statKey("llm:retried", on("2026-12-16")),
    ]);
  });

  it("starts with 2026-12-16 at 00:00 UTC", async () => {
    day("2026-12-15", { llm: 50_000, hedged: 5_000 });
    // In the last millisecond of 12-16 yesterday is 12-15, which is not counted.
    expect(await capAt(Date.parse("2026-12-16T23:59:59.999Z"))).toBe(2_000);
    // A week of days before 12-16 is read as it always was: 7 counters and 7 second-ask stats.
    const index = Math.floor(Date.parse("2026-12-16T00:00:00Z") / DAY);
    expect(db.reads).toEqual([[1, 2, 3, 4, 5, 6, 7].flatMap((ago) => [`rl:budget.llm:all:${index - ago}`, `stat:neh:reask:${index - ago}`])]);
    // From 00:00 UTC of 12-17 yesterday is 12-16, the first day that is.
    day("2026-12-16", { llm: 50_000, hedged: 5_000 });
    expect(await capAt(Date.parse("2026-12-17T00:00:00.000Z"))).toBe(1_698);
  });

  it("reads the four rows of each prior day in one statement, once a UTC day", async () => {
    const { imageCapToday } = await cold();
    day("2026-12-23", { llm: 60_000, hedged: 3_000 });
    expect(await imageCapToday(NOW)).toBe(1_698);
    const index = Math.floor(NOW / DAY);
    const rows = ["rl:budget.llm:all", "stat:neh:reask", "stat:llm:hedged", "stat:llm:retried"];
    expect(db.reads).toEqual([[1, 2, 3, 4, 5, 6, 7].flatMap((ago) => rows.map((row) => `${row}:${index - ago}`))]);
    // Fallback calls counted later for that day are not seen until the next UTC day's read.
    day("2026-12-23", { hedged: 8_000 });
    expect(await imageCapToday(NOW + HOUR)).toBe(1_698);
    expect(db.reads).toHaveLength(1);
    // The next day reads again: its 7 days end with the one that just finished, and its own rows are not read.
    day("2026-12-24", { llm: 70_000, retried: 12_000 });
    day("2026-12-25", { llm: 150_000, hedged: 12_000 });
    expect(await imageCapToday(NOW + DAY)).toBe(660);
    expect(db.reads).toHaveLength(2);
    expect(db.reads[1]).toHaveLength(28);
    expect(db.reads[1]!.slice(0, 4)).toEqual(rows.map((row) => `${row}:${index}`));
    expect(db.reads[1]).not.toContain(statKey("llm:hedged", NOW + DAY));
  });

  it("answers from the last read, fallback calls included, when a read fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { imageCapToday } = await cold();
      db.readError = "statement timeout";
      expect(await imageCapToday(NOW)).toBe(2_000); // nothing read yet: IMAGE_DAILY_CAP
      db.readError = null;
      day("2026-12-23", { llm: 70_000, hedged: 12_000 });
      expect(await imageCapToday(NOW)).toBe(660); // a failure is not kept
      db.readError = "statement timeout";
      expect(await imageCapToday(NOW + DAY)).toBe(660);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenLastCalledWith("[ratelimit] image cap read failed", "statement timeout");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("art pacing", () => {
  const at = (iso: string) => Date.parse(iso);
  /** Fresh art for a player's first image of the day (none started yet) and for their sixth. */
  const first = imageBudget("fresh", 0);
  const sixth = imageBudget("fresh", 5);
  const backlog = imageBudget("backlog");
  const midnight = at("2026-11-23T00:00:00Z");
  const noon = at("2026-11-23T12:00:00Z");

  it("shares the un-paced budget's counter across both lanes, whatever the player has had", () => {
    const now = at("2026-11-23T15:00:00Z");
    for (const paced of [first, sixth, backlog]) expect(counterKey(paced, "all", now)).toBe(counterKey(BUDGETS.image, "all", now));
  });

  it("weights the daily allowance by when players discover things", () => {
    expect(dayTrafficShare(midnight)).toBe(0);
    expect(dayTrafficShare(at("2026-11-23T01:00:00Z"))).toBeCloseTo(0.03, 6);
    expect(dayTrafficShare(at("2026-11-23T00:30:00Z"))).toBeCloseTo(0.015, 6); // linear within the hour
    expect(dayTrafficShare(noon)).toBeCloseTo(0.28, 6);
    expect(dayTrafficShare(at("2026-11-23T21:00:00Z"))).toBeCloseTo(0.911, 6);
    expect(dayTrafficShare(at("2026-11-23T23:59:59.999Z"))).toBeCloseTo(1, 4);
    // A player's first image starts the day 45% of the cap ahead: 2,000 × (28% + 45% × 72%) by
    // 12:00 UTC; their sixth is on the pace line, 2,000 × 28%; backlog is 5% behind it.
    expect(allowedAt(first, midnight)).toBeCloseTo(900, 6);
    expect(allowedAt(first, noon)).toBeCloseTo(1_208, 6);
    expect(allowedAt(sixth, noon)).toBeCloseTo(560, 6);
    expect(allowedAt(backlog, noon)).toBeCloseTo(460, 6);
    expect(allowedAt(backlog, at("2026-11-23T00:30:00Z"))).toBe(0); // backlog waits for the day's traffic
  });

  it("leads by 45% of the cap for a player's first image, 9 points less for each one had, none from the sixth", () => {
    // At 00:00 UTC the day's share is 0, so the allowance is the lead alone.
    const leads = [0, 1, 2, 3, 4, 5, 6].map((had) => allowedAt(imageBudget("fresh", had), midnight) / 2_000);
    [0.45, 0.36, 0.27, 0.18, 0.09].forEach((lead, had) => expect(leads[had]).toBeCloseTo(lead, 12));
    expect(leads.slice(5)).toEqual([0, 0]);
    expect(allowedAt(imageBudget("fresh", 60), midnight)).toBe(0);
    // With no lead the line is exactly the pace line, cap × share.
    for (const t of [noon, at("2026-11-23T15:20:00Z"), at("2026-11-23T21:00:00Z")]) {
      for (const had of [5, 6, 59]) expect(allowedAt(imageBudget("fresh", had), t)).toBe(2_000 * dayTrafficShare(t));
    }
    // Each image had lowers the line by 9% of what is left of the day: 2,000 × 9% × 72% at 12:00.
    const atNoon = [0, 1, 2, 3, 4, 5].map((had) => allowedAt(imageBudget("fresh", had), noon));
    atNoon.slice(1).forEach((allowed, i) => expect(atNoon[i]! - allowed).toBeCloseTo(129.6, 6));
    // A caller that passes no count gets the first image's line.
    expect(allowedAt(imageBudget("fresh"), noon)).toBe(allowedAt(first, noon));
  });

  it("leaves the backlog lane as it was, whatever the player has had", () => {
    for (const t of [midnight, at("2026-11-23T02:00:00Z"), noon, at("2026-11-23T21:00:00Z"), at("2026-11-23T23:59:00Z")]) {
      const line = 2_000 * Math.max(0, dayTrafficShare(t) - 0.05);
      for (const had of [0, 1, 5, 6, 20]) expect(allowedAt(imageBudget("backlog", had), t)).toBeCloseTo(line, 9);
    }
  });

  it("tapers the fresh lead, so the cap is not spent before the day ends", () => {
    // 21:00 UTC (1 pm Pacific): 2,000 × (91.1% + 45% × 8.9%). A constant 45% lead allowed all 2,000 from about 16:20.
    expect(allowedAt(first, at("2026-11-23T21:00:00Z"))).toBeCloseTo(1_902.1, 6);
    expect(allowedAt(first, at("2026-11-23T23:00:00Z"))).toBeCloseTo(1_971.4, 6);
    expect(allowedAt(first, at("2026-11-23T23:59:59.999Z"))).toBeCloseTo(2_000, 2);
    expect(allowedAt(sixth, at("2026-11-23T21:00:00Z"))).toBeCloseTo(1_822, 6);
    expect(allowedAt(sixth, at("2026-11-23T23:59:59.999Z"))).toBeCloseTo(2_000, 2);
    expect(allowedAt(backlog, at("2026-11-23T23:59:59.999Z"))).toBeCloseTo(1_900, 2);
  });

  it("only ever raises a line through the day and never passes the cap (the retry hint searches on it)", () => {
    const lines = [...[0, 1, 2, 3, 4, 5, 6, 60].map((had) => imageBudget("fresh", had)), backlog];
    for (const line of lines) {
      let prev = -1;
      for (let t = midnight; t < midnight + DAY; t += MIN) {
        const allowed = allowedAt(line, t);
        expect(allowed).toBeGreaterThanOrEqual(prev);
        expect(allowed).toBeLessThan(2_000);
        prev = allowed;
      }
      expect(allowedAt(line, midnight + DAY - 1)).toBeLessThanOrEqual(2_000);
    }
  });

  it("puts a player's first image ahead of a heavy player's and of backlog art, deferred by pace and refunded", async () => {
    const now = at("2026-11-23T01:00:00Z");
    const key = counterKey(BUDGETS.image, "all", now);
    db.counts.set(key, 150);
    // First image: 2,000 × (3% + 45% × 97%) = 933 by now.
    expect(await hit([{ limit: imageBudget("fresh", 0), subject: "all" }], now)).toEqual({ ok: true });
    expect(db.counts.get(key)).toBe(151);
    // A player with five started today is on the pace line (2,000 × 3% = 60): deferred by pace, not budget.
    const heavy = await hit([{ limit: imageBudget("fresh", 5), subject: "all" }], now);
    expect(heavy).toMatchObject({ ok: false, limit: { name: "budget.image" }, paced: true });
    expect(db.counts.get(key)).toBe(151); // refunded
    // Their third image (lead 27%: 2,000 × (3% + 27% × 97%) = 583.8) still passes.
    expect(await hit([{ limit: imageBudget("fresh", 2), subject: "all" }], now)).toEqual({ ok: true });
    expect(db.counts.get(key)).toBe(152);
    // Backlog is behind on the day (2,000 × (3% − 5%) < 0) and is deferred the same way.
    const r = await hit([{ limit: imageBudget("backlog"), subject: "all" }], now);
    expect(r).toMatchObject({ ok: false, limit: { name: "budget.image" }, paced: true });
    expect(db.counts.get(key)).toBe(152); // refunded
    // A first image over its own line is deferred by pace too; over the cap it is a plain budget denial.
    db.counts.set(key, 933);
    expect(await hit([{ limit: imageBudget("fresh", 0), subject: "all" }], now)).toMatchObject({ ok: false, paced: true });
    db.counts.set(key, 2_000);
    expect(await hit([{ limit: imageBudget("fresh", 0), subject: "all" }], now)).toEqual({ ok: false, limit: expect.objectContaining({ name: "budget.image" }), retryAfterMs: 23 * HOUR });
    expect(db.counts.get(key)).toBe(2_000);
  });

  it("retries a paced denial when the player's own line reaches the count, at least a minute out", () => {
    const key = counterKey(BUDGETS.image, "all", noon);
    // A first image's line is 1,208 at 12:00 and grows 2,000 × 3% × 55% = 33/h in 12-13 UTC: 1,230 at 12:40.
    const r = evaluate([{ limit: first, subject: "all" }], new Map([[key, 1_230]]), noon);
    if (r.ok) throw new Error("expected a denial");
    expect(r.paced).toBe(true);
    expect(r.retryAfterMs / MIN).toBeCloseTo(40, 0);
    // The pace line reaches 1,230 (61.5% of the day's traffic) at about 17:11, so a sixth image waits until then.
    const heavy = evaluate([{ limit: sixth, subject: "all" }], new Map([[key, 1_230]]), noon);
    if (heavy.ok) throw new Error("expected a denial");
    expect(heavy.paced).toBe(true);
    expect(heavy.retryAfterMs / MIN).toBeCloseTo(311.1, 0);
    // The pace line is 846 at 15:00 and grows 200 an hour: 848 is reached 36 s later, but a paced
    // retry is never hinted under a minute.
    const three = at("2026-11-23T15:00:00Z");
    const soon = evaluate([{ limit: sixth, subject: "all" }], new Map([[counterKey(BUDGETS.image, "all", three), 848]]), three);
    expect(soon).toMatchObject({ ok: false, paced: true, retryAfterMs: MIN });
    // Late in the day fresh art still has a time today: 1,990 is allowed from about 23:39 UTC
    // for a first image and 23:48 for a sixth.
    const evening = at("2026-11-23T21:30:00Z");
    const tonight = (limit: Limit) => {
      const denied = evaluate([{ limit, subject: "all" }], new Map([[counterKey(BUDGETS.image, "all", evening), 1_990]]), evening);
      if (denied.ok) throw new Error("expected a denial");
      expect(denied.paced).toBe(true);
      return denied.retryAfterMs / MIN;
    };
    expect(tonight(first)).toBeCloseTo(129, 0);
    expect(tonight(sixth)).toBeCloseTo(138.5, 0);
    // Backlog never reaches 96% of the cap today: retry at the day's end.
    const late = at("2026-11-23T23:30:00Z");
    const never = evaluate([{ limit: backlog, subject: "all" }], new Map([[counterKey(BUDGETS.image, "all", late), 1_950]]), late);
    expect(never).toMatchObject({ ok: false, paced: true, retryAfterMs: 30 * MIN });
  });

  describe("a count is checked against its line rounded up to a whole image", () => {
    /** Whether a post-increment `count` of the day's images passes `limit` at `t`. */
    const check = (limit: Limit, count: number, t: number) => evaluate([{ limit, subject: "all" }], new Map([[counterKey(BUDGETS.image, "all", t), count]]), t);
    const end = midnight + DAY - 1;

    it("passes a count up to the next whole image above the line, and no further", () => {
      // The pace line is 560 at 12:00 (560.0000000000002 as a float, which is not rounded up to 561).
      expect(allowedAt(sixth, noon)).toBeGreaterThan(560);
      expect(check(sixth, 560, noon)).toEqual({ ok: true });
      expect(check(sixth, 561, noon)).toMatchObject({ ok: false, paced: true });
      // Half a minute later it is 560.5: the 561st image passes and the 562nd waits.
      expect(check(sixth, 561, noon + 30_000)).toEqual({ ok: true });
      expect(check(sixth, 562, noon + 30_000)).toMatchObject({ ok: false, paced: true });
      // A first image under a cap of 1,226: 740.5 at 12:00.
      const lowFirst = imageBudget("fresh", 0, 1_226);
      expect(check(lowFirst, 741, noon)).toEqual({ ok: true });
      expect(check(lowFirst, 742, noon)).toMatchObject({ ok: false, paced: true });
    });

    it("lets the last image of the day's cap be granted, which the line itself never reaches", () => {
      // 1,781 is the cap of the days whose images used read 1,780.
      for (const cap of [2_000, 1_781, 1_226, 500]) {
        for (const had of [0, 5]) {
          const line = imageBudget("fresh", had, cap);
          expect(allowedAt(line, end)).toBeLessThan(cap);
          expect(check(line, cap, end)).toEqual({ ok: true });
          expect(check(line, cap, midnight + DAY - MIN)).toEqual({ ok: true }); // through the day's last minute
          // An hour earlier it is still over pace. The line itself reaches the cap only as the day
          // ends, so that is the retry hint.
          expect(check(line, cap, midnight + 23 * HOUR)).toEqual({ ok: false, limit: line, retryAfterMs: HOUR, paced: true });
        }
      }
    });

    it("never passes a count above the cap, at any time of day", () => {
      for (const cap of [2_000, 1_781, 500]) {
        const lines = [...[0, 1, 5, 60].map((had) => imageBudget("fresh", had, cap)), imageBudget("backlog", 0, cap)];
        for (const line of lines) {
          for (let t = midnight; t < midnight + DAY; t += 7 * MIN) expect(check(line, cap + 1, t).ok).toBe(false);
          // At the day's very end too, as a spent budget and not as pace.
          expect(check(line, cap + 1, end)).toEqual({ ok: false, limit: line, retryAfterMs: 1_000 });
        }
      }
    });

    it("passes nothing while a line is at zero, and backlog art no more than its 95%", () => {
      expect(check(sixth, 1, midnight)).toMatchObject({ ok: false, paced: true });
      expect(check(sixth, 1, midnight + 1_000)).toEqual({ ok: true }); // the line has left zero
      expect(check(backlog, 1, at("2026-11-23T00:30:00Z"))).toMatchObject({ ok: false, paced: true }); // still waiting for the day's traffic
      expect(check(backlog, 1_900, end)).toEqual({ ok: true });
      expect(check(backlog, 1_901, end)).toMatchObject({ ok: false, paced: true });
    });

    it("charges the day's last image, and denies the next as a spent budget", async () => {
      const late = midnight + DAY - 30_000; // 23:59:30
      const key = counterKey(BUDGETS.image, "all", late);
      const line = imageBudget("fresh", 3, 1_781);
      db.counts.set(key, 1_780);
      expect(await hit([{ limit: line, subject: "all" }], late)).toEqual({ ok: true });
      expect(db.counts.get(key)).toBe(1_781); // images used: 1,781 of 1,781
      expect(await hit([{ limit: line, subject: "all" }], late)).toEqual({ ok: false, limit: line, retryAfterMs: 30_000 });
      expect(db.counts.get(key)).toBe(1_781); // refunded
      expect(stat("denied:budget.image", late)).toBe(1);
    });

    it("leaves a limit that is not paced as it was", () => {
      const plain = { name: "t", limit: 2.5, windowMs: MIN };
      const key = counterKey(plain, "s", 0);
      expect(evaluate([{ limit: plain, subject: "s" }], new Map([[key, 2]]), 0)).toEqual({ ok: true });
      expect(evaluate([{ limit: plain, subject: "s" }], new Map([[key, 3]]), 0)).toMatchObject({ ok: false }); // not rounded up to 3
    });
  });

  it("follows IMAGE_DAILY_CAP, read lazily", () => {
    process.env.IMAGE_DAILY_CAP = "1450";
    expect(allowedAt(imageBudget("fresh", 0), noon)).toBeCloseTo(1_450 * 0.604, 6);
    expect(allowedAt(imageBudget("fresh", 5), noon)).toBeCloseTo(1_450 * 0.28, 6);
    expect(imageBudget("backlog").limit).toBe(1_450);
  });

  describe("with the day's cap at 1,226 (100,000 model calls on the busiest day)", () => {
    const CAP = 1_226;
    const lowFirst = imageBudget("fresh", 0, CAP);
    const lowSixth = imageBudget("fresh", 5, CAP);
    const lowBacklog = imageBudget("backlog", 0, CAP);

    it("makes the cap the limit of the same counter", () => {
      expect(CAP).toBe(imageCapFor(100_000));
      for (const paced of [lowFirst, lowSixth, lowBacklog]) {
        expect(paced).toMatchObject({ name: "budget.image", limit: 1_226, windowMs: DAY });
        expect(counterKey(paced, "all", noon)).toBe(counterKey(BUDGETS.image, "all", noon));
      }
      expect(BUDGETS.image.limit).toBe(2_000); // the un-paced budget stays at the most a day can have
      expect(imageBudget("fresh", 0, imageCapFor(0))).toMatchObject({ limit: 2_000 });
    });

    it("scales every line: the same share of the cap at the same time of day", () => {
      expect(allowedAt(lowFirst, midnight)).toBeCloseTo(551.7, 6); // 1,226 × 45%
      expect(allowedAt(lowFirst, noon)).toBeCloseTo(740.504, 6); // 1,226 × (28% + 45% × 72%)
      expect(allowedAt(lowSixth, noon)).toBeCloseTo(343.28, 6); // 1,226 × 28%
      expect(allowedAt(lowBacklog, noon)).toBeCloseTo(281.98, 6); // 1,226 × (28% − 5%)
      expect(allowedAt(lowBacklog, at("2026-11-23T00:30:00Z"))).toBe(0);
      for (const t of [midnight, at("2026-11-23T02:00:00Z"), noon, at("2026-11-23T15:20:00Z"), at("2026-11-23T21:00:00Z"), at("2026-11-23T23:59:00Z")]) {
        for (const had of [0, 1, 2, 3, 4, 5, 6, 60]) {
          expect(allowedAt(imageBudget("fresh", had, CAP), t) / CAP).toBeCloseTo(allowedAt(imageBudget("fresh", had), t) / 2_000, 12);
          expect(allowedAt(imageBudget("backlog", had, CAP), t) / CAP).toBeCloseTo(allowedAt(imageBudget("backlog", had), t) / 2_000, 12);
        }
      }
    });

    it("keeps the graded lead of a player's first images", () => {
      const leads = [0, 1, 2, 3, 4, 5, 6].map((had) => allowedAt(imageBudget("fresh", had, CAP), midnight) / CAP);
      [0.45, 0.36, 0.27, 0.18, 0.09].forEach((lead, had) => expect(leads[had]).toBeCloseTo(lead, 12));
      expect(leads.slice(5)).toEqual([0, 0]);
      for (const had of [5, 6, 59]) expect(allowedAt(imageBudget("fresh", had, CAP), noon)).toBe(CAP * dayTrafficShare(noon));
    });

    it("only ever raises a line through the day and never passes the cap", () => {
      const lines = [...[0, 1, 2, 3, 4, 5, 6, 60].map((had) => imageBudget("fresh", had, CAP)), lowBacklog];
      for (const line of lines) {
        let prev = -1;
        for (let t = midnight; t < midnight + DAY; t += MIN) {
          const allowed = allowedAt(line, t);
          expect(allowed).toBeGreaterThanOrEqual(prev);
          expect(allowed).toBeLessThan(CAP);
          prev = allowed;
        }
        expect(allowedAt(line, midnight + DAY - 1)).toBeLessThanOrEqual(CAP);
      }
      expect(allowedAt(lowFirst, at("2026-11-23T23:59:59.999Z"))).toBeCloseTo(CAP, 2);
    });

    it("defers by pace below the cap and by budget once it is spent, with the hint of the scaled line", async () => {
      const key = counterKey(BUDGETS.image, "all", noon);
      // 700 used at 12:00: behind a first image's line (740.5), ahead of the pace line (343.3).
      db.counts.set(key, 700);
      expect(await hit([{ limit: lowFirst, subject: "all" }], noon)).toEqual({ ok: true });
      expect(await hit([{ limit: lowSixth, subject: "all" }], noon)).toMatchObject({ ok: false, limit: { name: "budget.image", limit: 1_226 }, paced: true });
      expect(db.counts.get(key)).toBe(701); // refunded
      // The 1,226th image is the day's last: the next is a budget denial until 24:00 UTC, though 2,000 would only be over pace.
      db.counts.set(key, 1_226);
      expect(await hit([{ limit: lowFirst, subject: "all" }], noon)).toEqual({ ok: false, limit: expect.objectContaining({ name: "budget.image", limit: 1_226 }), retryAfterMs: 12 * HOUR });
      expect(await hit([{ limit: imageBudget("fresh", 0), subject: "all" }], noon)).toMatchObject({ ok: false, paced: true });
      expect(db.counts.get(key)).toBe(1_226);
      expect(stat("denied:budget.image", noon)).toBe(3);
      // A paced hint is when the scaled line reaches the count: half the cap is half the day's
      // traffic, at about 15:46 UTC, whatever the cap.
      const half = (limit: Limit, count: number) => {
        const r = evaluate([{ limit, subject: "all" }], new Map([[key, count]]), noon);
        if (r.ok) throw new Error("expected a denial");
        expect(r.paced).toBe(true);
        return r.retryAfterMs / MIN;
      };
      expect(half(lowSixth, 613)).toBeCloseTo(226.2, 0);
      expect(half(sixth, 1_000)).toBeCloseTo(226.2, 0);
      // A first image's line (1,226 × 60.4% at 12:00) reaches 800 at about 14:08.
      expect(half(lowFirst, 800)).toBeCloseTo(127.8, 0);
    });
  });
});
