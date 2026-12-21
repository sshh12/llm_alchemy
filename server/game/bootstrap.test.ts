import type { Context } from "@netlify/functions";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { utcDay } from "../../src/shared/dates.ts";
import type { PlayerRow } from "../session.ts";

const m = vi.hoisted(() => ({
  sessionPlayer: vi.fn(),
  enforce: vi.fn(),
  verifyPow: vi.fn(),
  claimLegacyPlayer: vi.fn(),
  createPlayer: vi.fn(),
  importLegacy: vi.fn(),
  legacyPlayerExists: vi.fn(),
  touchPlayer: vi.fn(),
  bumpStat: vi.fn(),
  schoolFor: vi.fn(),
  sweepOldNets: vi.fn(),
  sweepOldFeedback: vi.fn(),
  madeFor: vi.fn(),
  secretsOff: vi.fn(),
  dailyChallenge: vi.fn(),
  db: vi.fn(),
  /** The library bootstrap reads (players.ts library): empty unless a test fills it. */
  lib: [] as unknown[],
  calls: [] as string[],
}));

// The database itself: only "Not saved" (server/game/forgetful.ts, not mocked), the Night Jar
// (server/game/jar.ts, not mocked) and "Keep" (server/game/keep.ts, not mocked) reach it here, so
// a statement in a test is the rule's read, the note of a flagged network-day, the jar's read for
// a player in its treatment arm, or keep's read of a flagged day of creation for one in its own.
vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = []) => m.db(text, params),
  q1: async (text: string, params: unknown[] = []) => ((await m.db(text, params)) as unknown[])[0],
}));

vi.mock("../session.ts", async (orig) => ({ ...(await orig<typeof import("../session.ts")>()), sessionPlayer: m.sessionPlayer }));
vi.mock("../ratelimit.ts", async (orig) => ({ ...(await orig<typeof import("../ratelimit.ts")>()), enforce: m.enforce, bumpStat: m.bumpStat }));
vi.mock("../pow.ts", async (orig) => ({
  ...(await orig<typeof import("../pow.ts")>()),
  checkPowSolution: () => "ok",
  verifyPow: m.verifyPow,
}));
vi.mock("./challenges.ts", () => ({
  resolveDay: () => "2026-11-07",
  dailyChallenge: m.dailyChallenge,
  challengeStats: async () => ({ completed: 0, streak: { current: 0, best: 0 }, history: [] }),
}));
vi.mock("./players.ts", async (orig) => ({
  ...(await orig<typeof import("./players.ts")>()),
  claimLegacyPlayer: m.claimLegacyPlayer,
  createPlayer: m.createPlayer,
  importLegacy: m.importLegacy,
  legacyPlayerExists: m.legacyPlayerExists,
  ensureStarters: async () => {},
  library: async () => m.lib,
  countFirsts: async () => 0,
  knownCount: async () => 100,
  recentElements: async () => [],
  touchPlayer: m.touchPlayer,
}));
vi.mock("./school.ts", async (orig) => ({
  ...(await orig<typeof import("./school.ts")>()),
  schoolFor: m.schoolFor,
  sweepOldNets: m.sweepOldNets,
}));
// The Ask's retention sweep runs on about 1 load in 200 (Math.random): stubbed, so no test here
// sees its statement by chance ("runs no query" tests were flaky without it).
vi.mock("./feedback.ts", async (orig) => ({
  ...(await orig<typeof import("./feedback.ts")>()),
  sweepOldFeedback: m.sweepOldFeedback,
}));

// "Others made yours" and the lab secrets' switch (server/game/made.ts, own tests): stubbed, so a
// statement here is still only one of the experiments'.
vi.mock("./made.ts", async (orig) => ({ ...(await orig<typeof import("./made.ts")>()), madeFor: m.madeFor, secretsOff: m.secretsOff }));

const { bootstrap } = await import("./bootstrap.ts");
const { ipHash } = await import("../http.ts");
const { KEEP_DOOR, NEVER_EMPTY, NIGHT_JAR, SAVE_LAB } = await import("./arm.ts");
const { clearForgetfulCache } = await import("./forgetful.ts");
const { jarSql } = await import("./jar.ts");
const { keepExcludedSql } = await import("./keep.ts");
const { ASK } = await import("./arm.ts");
const { ASK_MIN, askSql } = await import("./feedback.ts");

const LEGACY_ID = "alchemy:00000000-0000-4000-8000-0000000000aa";
const row = (id: string, legacyUserId: string | null = null): PlayerRow => ({
  id,
  public_id: `pub-${id}`,
  legacy_user_id: legacyUserId,
  created_at: new Date("2026-11-01T00:00:00Z"),
  session_version: 1,
  legacy_import_count: 0,
});
const legacyRow = row("10", LEGACY_ID);
const freshRow = row("20");
/** Every load passes the request's network hash on (player_days.net, "Your school today"). */
const NET = expect.any(String);

const call = (body: Record<string, unknown>, headers: Record<string, string> = {}, context: Record<string, unknown> = {}) =>
  bootstrap(
    new Request("https://alchemy.test/api/bootstrap", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ia-client": "1", ...headers },
      body: JSON.stringify({ clientDate: "2026-11-07", pow: { salt: "s", nonce: "n" }, ...body }),
    }),
    { ip: "203.0.113.7", ...context } as unknown as Context,
  );
const legacyImportOf = async (res: Response) => ((await res.json()) as { legacyImport?: unknown }).legacyImport;

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
});

beforeEach(() => {
  vi.clearAllMocks();
  m.calls.length = 0;
  m.sessionPlayer.mockResolvedValue(null);
  m.enforce.mockImplementation(async (hits: { limit: { name: string } }[]) => {
    m.calls.push(`enforce:${hits.map((h) => h.limit.name).join(",")}`);
  });
  m.verifyPow.mockImplementation(async () => {
    m.calls.push("verifyPow");
    return "ok";
  });
  m.createPlayer.mockResolvedValue(freshRow);
  m.touchPlayer.mockResolvedValue(undefined);
  m.bumpStat.mockResolvedValue(undefined);
  m.schoolFor.mockResolvedValue(null);
  m.sweepOldNets.mockResolvedValue(undefined);
  m.sweepOldFeedback.mockResolvedValue(undefined);
  m.dailyChallenge.mockResolvedValue(null);
  m.importLegacy.mockResolvedValue({ imported: 2, skipped: 0 });
  m.legacyPlayerExists.mockResolvedValue(false);
  m.db.mockReset();
  m.db.mockResolvedValue([]);
  m.lib = [];
  clearForgetfulCache();
  ASK.enabled = true;
  ASK.wording = null; // the draw by digit; it ships with one wording for everyone (arm.test.ts)
  m.madeFor.mockResolvedValue(null);
  m.secretsOff.mockResolvedValue(false);
  SAVE_LAB.enabled = true;
  NIGHT_JAR.enabled = true;
  KEEP_DOOR.enabled = true;
});

