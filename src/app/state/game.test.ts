import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { latencyBand, type BootstrapResponse, type CombineResponse, type DailyChallengeDTO, type ElementDTO, type JarState, type LibraryEntry, type Tier } from "../../shared/api.ts";
import { localDay } from "../../shared/dates.ts";
import { ApiFailure, setTransport } from "../lib/api.ts";
import { NO_SAVE_LAB, type SaveLabState } from "../lib/saveLab.ts";
import {
  applyCombine,
  applyJar,
  applySchoolWall,
  bootGame,
  classifyEntry,
  hideJar,
  isFirstDiscoverer,
  isFresh,
  jarActive,
  labSavedHere,
  refreshForJar,
  refreshGame,
  refreshIfNewDay,
  retryDelayMs,
  shouldRetryBoot,
  tiersDoneHere,
  useGame,
} from "./game.ts";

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

  it("calls a load from a bookmark made from the Keep card kept, whatever else it has", () => {
    expect(classifyEntry("", false, true)).toBe("kept");
    expect(classifyEntry("", true, true)).toBe("kept");
    expect(classifyEntry("https://www.google.com/", false, true)).toBe("kept");
    expect(classifyEntry("", false, false)).toBe("direct");
  });
});

describe("Keep at boot", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A page load at `href`: fresh modules, the startup capture of main.tsx, and a boot answered with `res`. */
  async function load(href: string, res: BootstrapResponse) {
    const replaced: string[] = [];
    vi.stubGlobal("location", new URL(href));
    vi.stubGlobal("history", { state: null, replaceState: (_s: unknown, _t: string, url: string) => void replaced.push(url) });
    vi.resetModules();
    const keep = await import("../lib/keep.ts");
    const api = await import("../lib/api.ts");
    const game = await import("./game.ts");
    keep.captureKeptEntry();
    const sent: Record<string, unknown>[] = [];
    api.setTransport(async (_path, init) => {
      sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return jsonResponse(res);
    });
    await game.bootGame();
    return { game, sent, replaced };
  }

  it("a load opened with ?b=1 sends the entry kept, and the address loses the mark at once", async () => {
    const { sent, replaced } = await load("https://alchemy.test/?b=1", bootResponse());
    expect((sent[0]!.hint as { entry: string }).entry).toBe("kept");
    expect(replaced).toEqual(["/"]);
  });

  it("keeps the rest of the address, and a load without the mark is direct and leaves the address alone", async () => {
    let got = await load("https://alchemy.test/?utm_source=x&b=1#top", bootResponse());
    expect(got.replaced).toEqual(["/?utm_source=x#top"]);
    got = await load("https://alchemy.test/?utm_source=x", bootResponse());
    expect((got.sent[0]!.hint as { entry: string }).entry).toBe("direct");
    expect(got.replaced).toEqual([]);
    got = await load("https://alchemy.test/?b=2", bootResponse()); // not the mark: taken out, not counted
    expect((got.sent[0]!.hint as { entry: string }).entry).toBe("direct");
  });

  it("the game may make the offer only while the latest response carries keep", async () => {
    let got = await load("https://alchemy.test/", bootResponse({ keep: true }));
    expect(got.game.useGame.getState().keep).toBe(true);
    got = await load("https://alchemy.test/", bootResponse());
    expect(got.game.useGame.getState().keep).toBe(false);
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

describe("not saved", () => {
  const FORGETS = "ia:saveForgets";
  const SAVED_LABS = "ia:saveLabs";
  const KEY_ENTRY = "ia:saveEntry";
  let local: Map<string, string>;
  let session: Map<string, string>;

  const storage = (s: Map<string, string>) => ({
    getItem: (k: string) => s.get(k) ?? null,
    setItem: (k: string, v: string) => void s.set(k, v),
    removeItem: (k: string) => void s.delete(k),
  });

  beforeEach(() => {
    local = new Map();
    session = new Map();
    vi.stubGlobal("window", { localStorage: storage(local), sessionStorage: storage(session) });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** A page load: fresh modules over the same storage, answered with `res`. */
  async function load(res: BootstrapResponse) {
    vi.resetModules();
    const api = await import("../lib/api.ts");
    const game = await import("./game.ts");
    api.setTransport(async () => jsonResponse(res));
    await game.bootGame();
    expect(game.useGame.getState().status).toBe("ready");
    return game;
  }

  it("is active on the load that is told the computer forgets, and on later loads, in the treatment arm", async () => {
    const created = await load(bootResponse({ saveLab: { arm: "treatment", forgets: true } }));
    expect(created.useGame.getState().saveLab).toEqual({ arm: "treatment", forgets: true, saved: false, entered: false });
    expect(created.saveActive(created.useGame.getState())).toBe(true);
    expect(local.get(FORGETS)).toBe("1");
    // Every later response carries the arm alone: the stored flag keeps the feature on for the sitting.
    const later = await load(bootResponse({ saveLab: { arm: "treatment" } }));
    expect(later.saveActive(later.useGame.getState())).toBe(true);
  });

  it("is today's game in the control arm, though the flag is kept", async () => {
    const game = await load(bootResponse({ saveLab: { arm: "control", forgets: true } }));
    expect(game.useGame.getState().saveLab).toEqual({ arm: "control", forgets: true, saved: false, entered: false });
    expect(game.saveActive(game.useGame.getState())).toBe(false);
    expect(local.get(FORGETS)).toBe("1");
  });

  it("is today's game on a computer that was never flagged, and on a server that sends no saveLab", async () => {
    const unflagged = await load(bootResponse({ saveLab: { arm: "treatment" } }));
    expect(unflagged.saveActive(unflagged.useGame.getState())).toBe(false);
    const older = await load(bootResponse());
    expect(older.useGame.getState().saveLab).toEqual({ arm: null, forgets: false, saved: false, entered: false });
    expect(older.saveActive(older.useGame.getState())).toBe(false);
    expect(local.size).toBe(0);
    // Flagged earlier, then a server without the experiment: nothing shows.
    local.set(FORGETS, "1");
    const off = await load(bootResponse());
    expect(off.saveActive(off.useGame.getState())).toBe(false);
  });

  it("the type-back check saves this player's lab on this browser, and no other", async () => {
    const game = await load(bootResponse({ saveLab: { arm: "treatment", forgets: true } }));
    game.labSavedHere();
    expect(game.useGame.getState().saveLab.saved).toBe(true);
    expect(JSON.parse(local.get(SAVED_LABS)!)).toEqual([PLAYER.id]);
    const again = await load(bootResponse({ saveLab: { arm: "treatment" } }));
    expect(again.useGame.getState().saveLab.saved).toBe(true);
    const other = await load(bootResponse({ player: { ...PLAYER, id: "someone-else" }, saveLab: { arm: "treatment" } }));
    expect(other.useGame.getState().saveLab.saved).toBe(false);
  });

  it("a lab opened by its key is saved, with one welcome back that names the library size", async () => {
    local.set(FORGETS, "1");
    session.set(KEY_ENTRY, "1"); // features/sheets/transfer.ts, before the reload
    const stats = { known: 10, mine: 37, firsts: 0, challengesCompleted: 0, streak: { current: 0, best: 0 } };
    const game = await load(bootResponse({ stats, saveLab: { arm: "treatment" } }));
    expect(game.useGame.getState().saveLab).toEqual({ arm: "treatment", forgets: true, saved: true, entered: true });
    expect(session.has(KEY_ENTRY)).toBe(false);
    expect(JSON.parse(local.get(SAVED_LABS)!)).toEqual([PLAYER.id]);
    expect(game.takeKeyWelcome()).toBe(37);
    expect(game.takeKeyWelcome()).toBeNull();
    // The next load of that lab: still saved, nothing to welcome.
    const next = await load(bootResponse({ stats, saveLab: { arm: "treatment" } }));
    expect(next.useGame.getState().saveLab).toMatchObject({ saved: true, entered: false });
    expect(next.takeKeyWelcome()).toBeNull();
  });

  it("has no welcome back where the feature is not active, though the lab is remembered as saved", async () => {
    for (const saveLab of [{ arm: "control" }, undefined] as const) {
      local.set(FORGETS, "1");
      session.set(KEY_ENTRY, "1");
      const game = await load(bootResponse(saveLab ? { saveLab } : {}));
      expect(game.takeKeyWelcome()).toBeNull();
      expect(game.useGame.getState().saveLab).toMatchObject({ saved: true, entered: false });
    }
    // A computer that was never flagged, in the treatment arm.
    local.delete(FORGETS);
    session.set(KEY_ENTRY, "1");
    const unflagged = await load(bootResponse({ saveLab: { arm: "treatment" } }));
    expect(unflagged.takeKeyWelcome()).toBeNull();
  });

  it("a new day's refresh follows the latest arm", async () => {
    const game = await load(bootResponse({ saveLab: { arm: "treatment", forgets: true } }));
    const api = await import("../lib/api.ts");
    const refresh = async (res: BootstrapResponse) => {
      game.useGame.setState({ day: "2000-01-01" });
      api.setTransport(async () => jsonResponse(res));
      await game.refreshIfNewDay();
      expect(game.useGame.getState().day).toBe(localDay());
    };
    await refresh(bootResponse({ saveLab: { arm: "treatment" } }));
    expect(game.saveActive(game.useGame.getState())).toBe(true);
    // The experiment was switched off while the tab was open.
    await refresh(bootResponse());
    expect(game.useGame.getState().saveLab).toEqual({ arm: null, forgets: true, saved: false, entered: false });
    expect(game.saveActive(game.useGame.getState())).toBe(false);
  });
});

describe("combine answers", () => {
  const el = (id: string, name: string): ElementDTO => ({
    id,
    name,
    emoji: null,
    img: null,
    art: "missing",
    description: null,
    notable: false,
    depth: 2,
    rarity: "common",
    starter: false,
  });
  const STEAM = el("10", "Steam");
  const MUD = el("11", "Mud");
  const LAVA = el("12", "Lava");
  const DAY = "2026-12-14";
  const NAMES = { easy: "Steam", hard: "Mud", expert: "Lava" };
  const STATS = { known: 100, mine: 5, firsts: 1, challengesCompleted: 4, streak: { current: 2, best: 2 } };

  /** Put the day's challenge on screen (Steam easy, Mud hard, Lava expert) with these tiers ticked. */
  function show(ticked: Tier[] = []): DailyChallengeDTO {
    const target = (tier: Tier, element: ElementDTO) => ({ tier, element, steps: 1, completed: ticked.includes(tier) });
    const challenge = { day: DAY, targets: [target("easy", STEAM), target("hard", MUD), target("expert", LAVA)] };
    useGame.setState({ status: "ready", elements: {}, owned: {}, stats: STATS, challenge, history: [] });
    return challenge;
  }

  /** A server answer for `result`: not new and nothing completed, unless `over` says so. */
  const answer = (result: ElementDTO, over: Partial<CombineResponse> = {}): CombineResponse => ({
    result,
    newForPlayer: false,
    firstEver: false,
    recipeNew: false,
    completed: [],
    ...over,
  });

  const ticked = () => useGame.getState().challenge?.targets.filter((t) => t.completed).map((t) => t.tier);

  it("ticks a tier the server calls done while this screen shows it open, and counts it once", () => {
    show(["easy"]);
    // The reply that completed Mud was lost, so this answer completes nothing new.
    const res = answer(MUD, { done: ["hard"] });
    expect(applyCombine(res)).toEqual(["hard"]);
    expect(ticked()).toEqual(["easy", "hard"]);
    expect(useGame.getState().stats).toEqual({ ...STATS, challengesCompleted: 5 }); // the streak already has today
    expect(useGame.getState().history).toEqual([{ day: DAY, completed: ["easy", "hard"], names: NAMES }]);
    // Mud made again another way: the same answer, and the tier is ticked here now.
    expect(applyCombine(res)).toEqual([]);
    expect(useGame.getState().stats.challengesCompleted).toBe(5);
  });

  it("leaves a tier this screen already shows ticked alone", () => {
    const challenge = show(["hard"]);
    expect(applyCombine(answer(MUD, { done: ["hard"] }))).toEqual([]);
    const s = useGame.getState();
    expect(s.challenge).toBe(challenge);
    expect(s.stats).toBe(STATS);
    expect(s.history).toEqual([]);
  });

  it("follows `completed` when the server sends no `done`, as before", () => {
    show();
    expect(applyCombine(answer(STEAM, { completed: ["easy"] }))).toEqual(["easy"]);
    expect(ticked()).toEqual(["easy"]);
    // The day's first tier also extends the streak.
    expect(useGame.getState().stats).toEqual({ ...STATS, challengesCompleted: 5, streak: { current: 3, best: 3 } });
    expect(useGame.getState().history).toEqual([{ day: DAY, completed: ["easy"], names: NAMES }]);
  });

  it("counts a tier the server lists in both `completed` and `done` once", () => {
    show();
    expect(applyCombine(answer(STEAM, { completed: ["easy"], done: ["easy"] }))).toEqual(["easy"]);
    expect(useGame.getState().stats.challengesCompleted).toBe(5);
  });

  it("ticks nothing while no challenge is loaded", () => {
    show();
    useGame.setState({ challenge: null });
    expect(applyCombine(answer(STEAM, { completed: ["easy"] }))).toEqual([]);
    expect(applyCombine(answer(STEAM, { completed: ["easy"], done: ["easy"] }))).toEqual([]);
    expect(useGame.getState()).toMatchObject({ challenge: null, stats: STATS, history: [] });
  });

  it("names the open tiers among the done ones, easy first", () => {
    expect(tiersDoneHere(answer(STEAM, { done: ["expert", "hard", "easy"] }), show(["hard"]))).toEqual(["easy"]);
    // A tier whose target on this screen is not the result (a screen still showing another day).
    expect(tiersDoneHere(answer(MUD, { done: ["easy"] }), show())).toEqual([]);
    expect(tiersDoneHere(answer(STEAM, { completed: ["easy"], done: [] }), show())).toEqual([]);
    expect(tiersDoneHere(answer(STEAM, { done: ["easy"] }), null)).toEqual([]);
  });

  it("takes the gold seal from the entry, then `first`, then firstEver", () => {
    const entry = (first: boolean) => ({ ...STEAM, discoveredAt: "2026-12-14T10:00:00.000Z", first });
    expect(isFirstDiscoverer(answer(STEAM, { entry: entry(true), first: false }))).toBe(true);
    expect(isFirstDiscoverer(answer(STEAM, { entry: entry(false), first: true, firstEver: true }))).toBe(false);
    expect(isFirstDiscoverer(answer(STEAM, { first: true }))).toBe(true);
    expect(isFirstDiscoverer(answer(STEAM, { first: false, firstEver: true }))).toBe(false);
    // A server from before `first`.
    expect(isFirstDiscoverer(answer(STEAM, { firstEver: true }))).toBe(true);
    expect(isFirstDiscoverer(answer(STEAM))).toBe(false);
  });

  it("seals an element the player found first on a request whose reply was lost", () => {
    show();
    // What mergeTiles passes on: the server says "not new", this screen does not own it, so it is new here.
    applyCombine(answer(STEAM, { newForPlayer: true, first: true }));
    const s = useGame.getState();
    expect(s.owned[STEAM.id]).toMatchObject({ first: true });
    // The library grows; the world-first counts move only with firstEver.
    expect(s.stats).toEqual({ ...STATS, mine: 6 });
    // The same answer from a server from before `first`: no seal, as before.
    applyCombine(answer(MUD, { newForPlayer: true }));
    expect(useGame.getState().owned[MUD.id]).toMatchObject({ first: false });
  });
});

describe("the night jar", () => {
  const el = (id: string, name: string): ElementDTO => ({
    id,
    name,
    emoji: null,
    img: `/img/${id}.webp`,
    art: "ready",
    description: null,
    notable: false,
    depth: 2,
    rarity: "common",
    starter: false,
  });
  const entry = (e: ElementDTO, first = false): LibraryEntry => ({ ...e, discoveredAt: "2026-12-16T09:00:00.000Z", first });
  const STEAM = el("10", "Steam");
  const MUD = el("11", "Mud");
  const LAVA = el("12", "Lava");
  const GEYSER = el("20", "Geyser");
  const CLOUD = el("21", "Cloud");
  const RAIN = el("22", "Rain");
  const EMPTY: JarState = { planted: null, setDay: null };
  const GROWING: JarState = { planted: STEAM, setDay: "2026-12-16" };
  const STATS = { known: 100, mine: 30, firsts: 2, challengesCompleted: 4, streak: { current: 2, best: 5 } };

  /** A page load: fresh modules, answered with `res`. */
  async function load(res: BootstrapResponse) {
    vi.resetModules();
    const api = await import("../lib/api.ts");
    const game = await import("./game.ts");
    api.setTransport(async () => jsonResponse(res));
    await game.bootGame();
    expect(game.useGame.getState().status).toBe("ready");
    return { game, api };
  }

  /** A ready game on this module instance, owning Steam, with `jar` and today's challenge (Mud easy, Lava hard). */
  function ready(jar: JarState | null, mine = 30): void {
    const target = (tier: Tier, element: ElementDTO) => ({ tier, element, steps: 1, completed: false });
    useGame.setState({
      status: "ready",
      player: PLAYER,
      day: localDay(),
      elements: { [STEAM.id]: STEAM },
      owned: { [STEAM.id]: { discoveredAt: "2026-12-01T00:00:00.000Z", first: false } },
      stats: { ...STATS, mine },
      challenge: { day: localDay(), targets: [target("easy", MUD), target("hard", LAVA)] },
      history: [],
      saveLab: NO_SAVE_LAB,
      jar,
    });
  }

  it("has no jar until the server sends one: the control arm, an older server, the jar switched off", async () => {
    const { game } = await load(bootResponse({ stats: STATS }));
    expect(game.useGame.getState().jar).toBeNull();
    expect(game.jarActive(game.useGame.getState())).toBe(false);
  });

  it("takes the empty jar and the growing jar from bootstrap", async () => {
    const empty = await load(bootResponse({ stats: STATS, jar: EMPTY }));
    expect(empty.game.useGame.getState().jar).toEqual(EMPTY);
    expect(empty.game.jarActive(empty.game.useGame.getState())).toBe(true);
    const growing = await load(bootResponse({ stats: STATS, jar: GROWING }));
    expect(growing.game.useGame.getState().jar).toEqual(GROWING);
    // The planted element is in the catalog, so its picture can be drawn and its art kept current.
    expect(growing.game.useGame.getState().elements[STEAM.id]).toEqual(STEAM);
  });

  it("reads a jar that is not one as the empty jar, and nothing as no jar", async () => {
    const odd = await load(bootResponse({ stats: STATS, jar: {} as JarState }));
    expect(odd.game.useGame.getState().jar).toEqual(EMPTY);
    const none = await load(bootResponse({ stats: STATS, jar: null as unknown as JarState }));
    expect(none.game.useGame.getState().jar).toBeNull();
  });

  it("is on the workbench from 25 elements, once the game is ready", () => {
    ready(EMPTY, 24);
    expect(jarActive(useGame.getState())).toBe(false);
    ready(EMPTY, 25);
    expect(jarActive(useGame.getState())).toBe(true);
    useGame.setState({ status: "booting" });
    expect(jarActive(useGame.getState())).toBe(false);
    ready(null, 400);
    expect(jarActive(useGame.getState())).toBe(false);
  });

  describe("on a computer that forgets its lab", () => {
    const lab = (forgets: boolean, saved: boolean, arm: SaveLabState["arm"]): SaveLabState => ({ arm, forgets, saved, entered: false });
    const ARMS: SaveLabState["arm"][] = ["treatment", "control", null];

    it("is not on the workbench while the lab is not saved, in either Not saved arm", () => {
      for (const jar of [EMPTY, GROWING]) {
        for (const arm of ARMS) {
          ready(jar);
          // The four combinations of "this computer forgets" and "this lab is saved here".
          useGame.setState({ saveLab: lab(false, false, arm) });
          expect(jarActive(useGame.getState()), `${arm}: never flagged`).toBe(true);
          useGame.setState({ saveLab: lab(false, true, arm) });
          expect(jarActive(useGame.getState()), `${arm}: never flagged, saved`).toBe(true);
          useGame.setState({ saveLab: lab(true, false, arm) });
          expect(jarActive(useGame.getState()), `${arm}: forgets, not saved`).toBe(false);
          useGame.setState({ saveLab: lab(true, true, arm) });
          expect(jarActive(useGame.getState()), `${arm}: forgets, saved`).toBe(true);
        }
      }
    });

    it("keeps the server's jar unseen from the load that is told so, and shows it once the lab is saved", async () => {
      for (const arm of ["treatment", "control"] as const) {
        const { game } = await load(bootResponse({ stats: STATS, jar: GROWING, saveLab: { arm, forgets: true } }));
        expect(game.useGame.getState().jar).toEqual(GROWING);
        expect(game.jarActive(game.useGame.getState()), arm).toBe(false);
        // The type-back check passed (the Save card): the jar is there at once, with no reload.
        game.labSavedHere();
        expect(game.jarActive(game.useGame.getState()), arm).toBe(true);
      }
    });

    it("has the jar on a computer that was never flagged, whatever the arm", async () => {
      for (const saveLab of [{ arm: "treatment" }, { arm: "control" }, undefined] as const) {
        const { game } = await load(bootResponse({ stats: STATS, jar: EMPTY, ...(saveLab ? { saveLab } : {}) }));
        expect(game.jarActive(game.useGame.getState())).toBe(true);
      }
    });

    it("loses the jar when a refresh says the computer forgets, and still needs the 25 elements once saved", async () => {
      ready(EMPTY);
      useGame.setState({ day: "2000-01-01" });
      setTransport(async () => jsonResponse(bootResponse({ stats: STATS, jar: EMPTY, saveLab: { arm: "control", forgets: true } })));
      await refreshIfNewDay();
      expect(useGame.getState().jar).toEqual(EMPTY);
      expect(jarActive(useGame.getState())).toBe(false);
      labSavedHere();
      expect(jarActive(useGame.getState())).toBe(true);
      useGame.setState((s) => ({ stats: { ...s.stats, mine: 24 } }));
      expect(jarActive(useGame.getState())).toBe(false);
    });
  });

  it("a planting answer sets the growing jar and adds its one element to the library", () => {
    ready(EMPTY);
    const added = applyJar(GROWING, [entry(GEYSER)]);
    const s = useGame.getState();
    expect(added.map((e) => e.id)).toEqual([GEYSER.id]);
    expect(s.jar).toEqual(GROWING);
    expect(s.owned[GEYSER.id]).toEqual({ discoveredAt: "2026-12-16T09:00:00.000Z", first: false });
    expect(s.elements[GEYSER.id]).toMatchObject({ name: "Geyser", art: "ready" });
    expect(s.stats.mine).toBe(31);
    expect(isFresh(GEYSER.id)).toBe(true); // its library tile arrives with a pop, like any discovery
  });

  it("an opening answer empties the jar and adds up to three elements", () => {
    ready(GROWING);
    const added = applyJar(EMPTY, [entry(GEYSER), entry(CLOUD), entry(RAIN)]);
    const s = useGame.getState();
    expect(added).toHaveLength(3);
    expect(s.jar).toEqual(EMPTY);
    expect(Object.keys(s.owned).sort()).toEqual([STEAM.id, GEYSER.id, CLOUD.id, RAIN.id].sort());
    expect(s.stats.mine).toBe(33);
  });

  it("is no combine and no world-first: firsts, known, the challenge, the streak and the history stay", () => {
    ready(GROWING);
    const before = useGame.getState();
    // Mud is today's easy target, still open: it is simply owned.
    applyJar(EMPTY, [entry(MUD), entry(GEYSER)]);
    const s = useGame.getState();
    expect(s.owned[MUD.id]).toBeDefined();
    expect(s.challenge).toBe(before.challenge);
    expect(s.challenge?.targets.every((t) => !t.completed)).toBe(true);
    expect(s.history).toBe(before.history);
    expect(s.stats).toEqual({ ...STATS, mine: 32 });
  });

  it("keeps the server's word on the gold seal without counting a first", () => {
    ready(GROWING);
    // Found first by this player before a reset: it comes back with its seal.
    applyJar(EMPTY, [entry(GEYSER, true)]);
    expect(useGame.getState().owned[GEYSER.id]?.first).toBe(true);
    expect(useGame.getState().stats.firsts).toBe(STATS.firsts);
  });

  it("counts an element once: one this screen already has, or one the answer lists twice", () => {
    ready(GROWING);
    const added = applyJar(EMPTY, [entry(STEAM), entry(GEYSER), entry(GEYSER)]);
    expect(added.map((e) => e.id)).toEqual([GEYSER.id]);
    expect(useGame.getState().stats.mine).toBe(31);
    // The first discovery date of the element already here is kept.
    expect(useGame.getState().owned[STEAM.id]?.discoveredAt).toBe("2026-12-01T00:00:00.000Z");
  });

  it("an answer that gives nothing only sets the jar", () => {
    ready(EMPTY);
    const before = useGame.getState();
    expect(applyJar(EMPTY, [])).toEqual([]);
    expect(useGame.getState().owned).toBe(before.owned);
    expect(useGame.getState().stats).toBe(before.stats);
    expect(useGame.getState().jar).toEqual(EMPTY);
  });

  it("leaves the workbench when a request says the jar is switched off", () => {
    ready(GROWING);
    hideJar();
    expect(useGame.getState().jar).toBeNull();
    expect(jarActive(useGame.getState())).toBe(false);
  });

  it("a new day's refresh follows the server: the jar comes, changes and goes", async () => {
    const refresh = async (res: BootstrapResponse) => {
      useGame.setState({ day: "2000-01-01" });
      setTransport(async () => jsonResponse(res));
      await refreshIfNewDay();
      expect(useGame.getState().day).toBe(localDay());
    };
    ready(null);
    await refresh(bootResponse({ stats: STATS, jar: GROWING }));
    expect(useGame.getState().jar).toEqual(GROWING);
    await refresh(bootResponse({ stats: STATS, jar: EMPTY }));
    expect(useGame.getState().jar).toEqual(EMPTY);
    // Switched off while the tab was open.
    await refresh(bootResponse({ stats: STATS }));
    expect(useGame.getState().jar).toBeNull();
  });

  it("asks again on the same day when told to, and folds in the jar and what it gave", async () => {
    ready(EMPTY);
    let calls = 0;
    setTransport(async (_path, init) => {
      calls++;
      expect(JSON.parse(String(init.body))).toEqual({ clientDate: localDay(), refresh: true });
      return jsonResponse(bootResponse({ stats: { ...STATS, mine: 31 }, jar: GROWING, library: [entry(STEAM), entry(GEYSER)] }));
    });
    // The same day: the new-day check does nothing, a direct refresh asks.
    await refreshIfNewDay();
    expect(calls).toBe(0);
    expect(await refreshGame()).toBe(true);
    expect(calls).toBe(1);
    const s = useGame.getState();
    expect(s.jar).toEqual(GROWING);
    expect(s.owned[GEYSER.id]).toBeDefined();
    expect(s.stats.mine).toBe(31);
  });

  it("a refresh that fails, or answers for another player, keeps the jar on screen", async () => {
    ready(GROWING);
    setTransport(async () => jsonResponse({ error: "unauthorized", message: "no" }, 401));
    expect(await refreshGame()).toBe(false);
    expect(useGame.getState().jar).toEqual(GROWING);
    setTransport(async () => jsonResponse(bootResponse({ player: { ...PLAYER, id: "someone-else" }, jar: EMPTY })));
    expect(await refreshGame()).toBe(false);
    expect(useGame.getState().jar).toEqual(GROWING);
  });

  it("a refresh asked before a jar answer never puts the older jar back", async () => {
    ready(GROWING);
    let answer!: (r: Response) => void;
    setTransport(() => new Promise<Response>((resolve) => (answer = resolve)));
    const refreshed = refreshGame();
    // The jar is opened while the refresh is out: its answer is the newer word.
    applyJar(EMPTY, [entry(GEYSER)]);
    answer(jsonResponse(bootResponse({ stats: STATS, jar: GROWING, library: [entry(STEAM)] })));
    expect(await refreshed).toBe(true);
    expect(useGame.getState().jar).toEqual(EMPTY);
    expect(useGame.getState().owned[GEYSER.id]).toBeDefined();
    // The answer counted the library before the jar gave Geyser: the count on screen is kept.
    expect(useGame.getState().stats.mine).toBe(31);
    // The same for a jar that was hidden meanwhile.
    ready(GROWING);
    const again = refreshGame();
    hideJar();
    answer(jsonResponse(bootResponse({ stats: STATS, jar: GROWING })));
    await again;
    expect(useGame.getState().jar).toBeNull();
  });

  describe("the re-sync after the server refused a jar request", () => {
    it("brings what a lost reply gave: the entries that are new on this screen, once", async () => {
      ready(EMPTY);
      let calls = 0;
      setTransport(async (_path, init) => {
        calls++;
        expect(JSON.parse(String(init.body))).toEqual({ clientDate: localDay(), refresh: true });
        return jsonResponse(bootResponse({ stats: { ...STATS, mine: 31 }, jar: GROWING, library: [entry(STEAM), entry(GEYSER)] }));
      });
      const first = await refreshForJar();
      expect(first.added.map((e) => e.id)).toEqual([GEYSER.id]);
      expect(first.mineBefore).toBe(30);
      const s = useGame.getState();
      expect(s.jar).toEqual(GROWING);
      expect(s.owned[GEYSER.id]).toEqual({ discoveredAt: "2026-12-16T09:00:00.000Z", first: false });
      expect(s.stats.mine).toBe(31);
      expect(isFresh(GEYSER.id)).toBe(true); // its library tile arrives with a pop, like any discovery
      // The screen has it now: the same answer brings nothing a second time.
      const second = await refreshForJar();
      expect(calls).toBe(2);
      expect(second).toEqual({ added: [], mineBefore: 31 });
    });

    it("brings the three of a lost opening, and nothing when the library is the one on screen", async () => {
      ready(GROWING);
      setTransport(async () => jsonResponse(bootResponse({ stats: { ...STATS, mine: 33 }, jar: EMPTY, library: [entry(STEAM), entry(GEYSER), entry(CLOUD), entry(RAIN)] })));
      expect((await refreshForJar()).added.map((e) => e.name)).toEqual(["Geyser", "Cloud", "Rain"]);
      expect(useGame.getState().jar).toEqual(EMPTY);
      ready(GROWING);
      setTransport(async () => jsonResponse(bootResponse({ stats: STATS, jar: GROWING, library: [entry(STEAM)] })));
      expect(await refreshForJar()).toEqual({ added: [], mineBefore: 30 });
    });

    it("brings nothing when the refresh fails, answers for another player, or one is already out", async () => {
      ready(GROWING);
      setTransport(async () => jsonResponse({ error: "unauthorized", message: "no" }, 401));
      expect(await refreshForJar()).toEqual({ added: [], mineBefore: 30 });
      setTransport(async () => jsonResponse(bootResponse({ player: { ...PLAYER, id: "someone-else" }, jar: EMPTY, library: [entry(GEYSER)] })));
      expect(await refreshForJar()).toEqual({ added: [], mineBefore: 30 });
      expect(useGame.getState().owned[GEYSER.id]).toBeUndefined();
      // A refresh is out (a new day's): the second one is not sent, and has nothing of its own to show.
      let answer!: (r: Response) => void;
      let calls = 0;
      setTransport(() => {
        calls++;
        return new Promise<Response>((resolve) => (answer = resolve));
      });
      const out = refreshGame();
      expect(await refreshForJar()).toEqual({ added: [], mineBefore: 30 });
      answer(jsonResponse(bootResponse({ stats: { ...STATS, mine: 31 }, jar: GROWING, library: [entry(STEAM), entry(GEYSER)] })));
      expect(await out).toBe(true);
      expect(calls).toBe(1);
      expect(useGame.getState().owned[GEYSER.id]).toBeDefined();
    });

    it("refreshGame still answers true or false, and folds the same things in", async () => {
      ready(EMPTY);
      // (Lava: no other test here has made it fresh.)
      setTransport(async () => jsonResponse(bootResponse({ stats: { ...STATS, mine: 31 }, jar: GROWING, library: [entry(STEAM), entry(LAVA)] })));
      expect(await refreshGame()).toBe(true);
      expect(useGame.getState().owned[LAVA.id]).toBeDefined();
      expect(useGame.getState().jar).toEqual(GROWING);
      // A new day's refresh is quiet: no pop for what another device found.
      expect(isFresh(LAVA.id)).toBe(false);
    });
  });
});
