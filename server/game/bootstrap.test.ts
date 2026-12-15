import type { Context } from "@netlify/functions";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
  dailyChallenge: vi.fn(),
  calls: [] as string[],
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
  library: async () => [],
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

const { bootstrap } = await import("./bootstrap.ts");
const { ipHash } = await import("../http.ts");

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

const call = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  bootstrap(
    new Request("https://alchemy.test/api/bootstrap", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ia-client": "1", ...headers },
      body: JSON.stringify({ clientDate: "2026-11-07", pow: { salt: "s", nonce: "n" }, ...body }),
    }),
    { ip: "203.0.113.7" } as Context,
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
  m.dailyChallenge.mockResolvedValue(null);
  m.importLegacy.mockResolvedValue({ imported: 2, skipped: 0 });
  m.legacyPlayerExists.mockResolvedValue(false);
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
    expect(stats()).toEqual(["pow:issued:browser", "pow:issued:bot", "pow:issued:browser"]);
  });

  it("counts a redemption, once", async () => {
    await call({});
    expect(stats()).toEqual(["pow:redeemed:browser"]);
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
    expect(stats()).toEqual(["pow:issued:browser"]);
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
});