describe("legacy import gate", () => {
  it("writes nothing for a fresh player without a legacy user id", async () => {
    const res = await call({ legacy: { userId: null, elementIds: ["1", "2", "2", "3"] } });
    expect(m.createPlayer).toHaveBeenCalled();
    expect(m.importLegacy).not.toHaveBeenCalled();
    // Still settled, so the client stops resending its inventory.
    expect(await legacyImportOf(res)).toEqual({ imported: 0, skipped: 3, adopted: false, claimed: false });
  });

  it("writes nothing for a malformed or unknown legacy user id", async () => {
    await call({ legacy: { userId: "alchemy:not-a-uuid", elementIds: ["1"] } });
    m.claimLegacyPlayer.mockResolvedValue({ claimed: false });
    const res = await call({ legacy: { userId: LEGACY_ID, elementIds: ["1"] } });
    expect(m.importLegacy).not.toHaveBeenCalled();
    expect(m.legacyPlayerExists).not.toHaveBeenCalled(); // the claim already found out
    expect(await legacyImportOf(res)).toMatchObject({ imported: 0, skipped: 1 });
  });

  it("imports into an adopted legacy player", async () => {
    m.claimLegacyPlayer.mockResolvedValue({ player: legacyRow, claimed: false });
    const res = await call({ legacy: { userId: LEGACY_ID, elementIds: ["1", "2"] } });
    expect(m.importLegacy).toHaveBeenCalledWith("10", ["1", "2"]);
    expect(await legacyImportOf(res)).toEqual({ imported: 2, skipped: 0, adopted: true, claimed: false });
  });

  it("copies the inventory when the legacy player is bound to another browser", async () => {
    m.claimLegacyPlayer.mockResolvedValue({ claimed: true });
    const res = await call({ legacy: { userId: LEGACY_ID, elementIds: ["1", "2"] } });
    expect(m.importLegacy).toHaveBeenCalledWith("20", ["1", "2"]);
    expect(await legacyImportOf(res)).toEqual({ imported: 2, skipped: 0, adopted: false, claimed: true });
  });

  it("checks that the legacy player exists for a session player", async () => {
    m.sessionPlayer.mockResolvedValue(legacyRow);
    await call({ legacy: { userId: LEGACY_ID, elementIds: ["1"] } });
    expect(m.legacyPlayerExists).not.toHaveBeenCalled();
    expect(m.importLegacy).toHaveBeenCalledTimes(1);

    m.sessionPlayer.mockResolvedValue(freshRow);
    await call({ legacy: { userId: LEGACY_ID, elementIds: ["1"] } });
    expect(m.importLegacy).toHaveBeenCalledTimes(1);
    m.legacyPlayerExists.mockResolvedValue(true);
    await call({ legacy: { userId: LEGACY_ID, elementIds: ["1"] } });
    expect(m.importLegacy).toHaveBeenCalledTimes(2);
  });
});

describe("player creation", () => {
  it("charges the player budget only after the per-IP limits and the PoW salt pass", async () => {
    await call({});
    expect(m.calls).toEqual(["enforce:bootstrap.ip", "enforce:create.ip,create.ip.day", "verifyPow", "enforce:budget.players"]);
  });

  it("never charges the player budget for a replayed salt", async () => {
    m.verifyPow.mockResolvedValue("replayed");
    await expect(call({})).rejects.toMatchObject({ status: 401, code: "pow_required" });
    expect(m.calls.some((c) => c.includes("budget."))).toBe(false);
    expect(m.createPlayer).not.toHaveBeenCalled();
  });
});

