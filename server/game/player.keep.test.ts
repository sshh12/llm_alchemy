// POST /api/player {action: "keep"}: the "Keep" counters (server/game/keep.ts).
import type { Context } from "@netlify/functions";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerResponse } from "../../src/shared/api.ts";
import { errors } from "../http.ts";
import { encodeSession } from "../session.ts";

const m = vi.hoisted(() => ({ db: vi.fn(), enforce: vi.fn(), bumpStat: vi.fn() }));

vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = []) => m.db(text, params),
  q1: async (text: string, params: unknown[] = []) => ((await m.db(text, params)) as unknown[])[0],
}));
vi.mock("../ratelimit.ts", async (orig) => ({ ...(await orig<typeof import("../ratelimit.ts")>()), enforce: m.enforce, bumpStat: m.bumpStat }));

const { playerAction } = await import("./player.ts");
const { KEEP_DOOR } = await import("./arm.ts");
const { LIMITS } = await import("../ratelimit.ts");

/** Odd at index 31 (keep's digit): the treatment arm. */
const TREATED = "00000000-0000-4000-8000-000000010000";
/** Even there, odd at the other experiments' digits (28, 30, 33). */
const CONTROL = "00000000-0000-4000-8000-000010100100";
const player = (publicId: string) => ({ id: "77", public_id: publicId, legacy_user_id: null, created_at: new Date(), session_version: 1, legacy_import_count: 0 });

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
    { ip: "203.0.113.7" } as Context,
  );

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
});

beforeEach(() => {
  vi.clearAllMocks();
  KEEP_DOOR.enabled = true;
  m.db.mockResolvedValue([player(TREATED)]); // the session's player row
  m.enforce.mockResolvedValue(undefined);
  m.bumpStat.mockResolvedValue(undefined);
});

describe('POST /api/player {action: "keep"}', () => {
  it("adds each moment to the day's total for a treatment player, charging its limit", async () => {
    for (const event of ["card", "ctrl_d", "offer", "installed"] as const) {
      const res = await send({ action: "keep", event });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, action: "keep" } satisfies PlayerResponse);
    }
    expect(m.bumpStat.mock.calls.map((c) => c[0])).toEqual(["keep:card", "keep:ctrl_d", "keep:offer", "keep:installed"]);
    expect(m.enforce).toHaveBeenCalledWith([{ limit: LIMITS.keepPlayer, subject: "77" }]);
    expect(LIMITS.keepPlayer).toMatchObject({ name: "keep.player", limit: 10 });
    // Only the session's player row is read: nothing about the player is written.
    expect(m.db).toHaveBeenCalledTimes(4);
  });

  it("answers 404 to the control arm and while it is switched off, with no limit charged and nothing counted", async () => {
    m.db.mockResolvedValue([player(CONTROL)]);
    await expect(send({ action: "keep", event: "card" })).rejects.toMatchObject({ status: 404, code: "not_found" });
    KEEP_DOOR.enabled = false;
    m.db.mockResolvedValue([player(TREATED)]);
    await expect(send({ action: "keep", event: "card" })).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(m.enforce).not.toHaveBeenCalled();
    expect(m.bumpStat).not.toHaveBeenCalled();
  });

  it("requires a session, and refuses an event it does not know", async () => {
    await expect(send({ action: "keep", event: "card" }, { cookie: false })).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    await expect(send({ action: "keep", event: "kept" })).rejects.toMatchObject({ status: 400 });
    await expect(send({ action: "keep" })).rejects.toMatchObject({ status: 400 });
    expect(m.bumpStat).not.toHaveBeenCalled();
  });

  it("a player over the limit is refused before anything is counted", async () => {
    m.enforce.mockRejectedValue(errors.rateLimited(60_000));
    await expect(send({ action: "keep", event: "card" })).rejects.toMatchObject({ status: 429 });
    expect(m.bumpStat).not.toHaveBeenCalled();
  });
});
