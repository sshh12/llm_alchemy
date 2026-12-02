import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { latencyBand, type BootstrapResponse } from "../../shared/api.ts";
import { localDay } from "../../shared/dates.ts";
import { ApiFailure, setTransport } from "../lib/api.ts";
import { applySchoolWall, bootGame, classifyEntry, refreshIfNewDay, retryDelayMs, shouldRetryBoot, useGame } from "./game.ts";

const PLAYER = { id: "0b3e5a1c-7d2f-4c8e-9a6b-1f2e3d4c5a01", createdAt: "2026-11-30T00:00:00.000Z", legacy: false };

function bootResponse(over: Partial<BootstrapResponse> = {}): BootstrapResponse {
  return {
    player: PLAYER,
    library: [],
    stats: { known: 10, mine: 5, firsts: 0, challengesCompleted: 0, streak: { current: 0, best: 0 } },
    challenge: null,
    history: [],
    recent: [],
    ...over,
  };
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterAll(() => setTransport((path, init) => fetch(path, init)));

describe("boot retry decision", () => {
  const fail = (code: ConstructorParameters<typeof ApiFailure>[0], status = 0) => new ApiFailure(code, "x", status);

  it("retries transient failures once the browser is not offline", () => {
    for (const e of [fail("network"), fail("timeout"), fail("server_error", 500), fail("server_error", 503), fail("server_error", 200)]) {
      expect(shouldRetryBoot(e, true), e.code).toBe(true);
      expect(shouldRetryBoot(e, undefined), e.code).toBe(true);
      expect(shouldRetryBoot(e, false), e.code).toBe(false);
    }
  });

  it("never retries client errors, limits or proof-of-work", () => {
    for (const e of [
      fail("rate_limited", 429),
      fail("pow_required", 401),
      fail("unauthorized", 401),
      fail("forbidden", 403),
      fail("bad_request", 400),
      fail("not_found", 404),
      fail("budget_exhausted", 503),
      fail("server_error", 413),
    ]) {
      expect(shouldRetryBoot(e, true), `${e.code} ${e.status}`).toBe(false);
    }
    expect(shouldRetryBoot(new Error("render"), true)).toBe(false);
  });

  it("waits 1.5 to 3 seconds", () => {
    expect(retryDelayMs(0)).toBe(1_500);
    expect(retryDelayMs(0.5)).toBe(2_250);
    expect(retryDelayMs(1)).toBe(3_000);
  });

  it("bands boot time for app_ready's boot_band", () => {
    expect([0, 1_999, 2_000, 3_999, 4_000, 7_999, 8_000, 14_999, 15_000, 29_999, 30_000, 90_000].map(latencyBand)).toEqual([
      "<2s",
      "<2s",
      "2-4s",
      "2-4s",
      "4-8s",
      "4-8s",
      "8-15s",
      "8-15s",
      "15-30s",
      "15-30s",
      "30s+",
      "30s+",
    ]);
  });
});

describe("entry classification", () => {
  it("names search engines, direct loads and installed apps, never the URL", () => {
    expect(classifyEntry("https://www.google.com/", false)).toBe("search");
    expect(classifyEntry("https://www.google.co.uk/", false)).toBe("search");
    expect(classifyEntry("android-app://com.google.android.googlequicksearchbox/", false)).toBe("search");
    expect(classifyEntry("https://www.bing.com/search?q=x", false)).toBe("search");
    expect(classifyEntry("https://duckduckgo.com/", false)).toBe("search");
    expect(classifyEntry("https://search.yahoo.com/", false)).toBe("search");
    expect(classifyEntry("https://www.ecosia.org/", false)).toBe("search");
    expect(classifyEntry("", false)).toBe("direct");
    expect(classifyEntry("", true)).toBe("standalone");
    expect(classifyEntry("https://www.google.com/", true)).toBe("standalone");
  });

  it("calls Google's apps, other sites and the game itself other", () => {
    expect(classifyEntry("https://classroom.google.com/", false)).toBe("other");
    expect(classifyEntry("https://docs.google.com/document/d/1", false)).toBe("other");
    expect(classifyEntry("https://googleusercontent.com/", false)).toBe("other");
    expect(classifyEntry("https://alchemy.sshh.io/how-to-play", false)).toBe("other");
    expect(classifyEntry("https://notbing.com.evil.example/", false)).toBe("other");
    expect(classifyEntry("not a url", false)).toBe("other");
  });
});

describe("bootGame", () => {
  let calls: { path: string; body: Record<string, unknown> }[];

  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    useGame.setState({ status: "booting", bootError: null, player: null });
  });
  afterEach(() => vi.useRealTimers());

  /** Answer bootstrap POSTs in order: an Error rejects like a dropped connection. */
  function serve(...answers: (Response | Error)[]) {
    setTransport(async (path, init) => {
      calls.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      const next = answers.shift();
      if (!next) throw new Error("unexpected request");
      if (next instanceof Error) throw next;
      return next;
    });
  }

  const settle = async (p: Promise<void>) => {
    await vi.advanceTimersByTimeAsync(5_000);
    await p;
  };

  it("does not retry a rate-limited boot", async () => {
    serve(jsonResponse({ error: "rate_limited", message: "Easy there.", retryAfterMs: 20_000 }, 429));
    await settle(bootGame());
    expect(calls).toHaveLength(1);
    expect(useGame.getState()).toMatchObject({ status: "error", bootError: "rate_limited" });
  });

  it("retries a network failure once, then shows the error", async () => {
    serve(new TypeError("Failed to fetch"), new TypeError("Failed to fetch"));
    const p = bootGame();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(1);
    expect(useGame.getState().status).toBe("booting"); // still the boot pill, not the error card
    await settle(p);
    expect(calls).toHaveLength(2);
    expect(useGame.getState()).toMatchObject({ status: "error", bootError: "network" });
  });

  it("recovers on the automatic retry and sends the client hints", async () => {
    serve(jsonResponse({ error: "server_error", message: "oops" }, 500), jsonResponse(bootResponse()));
    await settle(bootGame());
    expect(calls).toHaveLength(2);
    expect(useGame.getState()).toMatchObject({ status: "ready", player: PLAYER });
    expect(calls[1]!.body.hint).toEqual({ touch: false, standalone: false, entry: "direct" });
  });

  it("shares one run between overlapping calls", async () => {
    // The last test left a resolved bootstrap: a new run reuses it without a request.
    const a = bootGame();
    const b = bootGame();
    expect(a).toBe(b);
    await settle(a);
    expect(calls).toHaveLength(0);
  });
});