describe("first-touch acquisition", () => {
  const acq = { ref: "www.google.com", path: "/how-to-play", src: "hn", med: null, cmp: null };

  it("stores it on the player this bootstrap creates", async () => {
    const res = await call({ acq });
    expect(res.status).toBe(200);
    expect(m.createPlayer).toHaveBeenCalledWith(expect.any(String), { acq, uaClass: "unknown" });
  });

  it("drops a malformed or oversized value instead of failing the bootstrap", async () => {
    for (const bad of [{ ref: 1, path: "/" }, { ref: "x", path: "/".repeat(500) }, "nope", null]) {
      const res = await call({ acq: bad });
      expect(res.status).toBe(200);
      expect(m.createPlayer).toHaveBeenLastCalledWith(expect.any(String), { acq: undefined, uaClass: "unknown" });
    }
  });

  it("stores the creating browser's coarse platform, never the raw User-Agent", async () => {
    await call({}, { "user-agent": "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36" });
    expect(m.createPlayer).toHaveBeenLastCalledWith(expect.any(String), { acq: undefined, uaClass: "chromeos" });
    await call({}, { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" });
    expect(m.createPlayer).toHaveBeenLastCalledWith(expect.any(String), { acq: undefined, uaClass: "bot" });
  });

  it("is ignored for an existing player", async () => {
    m.sessionPlayer.mockResolvedValue(freshRow);
    const res = await call({ acq });
    expect(res.status).toBe(200);
    expect(m.createPlayer).not.toHaveBeenCalled();
  });
});

describe("client hints", () => {
  it("stores touch on the player this bootstrap creates", async () => {
    const res = await call({ hint: { touch: true, standalone: false, entry: "search" } });
    expect(res.status).toBe(200);
    expect(m.createPlayer.mock.calls[0]![1]).toStrictEqual({ acq: undefined, uaClass: "unknown", touch: true });
  });

  it("ignores the fields older tabs still send (wide, prior, persisted), never a 400", async () => {
    const res = await call({ hint: { touch: false, standalone: true, wide: true, prior: false, persisted: false, entry: "direct" } });
    expect(res.status).toBe(200);
    expect(m.createPlayer.mock.calls[0]![1]).toStrictEqual({ acq: undefined, uaClass: "unknown", touch: false });
    expect(m.touchPlayer).toHaveBeenLastCalledWith("20", "2026-11-07", { net: NET, standalone: true, entry: "direct" });
  });

  it("drops each malformed field on its own, and a malformed hint entirely, never a 400", async () => {
    let res = await call({ hint: { touch: "yes", standalone: true, entry: "bookmark" } });
    expect(res.status).toBe(200);
    expect(m.createPlayer.mock.calls[0]![1]).toStrictEqual({ acq: undefined, uaClass: "unknown", touch: undefined });
    expect(m.touchPlayer).toHaveBeenLastCalledWith("20", "2026-11-07", { net: NET, standalone: true, entry: undefined });
    res = await call({ hint: "garbage" });
    expect(res.status).toBe(200);
    expect(m.createPlayer.mock.calls[1]![1]).toStrictEqual({ acq: undefined, uaClass: "unknown", touch: undefined });
    expect(m.touchPlayer).toHaveBeenLastCalledWith("20", "2026-11-07", { net: NET, standalone: undefined, entry: undefined });
  });

  it("passes standalone and entry to the load count for every player", async () => {
    m.sessionPlayer.mockResolvedValue(freshRow);
    await call({ hint: { standalone: true, entry: "standalone" } });
    expect(m.createPlayer).not.toHaveBeenCalled();
    expect(m.touchPlayer).toHaveBeenCalledWith("20", "2026-11-07", { net: NET, standalone: true, entry: "standalone" });
  });
});

describe("PoW funnel stats", () => {
  const stats = () => m.bumpStat.mock.calls.map((c) => c[0] as string);

  it("counts every challenge it issues, by audience", async () => {
    await expect(call({ pow: undefined })).rejects.toMatchObject({ code: "pow_required" });
    await expect(
      call({ pow: undefined }, { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" }),
    ).rejects.toMatchObject({ code: "pow_required" });
    m.verifyPow.mockResolvedValue("replayed");
    await expect(call({})).rejects.toMatchObject({ code: "pow_required" });
    // A browser's challenge is also counted by the bits it drew (the proof-of-work draw).
    const BITS = expect.stringMatching(/^pow:issued:(12|16)$/);
    expect(stats()).toEqual(["pow:issued:browser", BITS, "pow:issued:bot", "pow:issued:browser", BITS]);
  });

  it("counts a redemption, once", async () => {
    await call({});
    expect(stats()).toEqual(["pow:redeemed:browser"]);
  });

  it("counts the redemption by the bits of the salt, and keeps them on the new player", async () => {
    const { issuePow } = await import("../pow.ts");
    for (const [high, bits] of [
      [false, 12],
      [true, 16],
    ] as const) {
      m.bumpStat.mockClear();
      const { salt } = issuePow(Date.now(), high);
      await call({ pow: { salt, nonce: "n" } }); // checkPowSolution and verifyPow are mocked
      expect(stats()).toEqual(["pow:redeemed:browser", `pow:redeemed:${bits}`]);
      expect(m.createPlayer).toHaveBeenLastCalledWith(expect.any(String), { acq: undefined, uaClass: "unknown", powBits: bits });
    }
  });

  it("sends the bits it counted in the challenge", async () => {
    const e = (await call({ pow: undefined }).catch((err: unknown) => err)) as { extra: { pow: { salt: string; bits: number } } };
    const { salt, bits } = e.extra.pow;
    expect(stats()).toEqual(["pow:issued:browser", `pow:issued:${bits}`]);
    expect(salt.split(".")[1]).toBe(String(bits));
  });

  it("counts nothing for a returning player", async () => {
    m.sessionPlayer.mockResolvedValue(freshRow);
    await call({});
    expect(stats()).toEqual([]);
  });

  it("sends the challenge without waiting for the issue count (context.waitUntil)", async () => {
    m.bumpStat.mockReturnValue(new Promise(() => {})); // a counter write that never finishes
    const waitUntil = vi.fn();
    const req = new Request("https://alchemy.test/api/bootstrap", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ia-client": "1" },
      body: JSON.stringify({ clientDate: "2026-11-07" }),
    });
    await expect(bootstrap(req, { ip: "203.0.113.7", waitUntil } as unknown as Context)).rejects.toMatchObject({ code: "pow_required" });
    expect(stats()).toEqual(["pow:issued:browser", expect.stringMatching(/^pow:issued:(12|16)$/)]);
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise));
  });
});

describe("resumed-tab refresh", () => {
  it("is not counted as a load", async () => {
    m.sessionPlayer.mockResolvedValue(freshRow);
    const res = await call({ pow: undefined, refresh: true });
    expect(res.status).toBe(200);
    expect(m.touchPlayer).toHaveBeenCalledWith("20", "2026-11-07", { net: NET, standalone: undefined, entry: undefined, refresh: true });
    await call({ pow: undefined });
    expect(m.touchPlayer).toHaveBeenLastCalledWith("20", "2026-11-07", { net: NET, standalone: undefined, entry: undefined });
  });

  it("never creates a player or issues a challenge without a session", async () => {
    await expect(call({ pow: undefined, refresh: true })).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    await expect(call({ refresh: true })).rejects.toMatchObject({ code: "unauthorized" }); // even with a solution
    expect(m.createPlayer).not.toHaveBeenCalled();
    expect(m.bumpStat).not.toHaveBeenCalled();
  });

  it("a malformed flag is dropped, never a 400", async () => {
    m.sessionPlayer.mockResolvedValue(freshRow);
    const res = await call({ refresh: "yes" });
    expect(res.status).toBe(200);
    expect(m.touchPlayer).toHaveBeenLastCalledWith("20", "2026-11-07", { net: NET, standalone: undefined, entry: undefined });
  });
});

describe("today's challenge", () => {
  const CHALLENGE = { day: "2026-11-07", targets: [] };
  const challengeOf = async (res: Response) => ((await res.json()) as { challenge: unknown }).challenge;

  beforeEach(() => m.sessionPlayer.mockResolvedValue(freshRow));

  it("is sent with a load and with a refresh, read for the player's day", async () => {
    m.dailyChallenge.mockResolvedValue(CHALLENGE);
    expect(await challengeOf(await call({}))).toEqual(CHALLENGE);
    expect(await challengeOf(await call({ pow: undefined, refresh: true }))).toEqual(CHALLENGE);
    expect(m.dailyChallenge.mock.calls).toEqual([["20", "2026-11-07"], ["20", "2026-11-07"]]);
  });

  it("a first load whose challenge read fails still loads, with no challenge", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.dailyChallenge.mockRejectedValue(new Error("connection terminated"));
    const res = await call({});
    expect(res.status).toBe(200);
    const body = (await res.json()) as { challenge: unknown; player: { id: string } };
    expect(body).toMatchObject({ challenge: null, player: { id: "pub-20" } });
    expect(warn).toHaveBeenCalledWith("[bootstrap] challenge not loaded: connection terminated");
    warn.mockRestore();
  });

  it("a refresh whose challenge read fails is failed, never answered as no challenge", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failure = new Error("connection terminated");
    m.dailyChallenge.mockRejectedValue(failure);
    // The read's own error, not an ApiError: the client keeps the challenge it shows and asks again.
    await expect(call({ pow: undefined, refresh: true })).rejects.toBe(failure);
    expect(warn).not.toHaveBeenCalled();
    // The next refresh, with the read working again, answers with the challenge.
    m.dailyChallenge.mockResolvedValue(CHALLENGE);
    expect(await challengeOf(await call({ pow: undefined, refresh: true }))).toEqual(CHALLENGE);
    warn.mockRestore();
  });

  it("a day that has no challenge is not a failure, for a load or a refresh", async () => {
    expect(await challengeOf(await call({}))).toBeNull();
    expect(await challengeOf(await call({ pow: undefined, refresh: true }))).toBeNull();
  });
});

