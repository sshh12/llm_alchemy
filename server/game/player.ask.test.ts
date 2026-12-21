// POST /api/player {action: "ask-shown" | "ask-sent" | "ask-dismiss"}: the Ask (server/game/feedback.ts),
// against an in-memory feedback table and meta switch.
import type { Context } from "@netlify/functions";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerResponse } from "../../src/shared/api.ts";
import { errors } from "../http.ts";
import { encodeSession } from "../session.ts";

interface FeedbackRow {
  player_id: string;
  day: string;
  arm: string;
  outcome: string;
  opened: boolean;
  chip: string | null;
  body: string | null;
  body_len: number | null;
  scrubbed: number;
  flagged: boolean;
  discoveries: number;
  days_active: number;
  active_mins: number;
  device: string | null;
  school: boolean;
}

const m = vi.hoisted(() => ({
  db: vi.fn(),
  enforce: vi.fn(),
  bumpStat: vi.fn(),
  schoolFor: vi.fn(),
  feedback: new Map<string, FeedbackRow>(),
  meta: new Set<string>(),
  /** What askSql reads about the player besides the switch and the row. */
  player: { acq_ua_class: "chromeos" as string | null, switched_away_at: null as Date | null, days: "4", active_secs: "2400", found: "57" },
  publicId: "",
}));

vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = []) => m.db(text, params),
  q1: async (text: string, params: unknown[] = []) => ((await m.db(text, params)) as unknown[])[0],
}));
vi.mock("../ratelimit.ts", async (orig) => ({ ...(await orig<typeof import("../ratelimit.ts")>()), enforce: m.enforce, bumpStat: m.bumpStat }));
vi.mock("./school.ts", async (orig) => ({ ...(await orig<typeof import("./school.ts")>()), schoolFor: m.schoolFor }));

const { playerAction } = await import("./player.ts");
const { ASK } = await import("./arm.ts");
const { askSql, REMOVED } = await import("./feedback.ts");
const { LIMITS } = await import("../ratelimit.ts");

/** Digit 29 is 1: arm b. Every other experiment's digit is 0. */
const ARM_B = "00000000-0000-4000-8000-000001000000";
/** Digit 29 is e: arm c. */
const ARM_C = "00000000-0000-4000-8000-00000e000000";

/** The fake database: the session's player row, askSql, and the feedback statements. */
async function fakeDb(text: string, params: unknown[]): Promise<unknown[]> {
  const id = String(params[0]);
  if (text.includes("FROM test.players WHERE id = $1") && !text.includes("test.feedback")) {
    return [{ id, public_id: m.publicId, legacy_user_id: null, created_at: new Date("2026-12-01T00:00:00Z"), session_version: 1, legacy_import_count: 0 }];
  }
  if (text === askSql()) return [{ off: m.meta.has("ask:off"), asked: m.feedback.has(id), ...m.player }];
  if (text.includes("INSERT INTO test.feedback")) {
    if (m.feedback.has(id)) return [];
    const [, day, arm, discoveries, days_active, active_mins, device, school] = params as [string, string, string, number, number, number, string | null, boolean];
    m.feedback.set(id, { player_id: id, day, arm, outcome: "shown", opened: false, chip: null, body: null, body_len: null, scrubbed: 0, flagged: false, discoveries, days_active, active_mins, device, school });
    return [{ id: "uuid-1" }];
  }
  if (text.includes("UPDATE test.feedback") && text.includes("SET body = NULL")) return [];
  if (text.includes("UPDATE test.feedback")) {
    const row = m.feedback.get(id);
    expect(text).toContain("key = 'ask:off'");
    if (!row || m.meta.has("ask:off")) return [];
    if (text.includes("AND outcome = 'sent' AND body_len IS NULL AND chip IS NOT NULL")) {
      if (row.outcome !== "sent" || row.body_len !== null || row.chip === null) return [];
      const [, body, body_len, scrubbed, flagged] = params as [string, string, number, number, boolean];
      Object.assign(row, { body, body_len, scrubbed, flagged });
      return [{ arm: row.arm }];
    }
    if (row.outcome !== "shown") return [];
    if (text.includes("outcome = 'sent'")) {
      const [, chip, body, body_len, scrubbed, flagged] = params as [string, string | null, string | null, number | null, number, boolean];
      Object.assign(row, { outcome: "sent", opened: true, chip, body, body_len, scrubbed, flagged });
      return [{ arm: row.arm }];
    }
    const how = params[1] as string;
    Object.assign(row, { outcome: how === "timeout" ? "timeout" : "dismissed", opened: how === "write" });
    return [{ arm: row.arm, outcome: row.outcome }];
  }
  throw new Error(`unexpected statement: ${text}`);
}

const send = (body: unknown, opts: { context?: Partial<Context> } = {}) =>
  playerAction(
    new Request("https://alchemy.test/api/player", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ia-client": "1", cookie: `ia_session=${encodeSession("77", 1)}` },
      body: JSON.stringify(body),
    }),
    { ip: "203.0.113.7", ...opts.context } as Context,
  );
