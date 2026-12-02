import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LAB_KEY_WORDS, labKeyToWords, wordsToLabKey } from "../../src/shared/labKeyWords.ts";
import { SESSION_COOKIE, decodeSession, encodeSession, encodeTransferCode } from "../session.ts";

interface FakePlayer {
  id: string;
  session_version: number;
  lab_key: string | null;
  lab_key_used_at: Date | null;
  switched_away_at: Date | null;
  /** Has a discovery that is not a starter. */
  made: boolean;
}

// An in-memory players table behind the statements /api/player sends.
const m = vi.hoisted(() => ({
  players: new Map<string, FakePlayer>(),
  /** Every statement, in order. */
  sql: [] as string[],
  enforce: vi.fn(),
  bumpStat: vi.fn(),
  randomInt: vi.fn(),
}));

// The two statements with a rule in them, matched in full so the rule cannot be dropped unseen.
const REDEEM_SQL =
  "UPDATE test.players SET lab_key_used_at = CASE WHEN id = $2::INT8 AND session_version = $3::INT8 THEN lab_key_used_at ELSE now() END WHERE lab_key = $1::INT8 RETURNING id, session_version";
const MARK_SQL =
  "UPDATE test.players SET switched_away_at = now() WHERE id = $1 AND switched_away_at IS NULL AND NOT EXISTS (SELECT 1 FROM test.discoveries d WHERE d.player_id = $1 AND d.source <> 'starter')";

function runSql(text: string, params: unknown[] = []): unknown[] {
  m.sql.push(text.replace(/\s+/g, " ").trim());
  const sql = m.sql.at(-1)!;
  const byId = () => m.players.get(String(params[0]));
  if (/^SELECT id, public_id.* FROM test\.players WHERE id = \$1$/.test(sql)) {
    const p = byId();
    return p ? [{ id: p.id, public_id: `pub-${p.id}`, legacy_user_id: null, created_at: new Date(0), session_version: p.session_version, legacy_import_count: 0 }] : [];
  }
  if (sql === "SELECT lab_key FROM test.players WHERE id = $1") {
    const p = byId();
    return p ? [{ lab_key: p.lab_key }] : [];
  }
  if (sql.startsWith("UPDATE test.players SET lab_key = COALESCE(lab_key, $2::INT8) WHERE id = $1")) {
    const p = byId();
    if (!p) return [];
    const key = String(params[1]);
    if (p.lab_key === null) {
      // players_lab_key_idx
      if ([...m.players.values()].some((o) => o.lab_key === key)) throw Object.assign(new Error("duplicate key value"), { code: "23505" });
      p.lab_key = key;
    }
    return [{ lab_key: p.lab_key }];
  }
  if (sql === REDEEM_SQL) {
    const p = [...m.players.values()].find((o) => o.lab_key === String(params[0]));
    if (!p) return [];
    // The CASE: a session that is already this player, at its current version, is not stamped.
    const own = params[1] != null && p.id === String(params[1]) && p.session_version === Number(params[2]);
    if (!own) p.lab_key_used_at = new Date();
    return [{ id: p.id, session_version: p.session_version }];
  }
  if (sql === "SELECT lab_key_used_at FROM test.players WHERE id = $1") {
    const p = byId();
    return p ? [{ lab_key_used_at: p.lab_key_used_at }] : [];
  }
  if (sql === MARK_SQL) {
    const p = byId();
    if (p && !p.switched_away_at && !p.made) p.switched_away_at = new Date();
    return [];
  }
  if (/^(DELETE FROM|INSERT INTO) test\.discoveries/.test(sql)) return [];
  throw new Error(`unexpected SQL: ${sql}`);
}

vi.mock("../db.ts", () => ({
  t: (name: string) => `test.${name}`,
  q: async (text: string, params?: unknown[]) => runSql(text, params),
  q1: async (text: string, params?: unknown[]) => runSql(text, params)[0],
  withTx: async (fn: (c: object) => Promise<unknown>) => fn({}),
}));
vi.mock("../ratelimit.ts", async (orig) => ({ ...(await orig<typeof import("../ratelimit.ts")>()), enforce: m.enforce, bumpStat: m.bumpStat }));
vi.mock("node:crypto", async (orig) => {
  const real = await orig<typeof import("node:crypto")>();
  return { ...real, default: real, randomInt: m.randomInt };
});

const { playerAction } = await import("./player.ts");

const A = "101";
const B = "202";
const A_KEY = 123_456_789_012;
const NOW = Date.parse("2026-12-07T15:00:00Z");
const HOUR = 3_600_000;

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  m.sql.length = 0;
  m.players.clear();
  for (const id of [A, B]) m.players.set(id, { id, session_version: 1, lab_key: null, lab_key_used_at: null, switched_away_at: null, made: false });
  m.enforce.mockResolvedValue(undefined);
  m.bumpStat.mockResolvedValue(undefined);
  m.randomInt.mockReturnValue(A_KEY);
});