describe("your school today", () => {
  const schoolOf = async (res: Response) => ((await res.json()) as { school?: unknown }).school;
  const stats = () => m.bumpStat.mock.calls.map((c) => c[0] as string);

  beforeEach(() => m.sessionPlayer.mockResolvedValue(freshRow));

  it("sends `school` only when the request's network is a school today", async () => {
    let res = await call({});
    expect(Object.keys((await res.json()) as object)).not.toContain("school");
    m.schoolFor.mockResolvedValue({ players: 14 });
    res = await call({});
    expect(await schoolOf(res)).toEqual({ players: 14 });
  });

  it("asks for the request's network on the player's day, and keeps the same hash on the day's row", async () => {
    await call({});
    const hash = ipHash("203.0.113.7");
    expect(m.schoolFor).toHaveBeenCalledWith("2026-11-07", hash);
    expect(m.touchPlayer).toHaveBeenCalledWith("20", "2026-11-07", { standalone: undefined, entry: undefined, net: hash });
  });

  it("never sends the hash to the client", async () => {
    m.schoolFor.mockResolvedValue({ players: 14 });
    const res = await call({});
    expect(await res.text()).not.toContain(ipHash("203.0.113.7"));
  });

  it("shows it to a brand-new player too (they have not combined yet)", async () => {
    m.sessionPlayer.mockResolvedValue(null);
    m.schoolFor.mockResolvedValue({ players: 6 });
    const res = await call({});
    expect(m.createPlayer).toHaveBeenCalled();
    expect(await schoolOf(res)).toEqual({ players: 6 });
  });

  it("counts school:shown for a load that showed the chip, and for nothing else", async () => {
    await call({});
    expect(stats()).toEqual([]);
    m.schoolFor.mockResolvedValue({ players: 14 });
    await call({});
    expect(stats()).toEqual(["school:shown"]);
  });

  it("a resumed-tab refresh carries it too, uncounted", async () => {
    m.schoolFor.mockResolvedValue({ players: 14 });
    const res = await call({ pow: undefined, refresh: true });
    expect(await schoolOf(res)).toEqual({ players: 14 });
    expect(stats()).toEqual([]);
    expect(m.sweepOldNets).not.toHaveBeenCalled();
  });

  it("gives the lazy sweep of old networks a chance on every load, after the response", async () => {
    const waitUntil = vi.fn();
    m.sweepOldNets.mockReturnValue(new Promise(() => {})); // a sweep that never finishes
    const req = new Request("https://alchemy.test/api/bootstrap", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ia-client": "1" },
      body: JSON.stringify({ clientDate: "2026-11-07" }),
    });
    const res = await bootstrap(req, { ip: "203.0.113.7", waitUntil } as unknown as Context);
    expect(res.status).toBe(200);
    expect(m.sweepOldNets).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise));
  });

  it("runs the Ask's retention sweep on a load even while the Ask is off (in code or by its meta row)", async () => {
    // The sweep itself (its odds, its statement, never reading ASK) is pinned in feedback.test.ts;
    // here, that bootstrap calls it after a load whatever the Ask's switches say.
    const sweeps = () => m.sweepOldFeedback.mock.calls;
    ASK.enabled = false;
    await call({});
    expect(sweeps()).toHaveLength(1);
    ASK.enabled = true;
    m.db.mockImplementation(async (sql: string) => (sql === askSql() ? [{ off: true }] : []));
    await call({});
    expect(sweeps()).toHaveLength(2);
    await call({ pow: undefined, refresh: true }); // a refresh never sweeps
    expect(sweeps()).toHaveLength(2);
  });
});

