// POST /api/player {action: "school"}: the "Your school today" wall.
import type { Context } from "@netlify/functions";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ElementDTO, PlayerResponse } from "../../src/shared/api.ts";
import { errors, ipHash } from "../http.ts";
import { encodeSession } from "../session.ts";

const m = vi.hoisted(() => ({
  db: vi.fn(),
  enforce: vi.fn(),
  bumpStat: vi.fn(),
  schoolWall: vi.fn(),
  ownedAmong: vi.fn(),
  sweepOldNets: vi.fn(),
}));

vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = []) => m.db(text, params),
  q1: async (text: string, params: unknown[] = []) => ((await m.db(text, params)) as unknown[])[0],
}));
vi.mock("../ratelimit.ts", async (orig) => ({ ...(await orig<typeof import("../ratelimit.ts")>()), enforce: m.enforce, bumpStat: m.bumpStat }));
vi.mock("./school.ts", async (orig) => ({
  ...(await orig<typeof import("./school.ts")>()),
  schoolWall: m.schoolWall,
  ownedAmong: m.ownedAmong,
  sweepOldNets: m.sweepOldNets,
}));

const { playerAction } = await import("./player.ts");

const PLAYER = { id: "77", public_id: "pub-77", legacy_user_id: null, created_at: new Date(), session_version: 1, legacy_import_count: 0 };
const IP = "203.0.113.7";

const el = (id: string, name: string): ElementDTO => ({
  id,
  name,
  emoji: "✨",
  img: null,
  art: "missing",
  description: null,
  notable: false,
  depth: 3,
  rarity: "common",
  starter: false,
});
const WALL = { players: 14, discoveries: 212, firsts: 9, elements: [el("30", "Geyser"), el("20", "Cloud"), el("10", "Steam")] };

/** A day that is "today" somewhere whenever the test runs. */
const today = () => new Date().toISOString().slice(0, 10);

const send = (body: unknown, opts: { cookie?: boolean } = {}) =>
  playerAction(
    new Request("https://alchemy.test/api/player", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ia-client": "1",
        ...(opts.cookie === false ? {} : { cookie: `ia_session=${encodeSession("77", 1)}` }),
      },
      body: JSON.stringify(body),
    }),
    { ip: IP } as Context,
  );

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
});

beforeEach(() => {
  vi.clearAllMocks();
  m.db.mockResolvedValue([PLAYER]); // the session's player row
  m.enforce.mockResolvedValue(undefined);
  m.bumpStat.mockResolvedValue(undefined);
  m.sweepOldNets.mockResolvedValue(undefined);
  m.schoolWall.mockResolvedValue(WALL);
  m.ownedAmong.mockResolvedValue(new Set(["20"]));
});

describe('POST /api/player {action: "school"}', () => {
  it("requires a session", async () => {
    await expect(send({ action: "school", clientDate: today() }, { cookie: false })).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    m.db.mockResolvedValue([{ ...PLAYER, session_version: 2 }]); // a revoked cookie
    await expect(send({ action: "school", clientDate: today() })).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    expect(m.enforce).not.toHaveBeenCalled();
    expect(m.schoolWall).not.toHaveBeenCalled();
  });

  it("answers the wall for the request's network and the player's local day, with this player's marks", async () => {
    const res = await send({ action: "school", clientDate: today() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Extract<PlayerResponse, { action: "school" }>;
    expect(body).toMatchObject({ ok: true, action: "school", players: 14, discoveries: 212, firsts: 9 });
    expect(body.elements.map((e) => [e.name, e.owned])).toEqual([
      ["Geyser", false],
      ["Cloud", true],
      ["Steam", false],
    ]);
    expect(m.schoolWall).toHaveBeenCalledWith(today(), ipHash(IP));
    expect(m.ownedAmong).toHaveBeenCalledWith("77", ["30", "20", "10"]);
  });

  it("never sends a network hash or anything about another player", async () => {
    const res = await send({ action: "school", clientDate: today() });
    const text = await res.text();
    expect(text).not.toContain(ipHash(IP));
    expect(Object.keys(JSON.parse(text) as object).sort()).toEqual(["action", "discoveries", "elements", "firsts", "ok", "players"]);
  });

  it("refuses with a clear error when the network is not a school today", async () => {
    m.schoolWall.mockResolvedValue(null);
    await expect(send({ action: "school", clientDate: today() })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
      message: "This network is not a school lab today.",
    });
    expect(m.ownedAmong).not.toHaveBeenCalled();
    expect(m.bumpStat).not.toHaveBeenCalled(); // school:opened counts only walls that passed the rule
  });

  it("counts school:opened for a wall that passed the rule", async () => {
    await send({ action: "school", clientDate: today() });
    expect(m.bumpStat.mock.calls.map((c) => c[0])).toEqual(["school:opened"]);
  });

  it("is limited per player (60 an hour), before the wall is read", async () => {
    await send({ action: "school", clientDate: today() });
    expect(m.enforce).toHaveBeenCalledWith([{ limit: expect.objectContaining({ name: "school.player", limit: 60, windowMs: 3_600_000 }), subject: "77" }]);

    m.schoolWall.mockClear();
    m.enforce.mockRejectedValue(errors.rateLimited(120_000, "school.player"));
    await expect(send({ action: "school", clientDate: today() })).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      extra: { limit: "school.player", retryAfterMs: 120_000 },
    });
    expect(m.schoolWall).not.toHaveBeenCalled();
  });

  it("falls back to today (UTC) for an implausible client date, and rejects a missing one", async () => {
    await send({ action: "school", clientDate: "1999-01-01" });
    expect(m.schoolWall).toHaveBeenLastCalledWith(today(), ipHash(IP));
    await expect(send({ action: "school" })).rejects.toMatchObject({ status: 400, code: "bad_request" });
  });

  it("gives the lazy sweep of old networks a chance on every wall, without waiting for it", async () => {
    m.sweepOldNets.mockReturnValue(new Promise(() => {})); // a sweep that never finishes
    const res = await send({ action: "school", clientDate: today() });
    expect(res.status).toBe(200);
    expect(m.sweepOldNets).toHaveBeenCalledTimes(1);
  });

  it("leaves the other actions alone", async () => {
    const res = await send({ action: "transfer-code" });
    expect(await res.json()).toMatchObject({ ok: true, action: "transfer-code" });
    expect(m.schoolWall).not.toHaveBeenCalled();
  });
});