afterEach(() => {
  vi.useRealTimers();
});

/** POST as player `as` (no cookie without it). `version`: the cookie is signed at this session_version, not the current one. */
const send = (body: unknown, as?: string, version?: number) =>
  playerAction(
    new Request("https://alchemy.test/api/player", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-ia-client": "1",
        ...(as ? { cookie: `${SESSION_COOKIE}=${encodeSession(as, version ?? m.players.get(as)?.session_version ?? 1)}` } : {}),
      },
      body: JSON.stringify(body),
    }),
    { ip: "203.0.113.7" } as never,
  );

/** The handler's failure, as route() would answer it. */
const failure = async (p: Promise<Response>) => {
  const e = (await p.then(
    () => null,
    (err: unknown) => err,
  )) as { status: number; code: string; message: string } | null;
  if (!e) throw new Error("expected the action to be refused");
  return { status: e.status, code: e.code, message: e.message };
};

/** The player a response's session cookie names. */
const cookiePlayer = (res: Response) => {
  const cookie = res.headers.get("set-cookie") ?? "";
  const value = new RegExp(`^${SESSION_COOKIE}=([^;]+)`).exec(cookie)?.[1] ?? "";
  return decodeSession(value)?.p ?? null;
};

/** Player A's key, issued. */
async function issueA(): Promise<string[]> {
  const res = await send({ action: "lab-key" }, A);
  return ((await res.json()) as { words: string[] }).words;
}