describe("not saved (saveLab)", () => {
  type SaveLab = { arm: string; forgets?: boolean };
  const saveLabOf = async (res: Response) => ((await res.json()) as { saveLab?: SaveLab }).saveLab;
  const stats = () => m.bumpStat.mock.calls.map((c) => c[0] as string);
  /** A player whose public id has `d28` at 0-based index 28 and `d30` at index 30 (never empty-handed's digit). */
  const withDigits = (d28: string, d30 = "0"): PlayerRow => ({ ...freshRow, public_id: `00000000-0000-4000-8000-0000${d28}0${d30}00000` });
  const TREATED = withDigits("1");
  const CONTROL = withDigits("2");

  const sqls = () => m.db.mock.calls.map((c) => String(c[0]));
  const isRule = (sql: string) => sql.includes("players_created_net_idx");
  const isNote = (sql: string) => sql.includes("forgetful_nets");
  /** The rule's read answers for a network whose labs do not come back; every other statement succeeds. */
  const serveForgetful = () =>
    m.db.mockImplementation(async (sql: string) => (isRule(sql) ? [{ records: "40", record_days: "9", returned: "2", moves: "0", move_days: "0" }] : []));
  /** A load with its after-response work finished. */
  const settled = async (body: Record<string, unknown>) => {
    const waitUntil = vi.fn();
    const res = await call(body, {}, { waitUntil });
    await Promise.all(waitUntil.mock.calls.map((c) => c[0] as Promise<unknown>));
    return res;
  };

  it("sends the arm with every response: treatment exactly when the hex digit at index 28 is odd", async () => {
    expect(TREATED.public_id).toBe("00000000-0000-4000-8000-000010000000");
    for (const [i, d] of [..."0123456789abcdef"].entries()) {
      m.sessionPlayer.mockResolvedValue(withDigits(d));
      expect(await saveLabOf(await call({})), d).toEqual({ arm: i % 2 ? "treatment" : "control" });
    }
    // A resumed tab's refresh and a player created by the request carry it too.
    m.sessionPlayer.mockResolvedValue(TREATED);
    expect(await saveLabOf(await call({ pow: undefined, refresh: true }))).toEqual({ arm: "treatment" });
    m.sessionPlayer.mockResolvedValue(null);
    m.createPlayer.mockResolvedValue(TREATED);
    expect(await saveLabOf(await call({}))).toEqual({ arm: "treatment" });
    m.createPlayer.mockResolvedValue(CONTROL);
    expect(await saveLabOf(await call({}))).toEqual({ arm: "control" });
  });

  it("splits on its own digit, not on never empty-handed's", async () => {
    expect([SAVE_LAB.digit, NEVER_EMPTY.digit]).toEqual([28, 30]);
    m.sessionPlayer.mockResolvedValue(withDigits("0", "1")); // odd at 30 only
    expect(await saveLabOf(await call({}))).toEqual({ arm: "control" });
    m.sessionPlayer.mockResolvedValue(withDigits("1", "0")); // odd at 28 only
    expect(await saveLabOf(await call({}))).toEqual({ arm: "treatment" });
    m.sessionPlayer.mockResolvedValue(freshRow); // "pub-20": no hex digit there
    expect(await saveLabOf(await call({}))).toEqual({ arm: "control" });
  });

  it("sends forgets on the request that creates a player on a forgetting network, to both arms", async () => {
    serveForgetful();
    m.createPlayer.mockResolvedValue(TREATED);
    expect(await saveLabOf(await call({}))).toEqual({ arm: "treatment", forgets: true });
    m.createPlayer.mockResolvedValue(CONTROL);
    expect(await saveLabOf(await call({}))).toEqual({ arm: "control", forgets: true });
    // A copy of a legacy inventory bound to another browser is a created player too.
    m.claimLegacyPlayer.mockResolvedValue({ claimed: true });
    expect(await saveLabOf(await call({ legacy: { userId: LEGACY_ID, elementIds: ["1"] } }))).toEqual({ arm: "control", forgets: true });
    expect(m.createPlayer).toHaveBeenCalledTimes(3);
  });

  it("asks the rule for the request's network, once in ten minutes however many players it creates", async () => {
    serveForgetful();
    for (let i = 0; i < 3; i++) expect(await saveLabOf(await settled({}))).toMatchObject({ forgets: true });
    expect(sqls().filter(isRule)).toHaveLength(1);
    expect(m.db.mock.calls.find((c) => isRule(String(c[0])))![1]).toEqual([ipHash("203.0.113.7"), expect.any(String), expect.any(String)]);
    expect(sqls().filter(isNote)).toHaveLength(3);
  });

  it("sends the arm alone when the player is created on a network that keeps its players", async () => {
    m.createPlayer.mockResolvedValue(TREATED);
    const res = await settled({}); // the rule's read finds nothing
    expect(await saveLabOf(res)).toEqual({ arm: "treatment" });
    expect(sqls().filter(isRule)).toHaveLength(1);
    expect(sqls().filter(isNote)).toHaveLength(0);
    expect(stats()).toEqual(["pow:redeemed:browser"]);
  });

  it("a request that did not create the player never gets forgets, and runs no rule and no new query", async () => {
    serveForgetful();
    m.sessionPlayer.mockResolvedValue(TREATED);
    expect(await saveLabOf(await settled({}))).toEqual({ arm: "treatment" }); // a returning player's load
    expect(await saveLabOf(await settled({ pow: undefined, refresh: true }))).toEqual({ arm: "treatment" }); // a resumed tab
    // An adopted legacy player was made by the backfill, not by this request.
    m.sessionPlayer.mockResolvedValue(null);
    m.claimLegacyPlayer.mockResolvedValue({ player: legacyRow, claimed: false });
    expect(await saveLabOf(await settled({ legacy: { userId: LEGACY_ID, elementIds: ["1"] } }))).toEqual({ arm: "control" });
    expect(m.createPlayer).not.toHaveBeenCalled();
    expect(m.db).not.toHaveBeenCalled();
    expect(stats()).toEqual([]);
  });

  it("the load after the creating one has the arm only", async () => {
    serveForgetful();
    m.createPlayer.mockResolvedValue(TREATED);
    expect(await saveLabOf(await settled({}))).toEqual({ arm: "treatment", forgets: true });
    m.sessionPlayer.mockResolvedValue(TREATED);
    m.db.mockClear();
    expect(await saveLabOf(await settled({}))).toEqual({ arm: "treatment" });
    expect(m.db).not.toHaveBeenCalled();
  });

  it("notes the network-day and counts save:flagged when forgets is sent, after the response", async () => {
    serveForgetful();
    const before = utcDay();
    const res = await settled({});
    expect(await saveLabOf(res)).toMatchObject({ forgets: true });
    const note = m.db.mock.calls.find((c) => isNote(String(c[0])))!;
    expect(String(note[0])).toContain("INSERT INTO test.forgetful_nets (net, day) VALUES ($1, $2::DATE) ON CONFLICT (net, day) DO NOTHING");
    expect((note[1] as unknown[])[0]).toBe(ipHash("203.0.113.7"));
    expect([before, utcDay()]).toContain((note[1] as unknown[])[1]);
    expect(stats()).toEqual(["pow:redeemed:browser", "save:flagged"]);
    expect(m.db).toHaveBeenCalledTimes(2); // the rule's read and the note: nothing else
  });

  it("sends the response without waiting for the note (context.waitUntil)", async () => {
    m.db.mockImplementation((sql: string) =>
      isRule(sql) ? Promise.resolve([{ records: "40", record_days: "9", returned: "2", moves: "0", move_days: "0" }]) : new Promise(() => {}),
    ); // a write that never finishes
    const waitUntil = vi.fn();
    const res = await call({}, {}, { waitUntil });
    expect(res.status).toBe(200);
    expect(await saveLabOf(res)).toMatchObject({ forgets: true });
    expect(sqls().filter(isNote)).toHaveLength(1);
    expect(waitUntil).toHaveBeenCalledWith(expect.any(Promise));
  });

  it("never sends the network's hash to the client", async () => {
    serveForgetful();
    const res = await settled({});
    expect(await res.text()).not.toContain(ipHash("203.0.113.7"));
  });

  it("a rule failure does not fail the load: the player is created and told nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockRejectedValue(new Error("connection terminated"));
    m.createPlayer.mockResolvedValue(TREATED);
    const res = await settled({});
    expect(res.status).toBe(200);
    const body = (await res.json()) as { player: { id: string }; saveLab?: SaveLab };
    expect(body.player.id).toBe(TREATED.public_id);
    expect(body.saveLab).toEqual({ arm: "treatment" });
    expect(warn).toHaveBeenCalledWith("[forgetful] rule not read", "connection terminated");
    expect(sqls().filter(isNote)).toHaveLength(0);
    expect(stats()).toEqual(["pow:redeemed:browser"]);
    warn.mockRestore();
  });

  it("a missing index or table (migration 0014 not applied) does not fail the load", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // No index: the rule's read fails, so nothing is flagged.
    m.db.mockRejectedValue(Object.assign(new Error('index "players_created_net_idx" not found'), { code: "42704" }));
    let res = await settled({});
    expect(res.status).toBe(200);
    expect(await saveLabOf(res)).toEqual({ arm: "control" });
    // The index without the table: the player is told, the day is not noted, the stat still counts.
    m.db.mockImplementation(async (sql: string) => {
      if (isRule(sql)) return [{ records: "40", record_days: "9", returned: "2", moves: "0", move_days: "0" }];
      throw Object.assign(new Error('relation "test.forgetful_nets" does not exist'), { code: "42P01" });
    });
    res = await settled({});
    expect(res.status).toBe(200);
    expect(await saveLabOf(res)).toEqual({ arm: "control", forgets: true });
    expect(warn).toHaveBeenCalledWith("[forgetful] network-day not noted", 'relation "test.forgetful_nets" does not exist');
    expect(stats()).toEqual(["pow:redeemed:browser", "pow:redeemed:browser", "save:flagged"]);
    warn.mockRestore();
  });

  it("sends nothing and asks nothing while the experiment is off", async () => {
    SAVE_LAB.enabled = false;
    serveForgetful();
    m.createPlayer.mockResolvedValue(TREATED);
    let res = await settled({}); // a created player
    expect(Object.keys((await res.json()) as object)).not.toContain("saveLab");
    m.sessionPlayer.mockResolvedValue(TREATED);
    res = await settled({}); // a returning one
    expect(Object.keys((await res.json()) as object)).not.toContain("saveLab");
    expect(m.db).not.toHaveBeenCalled();
    expect(stats()).toEqual(["pow:redeemed:browser"]);
  });
});

