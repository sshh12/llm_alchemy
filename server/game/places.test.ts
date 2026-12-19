import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ db: vi.fn(), tx: vi.fn() }));
vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = [], client?: unknown) => m.db(text, params, client),
  withTx: async <T>(fn: (c: unknown) => Promise<T>) => {
    m.tx();
    return fn("client");
  },
}));

const { PLACES_OFF_KEY, capturePlaces, capturedKey, daysToCapture, edgesSql, netsSql, resetPlaces } = await import("./places.ts");

const sqls = () => m.db.mock.calls.map((c) => String(c[0]));
const isMetaRead = (sql: string) => sql.startsWith("SELECT key FROM test.meta");
const isClaim = (sql: string) => sql.includes("INSERT INTO test.meta");
const isEdges = (sql: string) => sql.includes("INSERT INTO test.place_edges");
const isNets = (sql: string) => sql.includes("INSERT INTO test.place_nets");
const isPrune = (sql: string) => sql.startsWith("DELETE");
const undefinedTable = () => Object.assign(new Error('relation "test.place_edges" does not exist'), { code: "42P01" });

/** Answer the ledger's statements: `meta` holds these keys; the inserts write this many rows. */
function serve(meta: string[] = [], rows = { edges: 3, nets: 5 }): void {
  m.db.mockImplementation(async (sql: string, params: unknown[]) => {
    if (isMetaRead(sql)) return meta.filter((k) => (params[0] as string[]).includes(k)).map((key) => ({ key }));
    if (isClaim(sql)) return meta.includes(params[0] as string) || meta.includes(PLACES_OFF_KEY) ? [] : [{ key: params[0] }];
    if (isEdges(sql)) return Array.from({ length: rows.edges }, () => ({ "?column?": 1 }));
    if (isNets(sql)) return Array.from({ length: rows.nets }, () => ({ "?column?": 1 }));
    return [];
  });
}

beforeEach(() => {
  m.db.mockReset();
  m.tx.mockReset();
  m.db.mockResolvedValue([]);
  resetPlaces();
});

afterEach(() => vi.useRealTimers());

// 2026-12-14 is a Monday; 12-18 a Friday, 12-19 a Saturday, 12-21 a Monday.
describe("daysToCapture", () => {
  it("is the last day over everywhere and the one before, while their networks are kept", () => {
    // 12-16 13:00 UTC: 12-15 ended everywhere at 12:00; 12-14 is still kept (12-14 to 12-16).
    expect(daysToCapture(new Date("2026-12-16T13:00:00Z"))).toEqual(["2026-12-14", "2026-12-15"]);
    // 12-16 11:00 UTC: 12-15 is still going on somewhere (UTC-12), so 12-14 is the last day over.
    expect(daysToCapture(new Date("2026-12-16T11:00:00Z"))).toEqual(["2026-12-14"]);
    // 12-17 00:30 UTC: 12-14 is cleared now (kept from 12-15), so only 12-15.
    expect(daysToCapture(new Date("2026-12-17T00:30:00Z"))).toEqual(["2026-12-15"]);
  });

  it("skips weekends, which have no networks", () => {
    expect(daysToCapture(new Date("2026-12-20T13:00:00Z"))).toEqual(["2026-12-18"]); // Sat 12-19 left out
    expect(daysToCapture(new Date("2026-12-21T13:00:00Z"))).toEqual([]); // Sat and Sun
    expect(daysToCapture(new Date("2026-12-22T13:00:00Z"))).toEqual(["2026-12-21"]);
  });
});

describe("the capture statements", () => {
  it("glue only school devices that combined, with their last event in school hours", () => {
    for (const sql of [edgesSql(), netsSql()]) {
      expect(sql).toContain("d.day = $1::DATE AND d.net IS NOT NULL AND d.combines > 0");
      expect(sql).toContain("LIMIT 20000");
      expect(sql).toContain("p.acq_ua_class IN ('chromeos', 'mac') AND pd.last_at >= $2::TIMESTAMPTZ AND pd.last_at < $3::TIMESTAMPTZ AS glue");
      expect(sql).toContain("p.acq_ua_class IS DISTINCT FROM 'bot' AND p.switched_away_at IS NULL");
      expect(sql).toContain("ON CONFLICT DO NOTHING");
    }
  });

  it("pair the network a player was created on with the day's, smaller hash first, counting players", () => {
    expect(edgesSql()).toContain("SELECT $1::DATE, least(net, home), greatest(net, home), count(*)");
    expect(edgesSql()).toContain("WHERE glue AND home IS NOT NULL AND home <> net");
  });

  it("count each network on either side of a glue player, keeping no player column", () => {
    const sql = netsSql();
    expect(sql).toContain("INSERT INTO test.place_nets (day, net, mixing, new, school_dev, last_at)");
    // One player's last event is never kept: last_at only where two or more combined.
    expect(sql).toContain("CASE WHEN count(*) >= 2 THEN max(m.last_at) END");
    expect(sql).toContain("UNION SELECT home FROM m WHERE glue AND home IS NOT NULL");
    expect(sql).toContain("NOT EXISTS (SELECT 1 FROM test.player_days x WHERE x.player_id = pd.player_id AND x.day < $1::DATE) AS new");
  });
});