describe("lab-key", () => {
  it("needs a session", async () => {
    expect(await failure(send({ action: "lab-key" }))).toMatchObject({ status: 401, code: "unauthorized" });
    expect(m.players.get(A)!.lab_key).toBeNull();
  });

  it("makes four list words from 40 random bits, and gives the same four every time", async () => {
    const res = await send({ action: "lab-key" }, A);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; action: string; words: string[] };
    expect(body).toEqual({ ok: true, action: "lab-key", words: labKeyToWords(A_KEY) });
    expect(body.words.every((w) => LAB_KEY_WORDS.includes(w))).toBe(true);
    expect(m.randomInt).toHaveBeenCalledWith(2 ** 40);
    expect(m.players.get(A)!.lab_key).toBe(String(A_KEY));
    expect(res.headers.get("set-cookie")).toBeNull();

    m.randomInt.mockReturnValue(999); // never drawn again
    expect(await issueA()).toEqual(body.words);
    expect(await issueA()).toEqual(body.words);
    expect(m.randomInt).toHaveBeenCalledTimes(1);
    expect(m.bumpStat.mock.calls).toEqual([["labkey:issued"]]);
    expect(m.enforce).toHaveBeenCalledWith([{ limit: expect.objectContaining({ name: "labkey.player", limit: 30 }), subject: A }]);
  });

  it("draws again when another player already holds the key", async () => {
    m.players.get(B)!.lab_key = String(A_KEY);
    m.randomInt.mockReturnValueOnce(A_KEY).mockReturnValueOnce(A_KEY).mockReturnValue(777);
    expect(await issueA()).toEqual(labKeyToWords(777));
    expect(m.randomInt).toHaveBeenCalledTimes(3);
    expect(m.players.get(A)!.lab_key).toBe("777");
    expect(m.players.get(B)!.lab_key).toBe(String(A_KEY));
    expect(m.bumpStat.mock.calls).toEqual([["labkey:issued"]]);
  });

  it("gives up, without naming the key, when no draw is free", async () => {
    m.players.get(B)!.lab_key = String(A_KEY);
    const e = (await send({ action: "lab-key" }, A).catch((err: unknown) => err)) as Error;
    expect(e).toBeInstanceOf(Error);
    expect(e.message).not.toContain(String(A_KEY));
    expect(m.randomInt).toHaveBeenCalledTimes(5);
    expect(m.players.get(A)!.lab_key).toBeNull();
    expect(m.bumpStat).not.toHaveBeenCalled();
  });

  it("keeps the key that was stored first when two first requests race", async () => {
    // The row gained a key between this request's read and its write.
    const realGet = m.players.get.bind(m.players);
    let reads = 0;
    vi.spyOn(m.players, "get").mockImplementation((id: string) => {
      const p = realGet(id);
      if (p && id === A && ++reads === 3) p.lab_key = "555"; // 1: session, 2: SELECT lab_key, 3: the UPDATE
      return p;
    });
    expect(await issueA()).toEqual(labKeyToWords(555));
    expect(m.bumpStat).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("redeem-key", () => {
  it("opens the lab with messy typing and no session, with the same cookie a transfer code gives", async () => {
    const words = await issueA();
    vi.clearAllMocks();
    const res = await send({ action: "redeem-key", words: [`  ${words[0]!.toLowerCase()} `, `${words[1]}   ${words[2]!.toLowerCase()}`, ` ${words[3]}\n`] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, action: "redeem-key" });
    expect(cookiePlayer(res)).toBe(A);
    expect(m.players.get(A)!.lab_key_used_at).toEqual(new Date(NOW));
    expect(m.bumpStat.mock.calls).toEqual([["labkey:redeemed"]]);
    expect(m.enforce).toHaveBeenCalledWith([{ limit: expect.objectContaining({ name: "labkey.redeem.ip", limit: 150 }), subject: expect.stringMatching(/^[\w-]{22}$/) }]);

    // Byte for byte the cookie of the transfer redeem (the clock is frozen, so `t` matches too).
    const transfer = await send({ action: "redeem", code: encodeTransferCode(A, 1) });
    expect(res.headers.get("set-cookie")).toBe(transfer.headers.get("set-cookie"));
    expect(res.headers.get("set-cookie")).toMatch(/; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=34560000$/);
  });

  it("flags the browser's throwaway player (starters only) as switched away, like a transfer", async () => {
    const words = await issueA();
    const res = await send({ action: "redeem-key", words }, B);
    expect(cookiePlayer(res)).toBe(A);
    expect(m.players.get(B)!.switched_away_at).toEqual(new Date(NOW));
    expect(m.players.get(A)!.switched_away_at).toBeNull();
    // Your own key on your own browser: nothing to switch away from.
    await send({ action: "redeem-key", words }, A);
    expect(m.players.get(A)!.switched_away_at).toBeNull();
  });

  it("never flags a lab that has made something: a visit to a classmate's lab and back flags nobody", async () => {
    for (const p of m.players.values()) p.made = true;
    const wordsA = await issueA();
    m.randomInt.mockReturnValue(777);
    const wordsB = ((await (await send({ action: "lab-key" }, B)).json()) as { words: string[] }).words;

    expect(cookiePlayer(await send({ action: "redeem-key", words: wordsA }, B))).toBe(A); // B visits A
    expect(cookiePlayer(await send({ action: "redeem-key", words: wordsB }, A))).toBe(B); // and goes back
    expect(m.players.get(A)!.switched_away_at).toBeNull();
    expect(m.players.get(B)!.switched_away_at).toBeNull();
    // Both leaves were put to the rule (MARK_SQL), and both count as redemptions.
    expect(m.sql.filter((s) => s === MARK_SQL)).toHaveLength(2);
    expect(m.bumpStat.mock.calls.filter(([name]) => name === "labkey:redeemed")).toHaveLength(2);
  });

  it("does not count, or delay reset for, a player typing their own key on their own browser", async () => {
    const words = await issueA();
    vi.clearAllMocks();
    const res = await send({ action: "redeem-key", words }, A);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, action: "redeem-key" });
    expect(cookiePlayer(res)).toBe(A);
    expect(m.players.get(A)!.lab_key_used_at).toBeNull();
    expect(m.bumpStat).not.toHaveBeenCalled();
    expect((await send({ action: "reset" }, A)).status).toBe(200);
  });

  it("treats a revoked session of the same player as any other browser", async () => {
    const words = await issueA();
    vi.clearAllMocks();
    m.players.get(A)!.session_version = 2; // the cookie below was signed before the bump
    const res = await send({ action: "redeem-key", words }, A, 1);
    expect(cookiePlayer(res)).toBe(A);
    expect(m.players.get(A)!.lab_key_used_at).toEqual(new Date(NOW));
    expect(m.bumpStat.mock.calls).toEqual([["labkey:redeemed"]]);
    expect(m.players.get(A)!.switched_away_at).toBeNull();
  });

  it("answers a wrong key, an unknown word and a wrong count the same way, and sets no cookie", async () => {
    const words = await issueA();
    vi.clearAllMocks();
    const other = labKeyToWords(wordsToLabKey(words)! + 1); // a real key nobody holds
    const tries: string[][] = [
      other,
      [words[0]!, words[1]!, words[2]!, "XYZZY"],
      [words[0]!, words[1]!, words[2]!, "MO0N"],
      words.slice(0, 3),
      [...words, words[0]!],
      [...words].reverse(),
      [],
      ["x".repeat(2000)],
    ];
    const answers = [];
    for (const t of tries) answers.push(await failure(send({ action: "redeem-key", words: t })));
    for (const a of answers) expect(a).toEqual({ status: 400, code: "bad_request", message: "That lab key is not valid." });
    // Every try was charged against the address before anything was looked up.
    expect(m.enforce).toHaveBeenCalledTimes(tries.length);
    expect(m.players.get(A)!.lab_key_used_at).toBeNull();
    // Each failed try is counted (tries have no global limit), and nothing else is.
    expect(m.bumpStat.mock.calls).toEqual(tries.map(() => ["labkey:failed"]));
    // Only well-formed keys reach the database.
    expect(m.sql.filter((s) => s === REDEEM_SQL)).toHaveLength(2);
  });

  it("is refused before any lookup once the address is over its limit", async () => {
    const words = await issueA();
    m.sql.length = 0;
    m.enforce.mockRejectedValueOnce(Object.assign(new Error("slow down"), { status: 429, code: "rate_limited" }));
    expect(await failure(send({ action: "redeem-key", words }))).toMatchObject({ status: 429, code: "rate_limited" });
    expect(m.sql).toEqual([]);
    expect(m.bumpStat).not.toHaveBeenCalledWith("labkey:failed"); // the limiter counts its own denials
  });

  it("never logs the words or the key", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error"), vi.spyOn(console, "info")];
    const words = await issueA();
    await send({ action: "redeem-key", words }, B);
    await failure(send({ action: "redeem-key", words: ["COMET", "OTTER", "LAVA", "MOON"] }));
    for (const log of logs) expect(log).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("reset", () => {
  const resets = () => m.sql.filter((s) => s.startsWith("DELETE FROM test.discoveries")).length;

  it("works as before for a player whose key was never used", async () => {
    const res = await send({ action: "reset" }, A);
    expect(await res.json()).toEqual({ ok: true, action: "reset" });
    await issueA(); // having a key is not using one
    await send({ action: "reset" }, A);
    expect(resets()).toBe(2);
  });

  it("is refused for 24 hours after a lab key opened the player, then allowed", async () => {
    const words = await issueA();
    await send({ action: "redeem-key", words }, B);

    const paused = { status: 403, code: "forbidden", message: "Reset is paused for a day after a lab key is used." };
    expect(await failure(send({ action: "reset" }, A))).toEqual(paused);
    vi.setSystemTime(NOW + 24 * HOUR - 1_000);
    expect(await failure(send({ action: "reset" }, A))).toEqual(paused);
    expect(resets()).toBe(0);
    // The limit is charged first, so hammering a paused reset still runs into reset.player.
    expect(m.enforce).toHaveBeenCalledWith([{ limit: expect.objectContaining({ name: "reset.player" }), subject: A }]);

    vi.setSystemTime(NOW + 24 * HOUR);
    const res = await send({ action: "reset" }, A);
    expect(await res.json()).toEqual({ ok: true, action: "reset" });
    expect(resets()).toBe(1);
  });

  it("is not started or restarted by the owner typing the key on their own browser", async () => {
    const words = await issueA();
    await send({ action: "redeem-key", words }, A);
    expect((await send({ action: "reset" }, A)).status).toBe(200);

    await send({ action: "redeem-key", words }, B);
    vi.setSystemTime(NOW + 20 * HOUR);
    await send({ action: "redeem-key", words }, A);
    expect(m.players.get(A)!.lab_key_used_at).toEqual(new Date(NOW));
    vi.setSystemTime(NOW + 24 * HOUR);
    expect((await send({ action: "reset" }, A)).status).toBe(200);
  });

  it("starts the day again each time the key is used, and leaves other players alone", async () => {
    const words = await issueA();
    await send({ action: "redeem-key", words }, B);
    vi.setSystemTime(NOW + 20 * HOUR);
    await send({ action: "redeem-key", words });
    vi.setSystemTime(NOW + 30 * HOUR);
    expect(await failure(send({ action: "reset" }, A))).toMatchObject({ status: 403 });
    expect((await send({ action: "reset" }, B)).status).toBe(200);
    vi.setSystemTime(NOW + 44 * HOUR);
    expect((await send({ action: "reset" }, A)).status).toBe(200);
  });
});

describe("transfer codes", () => {
  it("still work: a code for a player, and a redeem that needs no session", async () => {
    const res = await send({ action: "transfer-code" }, A);
    const { code } = (await res.json()) as { code: string };
    expect(code).toBe(encodeTransferCode(A, 1));
    expect(cookiePlayer(await send({ action: "redeem", code }, B))).toBe(A);
    expect(m.players.get(B)!.switched_away_at).toEqual(new Date(NOW));
    expect(m.players.get(A)!.lab_key_used_at).toBeNull(); // only a lab key pauses reset
    expect(await failure(send({ action: "redeem", code: `${code}x` }))).toMatchObject({ status: 400, message: "That transfer code is not valid." });
  });

  it("never flag a lab that has made something, the same rule as a lab key", async () => {
    m.players.get(B)!.made = true;
    expect(cookiePlayer(await send({ action: "redeem", code: encodeTransferCode(A, 1) }, B))).toBe(A);
    expect(m.players.get(B)!.switched_away_at).toBeNull();
    expect(m.sql).toContain(MARK_SQL);
  });
});