describe("the Night Jar (jar)", () => {
  type Jar = { planted: { id: string; name: string } | null; setDay: string | null };
  const jarOf = async (res: Response) => ((await res.json()) as { jar?: Jar }).jar;
  /** A player whose public id has `d33` at 0-based index 33, the jar's digit, and `rest` at the other experiments' digits. */
  const withDigit = (d33: string, rest = "0"): PlayerRow => ({ ...freshRow, public_id: `00000000-0000-4000-8000-0000${rest}0${rest}00${d33}00` });
  const TREATED = withDigit("1");
  const CONTROL = withDigit("2");

  const sqls = () => m.db.mock.calls.map((c) => String(c[0]));
  const isJar = (sql: string) => sql === jarSql();
  const NOTHING = { off: false, seq: null, set_day: null, id: null, name: null, emoji: null, description: null, notable: null, depth: null, steps: null, is_starter: null, status: null, image_status: null, image_key: null };
  const GROWING = { ...NOTHING, seq: 3, set_day: "2026-11-06", id: "30", name: "Lamp", emoji: "💡", description: null, notable: false, depth: 3, steps: 4, is_starter: false, status: "active", image_status: "ready", image_key: "0123456789abcdef.webp" };
  /** The jar's read answers `row`; every other statement finds nothing. */
  const serveJar = (row: Record<string, unknown>) => m.db.mockImplementation(async (sql: string) => (isJar(sql) ? [row] : []));

  it("sends an empty jar to a treatment player with nothing growing, from one statement", async () => {
    expect(TREATED.public_id).toBe("00000000-0000-4000-8000-000000000100");
    expect(TREATED.public_id.charAt(NIGHT_JAR.digit)).toBe("1");
    serveJar(NOTHING);
    m.sessionPlayer.mockResolvedValue(TREATED);
    const res = await call({});
    expect(await jarOf(res)).toEqual({ planted: null, setDay: null });
    expect(sqls()).toEqual([jarSql()]); // a returning player's load: the jar's read and nothing else
    expect(m.db.mock.calls[0]![1]).toEqual([TREATED.id]);
  });

  it("sends the growing jar: the planted element and the day it was put in", async () => {
    serveJar(GROWING);
    m.sessionPlayer.mockResolvedValue(TREATED);
    expect(await jarOf(await call({}))).toEqual({
      planted: { id: "30", name: "Lamp", emoji: "💡", img: "/img/30/0123456789abcdef.webp", art: "ready", description: null, notable: false, depth: 3, rarity: "common", starter: false },
      setDay: "2026-11-06",
    });
    // Whatever the library size: the client shows the jar from 25 elements.
    expect(m.db).toHaveBeenCalledTimes(1);
  });

  it("is treatment exactly when the hex digit at index 33 is odd, whatever the other experiments' digits", async () => {
    serveJar(NOTHING);
    for (const [i, d] of [..."0123456789abcdef"].entries()) {
      m.sessionPlayer.mockResolvedValue(withDigit(d));
      const jar = await jarOf(await call({}));
      if (i % 2) expect(jar, d).toEqual({ planted: null, setDay: null });
      else expect(jar, d).toBeUndefined();
    }
    expect([NIGHT_JAR.digit, SAVE_LAB.digit, NEVER_EMPTY.digit]).toEqual([33, 28, 30]);
    m.sessionPlayer.mockResolvedValue(withDigit("0", "1")); // odd at 28 and 30 only
    expect(await jarOf(await call({}))).toBeUndefined();
    m.sessionPlayer.mockResolvedValue(withDigit("1", "1"));
    expect(await jarOf(await call({}))).toEqual({ planted: null, setDay: null });
  });

  it("the control arm gets no field and runs no query", async () => {
    serveJar(GROWING);
    m.sessionPlayer.mockResolvedValue(CONTROL);
    const res = await call({});
    expect(Object.keys((await res.json()) as object)).not.toContain("jar");
    m.sessionPlayer.mockResolvedValue(freshRow); // "pub-20": no hex digit there
    expect(Object.keys((await (await call({})).json()) as object)).not.toContain("jar");
    expect(m.db).not.toHaveBeenCalled();
  });

  it("a player the request creates gets the jar too, and a resumed tab's refresh carries it", async () => {
    serveJar(NOTHING);
    m.createPlayer.mockResolvedValue(TREATED);
    expect(await jarOf(await call({}))).toEqual({ planted: null, setDay: null });
    expect(sqls().filter(isJar)).toHaveLength(1);
    m.sessionPlayer.mockResolvedValue(TREATED);
    serveJar(GROWING);
    expect(await jarOf(await call({ pow: undefined, refresh: true }))).toMatchObject({ planted: { id: "30" }, setDay: "2026-11-06" });
  });

  it("sends no jar while the row 'jar:off' exists", async () => {
    m.sessionPlayer.mockResolvedValue(TREATED);
    serveJar({ ...NOTHING, off: true });
    let res = await call({});
    expect(res.status).toBe(200);
    expect(Object.keys((await res.json()) as object)).not.toContain("jar");
    serveJar({ ...GROWING, off: true }); // a jar that was growing is kept, and not sent
    res = await call({});
    expect(Object.keys((await res.json()) as object)).not.toContain("jar");
  });

  it("a failed read does not fail the load: the player gets everything else and no jar", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockRejectedValue(new Error("connection terminated"));
    m.sessionPlayer.mockResolvedValue(TREATED);
    const res = await call({});
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & { player: { id: string } };
    expect(body.player.id).toBe(TREATED.public_id);
    expect(body).toMatchObject({ library: [], stats: { known: 100 }, saveLab: { arm: "control" } });
    expect(Object.keys(body)).not.toContain("jar");
    expect(warn).toHaveBeenCalledWith("[jar] not read", "connection terminated");
    warn.mockRestore();
  });

  it("a missing table (migration 0015 not applied) does not fail the load", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockImplementation(async (sql: string) => {
      if (isJar(sql)) throw Object.assign(new Error('relation "test.jars" does not exist'), { code: "42P01" });
      return [];
    });
    m.createPlayer.mockResolvedValue(TREATED);
    const res = await call({});
    expect(res.status).toBe(200);
    expect(Object.keys((await res.json()) as object)).not.toContain("jar");
    expect(warn).toHaveBeenCalledWith("[jar] not read", 'relation "test.jars" does not exist');
    warn.mockRestore();
  });

  it("sends nothing and asks nothing while the experiment is off", async () => {
    NIGHT_JAR.enabled = false;
    serveJar(GROWING);
    m.sessionPlayer.mockResolvedValue(TREATED);
    const res = await call({});
    expect(Object.keys((await res.json()) as object)).not.toContain("jar");
    expect(m.db).not.toHaveBeenCalled();
  });

  it("counts nothing: the jar's read is not a stat, a limit or a load of its own", async () => {
    serveJar(GROWING);
    m.sessionPlayer.mockResolvedValue(TREATED);
    await call({});
    expect(m.bumpStat).not.toHaveBeenCalled();
    expect(m.calls).toEqual(["enforce:bootstrap.ip"]);
    expect(m.touchPlayer).toHaveBeenCalledTimes(1);
  });
});