describe("capturePlaces", () => {
  const NOW = new Date("2026-12-16T13:00:00Z");

  it("writes each day once, in one transaction with its meta row, then records the row counts", async () => {
    serve();
    await capturePlaces(NOW);
    expect(m.tx).toHaveBeenCalledTimes(2);
    const claims = m.db.mock.calls.filter((c) => isClaim(String(c[0])));
    expect(claims.map((c) => c[1])).toEqual([
      [capturedKey("2026-12-14"), PLACES_OFF_KEY],
      [capturedKey("2026-12-15"), PLACES_OFF_KEY],
    ]);
    const edges = m.db.mock.calls.find((c) => isEdges(String(c[0])))!;
    expect(edges[1]).toEqual(["2026-12-14", "2026-12-14T12:00:00.000Z", "2026-12-14T22:00:00.000Z"]);
    expect(edges[2]).toBe("client");
    const counts = m.db.mock.calls.find((c) => String(c[0]).startsWith("UPDATE test.meta"))!;
    expect(counts[1]).toEqual([capturedKey("2026-12-14"), 3, 5]);
    expect(counts[2]).toBe("client");
  });

  it("asks nothing more for days this instance has seen written", async () => {
    serve();
    await capturePlaces(NOW);
    m.db.mockClear();
    await capturePlaces(NOW);
    expect(m.db).not.toHaveBeenCalled(); // and the old rows were deleted already today
  });

  it("leaves a day another instance wrote, and writes nothing while switched off", async () => {
    serve([capturedKey("2026-12-14")]);
    await capturePlaces(NOW);
    expect(m.tx).toHaveBeenCalledTimes(1);
    expect(sqls().filter(isEdges)).toHaveLength(1);

    resetPlaces();
    m.db.mockReset();
    m.tx.mockReset();
    serve([PLACES_OFF_KEY]);
    await capturePlaces(NOW);
    expect(m.tx).not.toHaveBeenCalled();
    expect(sqls().some(isEdges)).toBe(false);
    expect(sqls().filter(isPrune)).toHaveLength(3); // deleting old rows goes on
  });

  it("writes nothing when the claim finds the day taken or the switch on", async () => {
    serve();
    m.db.mockImplementation(async (sql: string) => (isMetaRead(sql) || isClaim(sql) ? [] : [{}]));
    await capturePlaces(NOW);
    expect(m.tx).toHaveBeenCalledTimes(2);
    expect(sqls().some(isEdges)).toBe(false);
  });

  it("deletes pairs older than 9 days, and other rows and meta rows older than 35, once a UTC day, in bounded statements", async () => {
    serve();
    await capturePlaces(NOW);
    const prunes = m.db.mock.calls.filter((c) => isPrune(String(c[0])));
    expect(prunes.map((c) => String(c[0]))).toEqual([
      "DELETE FROM test.place_edges WHERE day < $1::DATE LIMIT 2000",
      "DELETE FROM test.place_nets WHERE day < $1::DATE LIMIT 2000",
      "DELETE FROM test.meta WHERE key >= $1 AND key < $2 LIMIT 2000",
    ]);
    expect(prunes[0]![1]).toEqual(["2026-12-07"]); // the check-in reads pairs back to 12-08 at most
    expect(prunes[1]![1]).toEqual(["2026-11-11"]);
    expect(prunes[2]![1]).toEqual(["places:captured:", "places:captured:2026-11-11"]);
    m.db.mockClear();
    await capturePlaces(new Date("2026-12-17T00:30:00Z"));
    expect(sqls().filter(isPrune)).toHaveLength(3);
  });

  it("never throws, and tries a failed day again", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    serve();
    const ok = m.db.getMockImplementation()!;
    m.db.mockImplementation(async (sql: string, params: unknown[]) => {
      if (isEdges(sql)) throw new Error("statement timeout");
      return ok(sql, params);
    });
    await expect(capturePlaces(NOW)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    serve();
    m.db.mockClear();
    await capturePlaces(NOW);
    expect(m.db.mock.calls.filter((c) => isEdges(String(c[0]))).map((c) => (c[1] as string[])[0])).toEqual(["2026-12-14", "2026-12-15"]);
    log.mockRestore();
  });

  it("before migration 0016: says nothing and waits an hour on this instance", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-16T13:00:00Z") });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    m.db.mockImplementation(async (sql: string) => {
      if (isMetaRead(sql)) return [];
      throw undefinedTable();
    });
    await expect(capturePlaces(NOW)).resolves.toBeUndefined();
    const asked = m.db.mock.calls.length;
    await capturePlaces(NOW);
    expect(m.db.mock.calls.length).toBe(asked);
    vi.setSystemTime(Date.parse("2026-12-16T14:01:00Z"));
    await capturePlaces(NOW);
    expect(m.db.mock.calls.length).toBeGreaterThan(asked);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