describe("resumed tab on a new day", () => {
  const yesterday = "2000-01-01";
  let calls: Record<string, unknown>[];
  const ready = () =>
    useGame.setState({ status: "ready", player: PLAYER, day: yesterday, challenge: null, owned: {}, elements: {} });

  beforeEach(() => {
    calls = [];
    ready();
  });

  const serve = (res: Response) =>
    setTransport(async (_path, init) => {
      calls.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return res;
    });

  it("loads the new day's challenge silently", async () => {
    const challenge = { day: localDay(), targets: [] };
    serve(jsonResponse(bootResponse({ challenge })));
    await refreshIfNewDay();
    // No PoW, no legacy, no hint; `refresh` so the server counts no load (not a return day).
    expect(calls).toEqual([{ clientDate: localDay(), refresh: true }]);
    expect(useGame.getState()).toMatchObject({ status: "ready", day: localDay(), challenge });
  });

  it("never solves a proof-of-work (so it can't create a player)", async () => {
    serve(jsonResponse({ error: "pow_required", message: "Solve it.", pow: { salt: "s", bits: 8 } }, 401));
    await refreshIfNewDay();
    expect(calls).toHaveLength(1);
    expect(useGame.getState()).toMatchObject({ status: "ready", day: yesterday });
  });

  it("ignores another player's answer and same-day visits", async () => {
    serve(jsonResponse(bootResponse({ player: { ...PLAYER, id: "someone-else" } })));
    await refreshIfNewDay();
    expect(useGame.getState().day).toBe(yesterday);
    useGame.setState({ day: localDay() });
    await refreshIfNewDay();
    expect(calls).toHaveLength(1);
  });
});

describe("your school today", () => {
  const el = (id: string, name: string, owned: boolean) => ({
    id,
    name,
    emoji: "✨",
    img: null,
    art: "missing" as const,
    description: null,
    notable: false,
    depth: 2,
    rarity: "common" as const,
    starter: false,
    owned,
  });

  it("takes `school` from bootstrap, and has none when the server sends none", async () => {
    for (const [school, expected] of [
      [{ players: 14 }, { players: 14 }],
      [undefined, null],
    ] as const) {
      vi.resetModules(); // bootstrap runs once per page load: a fresh page each time
      const api = await import("../lib/api.ts");
      const game = await import("./game.ts");
      api.setTransport(async () => jsonResponse(bootResponse(school ? { school } : {})));
      await game.bootGame();
      expect(game.useGame.getState()).toMatchObject({ status: "ready", school: expected });
    }
  });

  it("follows a new day's refresh (a school yesterday is not one today)", async () => {
    const refresh = async (res: BootstrapResponse) => {
      useGame.setState({ status: "ready", player: PLAYER, day: "2000-01-01", challenge: null, owned: {}, elements: {} });
      setTransport(async () => jsonResponse(res));
      await refreshIfNewDay();
    };
    useGame.setState({ school: null });
    await refresh(bootResponse({ school: { players: 9 } }));
    expect(useGame.getState().school).toEqual({ players: 9 });
    await refresh(bootResponse());
    expect(useGame.getState().school).toBeNull();
  });

  it("a wall updates the count and adds its elements to the catalog, without the marks", () => {
    useGame.setState({ school: { players: 5 }, elements: {} });
    applySchoolWall({ players: 14, discoveries: 212, firsts: 9, elements: [el("30", "Geyser", false), el("20", "Cloud", true)] });
    const s = useGame.getState();
    expect(s.school).toEqual({ players: 14 });
    expect(Object.keys(s.elements).sort()).toEqual(["20", "30"]);
    expect(s.elements["20"]).not.toHaveProperty("owned");
    expect(s.owned).toEqual({}); // seeing an element on the wall does not add it to the library
  });

  it("the chip goes when the network stops being a school", () => {
    useGame.setState({ school: { players: 5 } });
    applySchoolWall(null);
    expect(useGame.getState().school).toBeNull();
  });
});