describe("keep", () => {
  const keepOf = async (res: Response) => ((await res.json()) as { keep?: unknown }).keep;
  /** A player whose public id has `d31` at 0-based index 31, keep's digit, and `rest` at the other experiments' digits (28, 30, 33). */
  const withDigit = (d31: string, rest = "0"): PlayerRow => ({ ...freshRow, public_id: `00000000-0000-4000-8000-0000${rest}0${rest}${d31}0${rest}00` });
  const TREATED = withDigit("1");
  const CONTROL = withDigit("2");
  const sqls = () => m.db.mock.calls.map((c) => String(c[0]));
  const isKeep = (sql: string) => sql === keepExcludedSql();
  const stats = () => m.bumpStat.mock.calls.map((c) => c[0] as string);
  /** A load with its after-response work finished. */
  const settled = async (body: Record<string, unknown>) => {
    const waitUntil = vi.fn();
    const res = await call(body, {}, { waitUntil });
    await Promise.all(waitUntil.mock.calls.map((c) => c[0] as Promise<unknown>));
    return res;
  };

  it("sends keep to a treatment player not created on a flagged network-day, from one statement", async () => {
    expect(TREATED.public_id).toBe("00000000-0000-4000-8000-000000010000");
    expect(TREATED.public_id.charAt(KEEP_DOOR.digit)).toBe("1");
    m.sessionPlayer.mockResolvedValue(TREATED);
    expect(await keepOf(await call({}))).toBe(true);
    expect(sqls()).toEqual([keepExcludedSql()]);
    // The player and the UTC day it was created on.
    expect(m.db.mock.calls[0]![1]).toEqual([TREATED.id, "2026-11-01"]);
    expect(keepExcludedSql()).toContain("test.forgetful_nets");
  });

  it("is treatment exactly when the hex digit at index 31 is odd, whatever the other experiments' digits", async () => {
    for (const [i, d] of [..."0123456789abcdef"].entries()) {
      m.sessionPlayer.mockResolvedValue(withDigit(d));
      expect(await keepOf(await call({})), d).toBe(i % 2 ? true : undefined);
    }
    expect([KEEP_DOOR.digit, NIGHT_JAR.digit, SAVE_LAB.digit, NEVER_EMPTY.digit]).toEqual([31, 33, 28, 30]);
    m.sessionPlayer.mockResolvedValue(withDigit("0", "1")); // odd at 28, 30 and 33 only
    m.db.mockClear();
    const res = await call({});
    expect(Object.keys((await res.json()) as object)).not.toContain("keep");
    expect(sqls().filter(isKeep)).toEqual([]);
  });

  it("the control arm gets no field and runs no query, and nobody does while it is switched off", async () => {
    m.sessionPlayer.mockResolvedValue(CONTROL);
    expect(Object.keys((await (await call({})).json()) as object)).not.toContain("keep");
    m.sessionPlayer.mockResolvedValue(freshRow); // "pub-20": no hex digit there
    expect(Object.keys((await (await call({})).json()) as object)).not.toContain("keep");
    KEEP_DOOR.enabled = false;
    m.sessionPlayer.mockResolvedValue(TREATED);
    expect(Object.keys((await (await call({})).json()) as object)).not.toContain("keep");
    expect(m.db).not.toHaveBeenCalled();
  });

  it("never to a player created on a network-day flagged by Not saved, in either of its arms", async () => {
    m.db.mockImplementation(async (sql: string) => (isKeep(sql) ? [{ hit: 1 }] : []));
    m.sessionPlayer.mockResolvedValue(TREATED);
    expect(await keepOf(await call({}))).toBeUndefined();
    m.sessionPlayer.mockResolvedValue({ ...TREATED, public_id: TREATED.public_id.slice(0, 28) + "1" + TREATED.public_id.slice(29) }); // Not saved's treatment too
    expect(await keepOf(await call({}))).toBeUndefined();
  });

  it("never to a player this request creates and tells that its network forgets (its day is noted only after)", async () => {
    m.db.mockImplementation(async (sql: string) =>
      sql.includes("players_created_net_idx") ? [{ records: "40", record_days: "9", returned: "2", moves: "0", move_days: "0" }] : [],
    );
    m.createPlayer.mockResolvedValue(TREATED);
    const res = await call({});
    const body = (await res.json()) as { keep?: unknown; saveLab?: unknown };
    expect(body.saveLab).toEqual({ arm: "control", forgets: true });
    expect(body.keep).toBeUndefined();
    // On a network that keeps its players, a new player gets it.
    m.db.mockImplementation(async () => []);
    clearForgetfulCache();
    expect(await keepOf(await call({}))).toBe(true);
  });

  it("a failed read does not fail the load: the player gets everything else and no keep", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockRejectedValue(new Error("relation forgetful_nets does not exist"));
    m.sessionPlayer.mockResolvedValue(TREATED);
    const res = await call({});
    expect(res.status).toBe(200);
    expect(Object.keys((await res.json()) as object)).not.toContain("keep");
    expect(warn).toHaveBeenCalledWith("[keep] not read", "relation forgetful_nets does not exist");
    warn.mockRestore();
  });

  it("counts a load reached by a bookmark from the card (entry kept), after the response, only in the treatment arm, never for a refresh", async () => {
    m.sessionPlayer.mockResolvedValue(CONTROL);
    await settled({ hint: { entry: "kept" } });
    expect(m.touchPlayer).toHaveBeenLastCalledWith("20", "2026-11-07", { net: NET, standalone: undefined, entry: "kept" });
    expect(stats()).toEqual([]); // the control arm never sees the card
    m.sessionPlayer.mockResolvedValue(TREATED);
    await settled({ hint: { entry: "kept" } });
    expect(stats()).toEqual(["keep:kept"]);
    await settled({ hint: { entry: "direct" } });
    await settled({ pow: undefined, refresh: true, hint: { entry: "kept" } });
    expect(stats()).toEqual(["keep:kept"]);
  });
});