const json = async (res: Promise<Response>) => (await (await res).json()) as PlayerResponse;
const stats = () => m.bumpStat.mock.calls.map((c) => c[0] as string);
const SHOWN = { action: "ask-shown", clientDate: "2026-12-19" };

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
});

// The tests' client day is 2026-12-19: the server checks a client's day against its own clock.
afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-19T18:00:00Z"));
  vi.clearAllMocks();
  ASK.enabled = true;
  ASK.wording = null; // the draw by digit; it ships with one wording for everyone (arm.test.ts)
  m.feedback.clear();
  m.meta.clear();
  m.player = { acq_ua_class: "chromeos", switched_away_at: null, days: "4", active_secs: "2400", found: "57" };
  m.publicId = ARM_B;
  m.db.mockImplementation(fakeDb);
  m.enforce.mockResolvedValue(undefined);
  m.bumpStat.mockResolvedValue(undefined);
  m.schoolFor.mockResolvedValue(null);
});

describe('POST /api/player {action: "ask-shown"}', () => {
  it("writes the player's one row once: the second call answers first: false, and only the first is counted", async () => {
    expect(await json(send(SHOWN))).toEqual({ ok: true, action: "ask-shown", first: true });
    expect(await json(send(SHOWN))).toEqual({ ok: true, action: "ask-shown", first: false });
    expect(stats()).toEqual(["ask:shown:b"]);
    expect(m.feedback.get("77")).toMatchObject({ day: "2026-12-19", arm: "b", outcome: "shown", discoveries: 57, days_active: 4, active_mins: 40, device: "chromeos", school: false });
    expect(m.enforce).toHaveBeenCalledWith([{ limit: LIMITS.askPlayer, subject: "77" }]);
    expect(LIMITS.askPlayer).toMatchObject({ name: "ask.player", limit: 6 });
  });

  it("takes the arm from the public id, whatever the client sends", async () => {
    m.publicId = ARM_C;
    expect(await json(send({ ...SHOWN, arm: "a" }))).toMatchObject({ first: true });
    expect(m.feedback.get("77")!.arm).toBe("c");
    expect(stats()).toEqual(["ask:shown:c"]);
  });

  it("keeps whether the network counted as a school that day", async () => {
    m.schoolFor.mockResolvedValue({ players: 12 });
    await send(SHOWN);
    expect(m.feedback.get("77")!.school).toBe(true);
    expect(m.schoolFor).toHaveBeenCalledWith("2026-12-19", expect.any(String));
  });

  it("answers 404 and writes nothing while off in code (no query, no limit), while ask:off is set, and for a player under the bar", async () => {
    ASK.enabled = false;
    await expect(send(SHOWN)).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(m.enforce).not.toHaveBeenCalled();
    ASK.enabled = true;
    m.meta.add("ask:off");
    await expect(send(SHOWN)).rejects.toMatchObject({ status: 404 });
    m.meta.clear();
    for (const short of [{ found: "39" }, { days: "2" }, { active_secs: "1799" }, { acq_ua_class: "bot" }, { switched_away_at: new Date() }]) {
      m.player = { ...m.player, ...short } as typeof m.player;
      await expect(send(SHOWN), JSON.stringify(short)).rejects.toMatchObject({ status: 404 });
      m.player = { acq_ua_class: "chromeos", switched_away_at: null, days: "4", active_secs: "2400", found: "57" };
    }
    m.publicId = "pub-77"; // no hex digit at 29
    await expect(send(SHOWN)).rejects.toMatchObject({ status: 404 });
    expect(m.feedback.size).toBe(0);
    expect(stats()).toEqual([]);
  });

  it("a player over the limit is refused before anything is written", async () => {
    m.enforce.mockRejectedValue(errors.rateLimited(60_000));
    await expect(send(SHOWN)).rejects.toMatchObject({ status: 429 });
    expect(m.feedback.size).toBe(0);
  });
});