describe("others made yours (made) and the lab secrets' switch (noSecrets)", () => {
  it("sends the counts of a returning player's world firsts, also on a refresh; nothing for one this request creates", async () => {
    m.sessionPlayer.mockResolvedValue(freshRow);
    m.madeFor.mockResolvedValue({ "501": 14 });
    expect(((await (await call({})).json()) as { made?: unknown }).made).toEqual({ "501": 14 });
    expect(m.madeFor).toHaveBeenCalledWith(freshRow.id);
    expect(((await (await call({ pow: undefined, refresh: true })).json()) as { made?: unknown }).made).toEqual({ "501": 14 });
    m.madeFor.mockClear();
    m.sessionPlayer.mockResolvedValue(null);
    expect(Object.keys((await (await call({})).json()) as object)).not.toContain("made");
    expect(m.madeFor).not.toHaveBeenCalled();
  });

  it("carries no field when there is nothing to say, and noSecrets only while they are switched off", async () => {
    m.sessionPlayer.mockResolvedValue(freshRow);
    const keys = Object.keys((await (await call({})).json()) as object);
    expect(keys).not.toContain("made");
    expect(keys).not.toContain("noSecrets");
    m.secretsOff.mockResolvedValue(true);
    expect(((await (await call({})).json()) as { noSecrets?: unknown }).noSecrets).toBe(true);
  });
});

describe("the Ask", () => {
  const askOf = async (res: Response) => ((await res.json()) as { ask?: unknown }).ask;
  /** A library of `n` elements, five of them the starters. */
  const libOf = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: String(1000 + i),
      name: `E${i}`,
      emoji: null,
      description: null,
      notable: false,
      depth: i < 5 ? 0 : 1,
      steps: null,
      is_starter: i < 5,
      status: "active",
      image_status: "missing",
      image_key: null,
      discovered_at: new Date("2026-11-02T00:00:00Z"),
      discovered_by: null,
    }));
  /** A public id whose hex digit at index 29 (the Ask's) is `d`, every other experiment's digit 0. */
  const withDigit = (d: string): PlayerRow => ({ ...freshRow, public_id: `00000000-0000-4000-8000-00000${d}000000` });
  /** What askSql answers for a player well over the bar. */
  const QUALIFIES = { off: false, asked: false, acq_ua_class: "chromeos", switched_away_at: null, days: "3", active_secs: "1800", found: "40" };
  const asks = () => m.db.mock.calls.filter((c) => c[0] === askSql());
  const answer = (row: Record<string, unknown> | null) =>
    m.db.mockImplementation(async (sql: string) => (sql === askSql() ? (row ? [row] : []) : []));

  beforeEach(() => {
    // Old enough, and in none of the other experiments' treatment arms (their digits are 0).
    m.sessionPlayer.mockResolvedValue(withDigit("1"));
    m.lib = libOf(5 + ASK_MIN.discoveries);
    answer(QUALIFIES);
  });

  it("sends ask with the arm of digit 29 to a player over the bar, from one statement", async () => {
    expect([ASK.digit, KEEP_DOOR.digit, NIGHT_JAR.digit, SAVE_LAB.digit, NEVER_EMPTY.digit]).toEqual([29, 31, 33, 28, 30]);
    expect(withDigit("1").public_id.charAt(ASK.digit)).toBe("1");
    expect(await askOf(await call({}))).toEqual({ arm: "b" });
    // Only the Ask's statement: digit 29 puts the player in no other experiment's treatment arm.
    expect(m.db.mock.calls.map((c) => c[0])).toEqual([askSql()]);
    expect(asks()[0]![1]).toEqual(["20"]);
    for (const [d, arm] of [["0", "a"], ["6", "c"], ["f", "d"], ["c", "a"]] as const) {
      m.sessionPlayer.mockResolvedValue(withDigit(d));
      expect(await askOf(await call({})), d).toEqual({ arm });
    }
  });

  it("runs no query below the library gate, for a player under a day old, or while it is off in code", async () => {
    m.lib = libOf(5 + ASK_MIN.discoveries - 1);
    expect(await askOf(await call({}))).toBeUndefined();
    m.lib = libOf(5 + ASK_MIN.discoveries);
    m.sessionPlayer.mockResolvedValue({ ...withDigit("1"), created_at: new Date(Date.now() - 3_600_000) });
    expect(await askOf(await call({}))).toBeUndefined();
    m.sessionPlayer.mockResolvedValue(withDigit("1"));
    ASK.enabled = false;
    expect(await askOf(await call({}))).toBeUndefined();
    m.sessionPlayer.mockResolvedValue(freshRow); // "pub-20": no hex digit there
    ASK.enabled = true;
    expect(await askOf(await call({}))).toBeUndefined();
    expect(asks()).toHaveLength(0);
  });

  it("is absent when switched off, already asked, for a bot, a switched-away player, or one short of any bar", async () => {
    const cases: Record<string, unknown>[] = [
      { off: true },
      { asked: true },
      { acq_ua_class: "bot" },
      { switched_away_at: new Date() },
      { days: String(ASK_MIN.days - 1) },
      { active_secs: String(ASK_MIN.activeSecs - 1) },
      { found: String(ASK_MIN.discoveries - 1) },
    ];
    for (const c of cases) {
      answer({ ...QUALIFIES, ...c });
      expect(await askOf(await call({})), JSON.stringify(c)).toBeUndefined();
    }
    answer(null); // the player row is gone
    expect(await askOf(await call({}))).toBeUndefined();
    answer({ ...QUALIFIES, acq_ua_class: null }); // an unknown platform is asked
    expect(await askOf(await call({}))).toEqual({ arm: "b" });
  });

  it("is absent on a refresh, with no query", async () => {
    expect(await askOf(await call({ pow: undefined, refresh: true }))).toBeUndefined();
    expect(asks()).toHaveLength(0);
  });

  it("a failed read (before migration 0018) does not fail the load: no ask", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.db.mockImplementation(async (sql: string) => {
      if (sql === askSql()) throw new Error('relation "test.feedback" does not exist');
      return [];
    });
    const res = await call({});
    expect(res.status).toBe(200);
    expect(Object.keys((await res.json()) as object)).not.toContain("ask");
    expect(warn).toHaveBeenCalledWith("[ask] not read", 'relation "test.feedback" does not exist');
    warn.mockRestore();
  });
});