describe('POST /api/player {action: "ask-sent"}', () => {
  it("stores the scrubbed text and the chip, and counts sent, text and the chip", async () => {
    await send(SHOWN);
    m.bumpStat.mockClear();
    const res = await json(send({ action: "ask-sent", clientDate: "2026-12-19", chip: "friends", text: "Play with friends: race mode, add me @cool_kid" }));
    expect(res).toEqual({ ok: true, action: "ask-sent" });
    expect(m.feedback.get("77")).toMatchObject({ outcome: "sent", opened: true, chip: "friends", body: `race mode, add me ${REMOVED}`, scrubbed: 1, flagged: true });
    expect(m.feedback.get("77")!.body_len).toBe(`race mode, add me ${REMOVED}`.length);
    expect(stats().sort()).toEqual(["ask:chip:friends", "ask:sent:b", "ask:text:b"]);
  });

  it("a chip with nothing added stores no text, and is not counted as a text answer", async () => {
    await send(SHOWN);
    m.bumpStat.mockClear();
    await send({ action: "ask-sent", clientDate: "2026-12-19", chip: "make", text: "More things to make: " });
    expect(m.feedback.get("77")).toMatchObject({ outcome: "sent", chip: "make", body: null, body_len: null });
    expect(stats().sort()).toEqual(["ask:chip:make", "ask:sent:b"]);
  });

  it("a chip stored at its tap takes words once afterwards: the same answer, counted once", async () => {
    await send(SHOWN);
    m.bumpStat.mockClear();
    const chip = { action: "ask-sent", clientDate: "2026-12-19", chip: "friends" };
    await send(chip);
    await send({ ...chip, text: "race mode @cool_kid" });
    expect(m.feedback.get("77")).toMatchObject({ outcome: "sent", chip: "friends", body: `race mode ${REMOVED}`, scrubbed: 1, flagged: true });
    expect(stats().sort()).toEqual(["ask:chip:friends", "ask:sent:b", "ask:text:b"]);
    // Neither more words nor the chip again.
    await expect(send({ ...chip, text: "something else" })).rejects.toMatchObject({ status: 404 });
    await expect(send(chip)).rejects.toMatchObject({ status: 404 });
    expect(m.feedback.get("77")!.body).toBe(`race mode ${REMOVED}`);
  });

  it("refuses an answer with neither text nor chip, and text over 1,000 characters, with a 400", async () => {
    await send(SHOWN);
    await expect(send({ action: "ask-sent", clientDate: "2026-12-19" })).rejects.toMatchObject({ status: 400, code: "bad_request" });
    await expect(send({ action: "ask-sent", clientDate: "2026-12-19", text: "   \n " })).rejects.toMatchObject({ status: 400 });
    await expect(send({ action: "ask-sent", clientDate: "2026-12-19", text: "a".repeat(1001) })).rejects.toMatchObject({ status: 400 });
    await expect(send({ action: "ask-sent", clientDate: "2026-12-19", chip: "pets" })).rejects.toMatchObject({ status: 400 });
    expect(m.feedback.get("77")!.outcome).toBe("shown");
    expect(await json(send({ action: "ask-sent", clientDate: "2026-12-19", text: "a".repeat(1000) }))).toEqual({ ok: true, action: "ask-sent" });
    expect(m.feedback.get("77")!.body_len).toBe(1000);
  });

  it("answers 404 with no row, after a dismiss, to a second send, and while ask:off is set", async () => {
    const answer = { action: "ask-sent", clientDate: "2026-12-19", text: "more pets" };
    await expect(send(answer)).rejects.toMatchObject({ status: 404 });
    await send(SHOWN);
    m.meta.add("ask:off");
    await expect(send(answer)).rejects.toMatchObject({ status: 404 });
    m.meta.clear();
    await send(answer);
    await expect(send(answer)).rejects.toMatchObject({ status: 404 });
    expect(m.feedback.get("77")!.body).toBe("more pets");
    m.feedback.clear();
    await send(SHOWN);
    await send({ action: "ask-dismiss", how: "close" });
    await expect(send(answer)).rejects.toMatchObject({ status: 404 });
    expect(m.feedback.get("77")!.outcome).toBe("dismissed");
  });

  it("leaves the retention sweep to bootstrap (it must run while the Ask is off too)", async () => {
    await send(SHOWN);
    const waitUntil = vi.fn();
    await send({ action: "ask-sent", clientDate: "2026-12-19", text: "more pets" }, { context: { waitUntil } });
    expect(waitUntil).not.toHaveBeenCalled();
  });
});

describe('POST /api/player {action: "ask-dismiss"}', () => {
  it("close and write are dismisses (write reached the sheet), timeout is its own; each counted by arm", async () => {
    for (const [how, outcome, opened, stat] of [
      ["close", "dismissed", false, "ask:dismissed:b"],
      ["write", "dismissed", true, "ask:dismissed:b"],
      ["timeout", "timeout", false, "ask:timeout:b"],
    ] as const) {
      m.feedback.clear();
      await send(SHOWN);
      m.bumpStat.mockClear();
      expect(await json(send({ action: "ask-dismiss", how }))).toEqual({ ok: true, action: "ask-dismiss" });
      expect(m.feedback.get("77"), how).toMatchObject({ outcome, opened });
      expect(stats()).toEqual([stat]);
    }
  });

  it("is final: a second dismiss, or one with no row, is a 404; an unknown way is a 400", async () => {
    await expect(send({ action: "ask-dismiss", how: "close" })).rejects.toMatchObject({ status: 404 });
    await send(SHOWN);
    await send({ action: "ask-dismiss", how: "close" });
    await expect(send({ action: "ask-dismiss", how: "timeout" })).rejects.toMatchObject({ status: 404 });
    await expect(send({ action: "ask-dismiss", how: "later" })).rejects.toMatchObject({ status: 400 });
    expect(m.feedback.get("77")!.outcome).toBe("dismissed");
  });
});
