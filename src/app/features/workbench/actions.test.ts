// What a combine answer does on this screen once mergeTiles has it: the challenge ticks and
// their card, the gold seal, the world-first celebration, the goal toasts with their one tip
// line (the Night Jar's line at 25 among them), and the events. Each test loads fresh modules over memory Web Storage, a fake transport
// that answers POST /api/combine, and fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CombineResponse, DailyChallengeDTO, ElementDTO, JarState, Tier } from "../../../shared/api.ts";
import { localDay } from "../../../shared/dates.ts";
import type { SaveLabState } from "../../lib/saveLab.ts";

type Mods = {
  game: typeof import("../../state/game.ts");
  ui: typeof import("../../state/ui.ts");
  canvas: typeof import("../../state/canvas.ts");
  actions: typeof import("./actions.ts");
};

let m: Mods;
let gtag: ReturnType<typeof vi.fn>;
/** What the server answers every combine with. */
let answer: CombineResponse;
/** How many combines reached the server. */
let requests: number;

function memoryStorage(): Storage {
  const s = new Map<string, string>();
  return {
    get length() {
      return s.size;
    },
    clear: () => s.clear(),
    getItem: (k) => s.get(k) ?? null,
    key: (i) => [...s.keys()][i] ?? null,
    removeItem: (k) => void s.delete(k),
    setItem: (k, v) => void s.set(k, String(v)),
  };
}

function el(id: string, name: string): ElementDTO {
  return { id, name, emoji: null, img: null, art: "missing", description: null, notable: false, depth: 1, rarity: "common", starter: false };
}

const FIRE = el("1", "Fire");
const WATER = el("2", "Water");
const EARTH = el("3", "Earth");
const STEAM = el("10", "Steam");
const MUD = el("11", "Mud");
const LAVA = el("12", "Lava");
const GEYSER = el("20", "Geyser");

/** Today's challenge (Steam easy, Mud hard, Lava expert) with these tiers ticked. */
function challenge(ticked: Tier[] = []): DailyChallengeDTO {
  const target = (tier: Tier, element: ElementDTO) => ({ tier, element, steps: 1, completed: ticked.includes(tier) });
  return { day: localDay(), targets: [target("easy", STEAM), target("hard", MUD), target("expert", LAVA)] };
}

/** A server answer for `result`: not new and nothing completed, unless `over` says so. */
function combineRes(result: ElementDTO, over: Partial<CombineResponse> = {}): CombineResponse {
  return { result, newForPlayer: false, firstEver: false, recipeNew: false, completed: [], ...over };
}

/** A ready game that owns Fire, Water, Earth and `found`, with `shown` as the challenge on screen. */
function boot(shown: DailyChallengeDTO | null, found: ElementDTO[] = []): void {
  const mine = [FIRE, WATER, EARTH, ...found];
  m.game.useGame.setState({
    status: "ready",
    player: { id: "p1", createdAt: "", legacy: false },
    elements: Object.fromEntries([...mine, ...(shown?.targets.map((t) => t.element) ?? [])].map((e) => [e.id, e])),
    owned: Object.fromEntries(mine.map((e) => [e.id, { discoveredAt: "2026-12-01T00:00:00.000Z", first: false }])),
    stats: { known: 100, mine: mine.length, firsts: 0, challengesCompleted: 4, streak: { current: 2, best: 5 } },
    challenge: shown,
    history: [],
    day: localDay(),
  });
}

/** Put two tiles on the workbench, combine them and let the answer land. */
async function merge(a: ElementDTO, b: ElementDTO): Promise<void> {
  const uids = [m.canvas.addTile({ elementId: a.id, x: 100, y: 100 }), m.canvas.addTile({ elementId: b.id, x: 200, y: 100 })];
  const merged = m.actions.mergeTiles(uids, { x: 150, y: 100 });
  await vi.advanceTimersByTimeAsync(1_000);
  await merged;
}

/** The params of every GA event of this name so far. */
const events = (name: string) => gtag.mock.calls.filter((c) => c[0] === "event" && c[1] === name).map((c): unknown => c[2]);
const celebrations = () => m.ui.useUi.getState().celebrations;
const toastKinds = () => m.ui.useUi.getState().toasts.map((t) => t.kind);
const ticked = () => m.game.useGame.getState().challenge?.targets.filter((t) => t.completed).map((t) => t.tier);
const completedCount = () => m.game.useGame.getState().stats.challengesCompleted;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  gtag = vi.fn();
  requests = 0;
  vi.stubGlobal("window", { localStorage: memoryStorage(), sessionStorage: memoryStorage(), addEventListener: () => {}, gtag });
  const api = await import("../../lib/api.ts");
  m = {
    game: await import("../../state/game.ts"),
    ui: await import("../../state/ui.ts"),
    canvas: await import("../../state/canvas.ts"),
    actions: await import("./actions.ts"),
  };
  api.setTransport(async () => {
    requests++;
    // Just what lib/api.ts reads from a Response (avoids real body streams under fake timers).
    return { ok: true, status: 200, statusText: "", headers: new Headers(), json: async () => answer } as unknown as Response;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a combine answer and the challenge on screen", () => {
  it("ticks, celebrates and counts once a tier whose completing reply was lost", async () => {
    boot(challenge());
    // The retry's answer: the lost request stored Steam and completed easy, so nothing is new.
    answer = combineRes(STEAM, { done: ["easy"] });
    await merge(FIRE, WATER);
    expect(ticked()).toEqual(["easy"]);
    expect(celebrations()).toEqual([{ kind: "challenge", tiers: ["easy"] }]);
    expect(events("challenge_complete")).toEqual([{ tier: "easy" }]);
    expect(completedCount()).toBe(5);
    // Steam made another way: the server says the same, and this screen has ticked it.
    await merge(EARTH, WATER);
    expect(requests).toBe(2);
    expect(celebrations()).toHaveLength(1);
    expect(events("challenge_complete")).toHaveLength(1);
    expect(completedCount()).toBe(5);
  });

  it("does nothing for a done tier this screen already shows ticked", async () => {
    boot(challenge(["easy"]), [STEAM]);
    answer = combineRes(STEAM, { done: ["easy"] });
    await merge(FIRE, WATER);
    expect(requests).toBe(1);
    expect(ticked()).toEqual(["easy"]);
    expect(celebrations()).toEqual([]);
    expect(events("challenge_complete")).toEqual([]);
    expect(completedCount()).toBe(4);
  });

  it("follows `completed` when the server sends no `done`, as before", async () => {
    boot(challenge(["easy"]), [STEAM]);
    answer = combineRes(MUD, { newForPlayer: true, completed: ["hard"], entry: { ...MUD, discoveredAt: "2026-12-14T10:00:00.000Z", first: false } });
    await merge(EARTH, WATER);
    expect(ticked()).toEqual(["easy", "hard"]);
    expect(celebrations()).toEqual([{ kind: "challenge", tiers: ["hard"] }]);
    expect(events("challenge_complete")).toEqual([{ tier: "hard" }]);
    expect(completedCount()).toBe(5);
  });

  it("opens no card when the server completed a tier and no challenge is on screen", async () => {
    boot(null);
    answer = combineRes(STEAM, { newForPlayer: true, completed: ["easy"], done: ["easy"] });
    await merge(FIRE, WATER);
    expect(m.game.useGame.getState().owned[STEAM.id]).toBeDefined();
    expect(celebrations()).toEqual([]);
    expect(events("challenge_complete")).toEqual([]);
  });
});

describe("a combine answer and the gold seal", () => {
  it("seals an element found first on a request whose reply was lost, without the world-first celebration", async () => {
    boot(challenge());
    // The retry's answer: not new, not created by this request, but this player was first.
    answer = combineRes(GEYSER, { first: true });
    await merge(FIRE, WATER);
    expect(m.game.useGame.getState().owned[GEYSER.id]).toMatchObject({ first: true });
    // A plain new element here: its toast and effect, no card, no gold toast, no first_discovery.
    expect(celebrations()).toEqual([]);
    expect(toastKinds()).toEqual(["new", "undo"]);
    expect(m.canvas.useCanvas.getState().tiles.find((t) => t.elementId === GEYSER.id)?.fx).toBe("new");
    expect(events("first_discovery")).toEqual([]);
    expect(events("discovery")).toEqual([{ first: false, rarity: "common" }]);
  });

  it("still celebrates a world-first from firstEver", async () => {
    boot(challenge());
    answer = combineRes(GEYSER, {
      newForPlayer: true,
      firstEver: true,
      recipeNew: true,
      first: true,
      entry: { ...GEYSER, discoveredAt: "2026-12-14T10:00:00.000Z", first: true },
    });
    await merge(FIRE, WATER);
    expect(m.game.useGame.getState().owned[GEYSER.id]).toMatchObject({ first: true });
    expect(celebrations()).toMatchObject([{ kind: "first", elementId: GEYSER.id }]);
    expect(events("first_discovery")).toHaveLength(1);
  });
});

describe("a goal toast and its one tip line", () => {
  const SAVE_TIP = "This computer may forget your lab when you sign out.";
  const LAB_KEY_TIP = "Tip: a lab key opens this lab on any computer.";
  const LAB_KEY_TIP_SEEN = "ia:labKeyTip";
  const NOT_FLAGGED: SaveLabState = { arm: null, forgets: false, saved: false, entered: false };
  const UNSAVED: SaveLabState = { arm: "treatment", forgets: true, saved: false, entered: false };
  const SAVED: SaveLabState = { ...UNSAVED, saved: true };
  /** Every way the save surfaces are off: the control arm, a computer never flagged, a server that sends no arm. */
  const NOT_ACTIVE: [string, SaveLabState][] = [
    ["the control arm", { ...UNSAVED, arm: "control" }],
    ["a computer that was never flagged", { ...UNSAVED, forgets: false }],
    ["a response without saveLab", NOT_FLAGGED],
    ["a flagged computer whose server sends no arm", { ...UNSAVED, arm: null }],
  ];

  /** Reach the `rung` goal: a library one short of it, and a combine that finds a new element. `jar`: the game's Night Jar (null: none). */
  async function reach(rung: number, saveLab: SaveLabState, jar: JarState | null = null): Promise<void> {
    boot(challenge());
    m.game.useGame.setState((s) => ({ stats: { ...s.stats, mine: rung - 1 }, saveLab, jar }));
    answer = combineRes(GEYSER, { newForPlayer: true, entry: { ...GEYSER, discoveredAt: "2026-12-14T10:00:00.000Z", first: false } });
    await merge(FIRE, WATER);
    expect(m.game.useGame.getState().stats.mine).toBe(rung);
  }
  const goalToast = () => m.ui.useUi.getState().toasts.find((t) => t.kind === "milestone");
  const spoken = () => m.ui.useUi.getState().live.polite;
  const tipSeen = () => window.localStorage.getItem(LAB_KEY_TIP_SEEN);

  /** Today's toast at 25 and 100: the goal alone. */
  function expectPlain(rung: number, next: number): void {
    const toast = goalToast()!;
    expect(toast.milestone).toEqual({ rung, next, tip: undefined });
    expect(toast.action).toBeUndefined();
    expect(toast.duration).toBe(3_500);
    expect(spoken()).toBe(`New: Geyser. Goal reached: ${rung} elements.`);
  }

  /** Today's toast at 50: the lab key tip and "See my key", which opens Stats. */
  function expectSeeMyKey(): void {
    const toast = goalToast()!;
    expect(toast.milestone).toEqual({ rung: 50, next: 100, tip: LAB_KEY_TIP });
    expect(toast.action?.label).toBe("See my key");
    expect(toast.duration).toBe(9_000);
    expect(spoken()).toBe(`New: Geyser. Goal reached: 50 elements. ${LAB_KEY_TIP} Your lab key is in Stats.`);
    expect(tipSeen()).toBe("1");
    toast.action!.run();
    expect(m.ui.useUi.getState().sheet).toBe("stats");
  }

  for (const [rung, next] of [
    [25, 50],
    [50, 100],
  ] as const) {
    it(`active and not saved at ${rung}: the save tip and "Save my lab", which opens the Save card`, async () => {
      await reach(rung, UNSAVED);
      const toast = goalToast()!;
      expect(toast.text).toBe(`Goal reached: ${rung} elements! Next goal: ${next}.`);
      expect(toast.milestone).toEqual({ rung, next, tip: SAVE_TIP });
      expect(toast.action?.label).toBe("Save my lab");
      expect(spoken()).toBe(`New: Geyser. Goal reached: ${rung} elements. ${SAVE_TIP} Your lab key is in Stats.`);
      // In place of the lab key tip, which is not used up.
      expect(tipSeen()).toBeNull();
      toast.action!.run();
      expect(m.ui.useUi.getState().sheet).toBe("saveLab");
    });
  }

  it("the save tip is a toast like today's tip: nine seconds, then gone on its own", async () => {
    await reach(25, UNSAVED);
    expect(goalToast()!.duration).toBe(9_000);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(goalToast()).toBeUndefined();
  });

  it("active and not saved at 100: no tip", async () => {
    await reach(100, UNSAVED);
    expectPlain(100, 150);
  });

  it("active and saved at 25: today's toast, no tip", async () => {
    await reach(25, SAVED);
    expectPlain(25, 50);
  });

  it("active and saved at 50: today's See my key tip", async () => {
    await reach(50, SAVED);
    expectSeeMyKey();
  });

  for (const [name, saveLab] of NOT_ACTIVE) {
    it(`${name} at 25: today's toast, no tip`, async () => {
      await reach(25, saveLab);
      expectPlain(25, 50);
    });

    it(`${name} at 50: today's See my key tip`, async () => {
      await reach(50, saveLab);
      expectSeeMyKey();
    });
  }

  it("today's See my key tip still shows once per browser", async () => {
    window.localStorage.setItem(LAB_KEY_TIP_SEEN, "1");
    await reach(50, NOT_FLAGGED);
    expectPlain(50, 100);
  });

  describe("the Night Jar's line", () => {
    const JAR_LINE = "New in your lab: the Night Jar.";
    const EMPTY_JAR: JarState = { planted: null, setDay: null };

    it("a game with a jar at 25: the goal toast says the jar is new, with no button", async () => {
      await reach(25, NOT_FLAGGED, EMPTY_JAR);
      const toast = goalToast()!;
      expect(toast.text).toBe("Goal reached: 25 elements! Next goal: 50.");
      expect(toast.milestone).toEqual({ rung: 25, next: 50, tip: JAR_LINE });
      expect(toast.action).toBeUndefined();
      expect(toast.duration).toBe(9_000); // a line to read
      // Spoken without the lab key sentence, which belongs to the key tips.
      expect(spoken()).toBe(`New: Geyser. Goal reached: 25 elements. ${JAR_LINE}`);
      // The jar is on the workbench from this element on.
      expect(m.game.jarActive(m.game.useGame.getState())).toBe(true);
    });

    it("a game without a jar at 25: today's toast", async () => {
      await reach(25, NOT_FLAGGED, null);
      expectPlain(25, 50);
      expect(m.game.jarActive(m.game.useGame.getState())).toBe(false);
    });

    // A computer that forgets a lab that is not saved has no jar (lib/nightJar.ts jarKept): its
    // promise of tomorrow would be broken at sign-out. So no line about it, in either arm.
    it("a computer that forgets, not saved, treatment arm at 25: the save tip, and no jar", async () => {
      await reach(25, UNSAVED, EMPTY_JAR);
      const toast = goalToast()!;
      expect(toast.milestone).toEqual({ rung: 25, next: 50, tip: SAVE_TIP });
      expect(toast.action?.label).toBe("Save my lab");
      expect(spoken()).toBe(`New: Geyser. Goal reached: 25 elements. ${SAVE_TIP} Your lab key is in Stats.`);
      expect(m.game.jarActive(m.game.useGame.getState())).toBe(false);
    });

    it("a computer that forgets, not saved, control arm at 25: today's toast, and no jar", async () => {
      await reach(25, { ...UNSAVED, arm: "control" }, EMPTY_JAR);
      expectPlain(25, 50);
      expect(JSON.stringify(m.ui.useUi.getState().toasts)).not.toContain("Night Jar");
      expect(m.game.jarActive(m.game.useGame.getState())).toBe(false);
    });

    it("a computer that forgets, saved, treatment arm at 25: the jar's line, and the jar", async () => {
      await reach(25, SAVED, EMPTY_JAR);
      expect(goalToast()!.milestone).toEqual({ rung: 25, next: 50, tip: JAR_LINE });
      expect(m.game.jarActive(m.game.useGame.getState())).toBe(true);
    });

    it("a computer that forgets, saved, control arm at 25: the jar's line, and the jar", async () => {
      await reach(25, { ...SAVED, arm: "control" }, EMPTY_JAR);
      expect(goalToast()!.milestone).toEqual({ rung: 25, next: 50, tip: JAR_LINE });
      expect(m.game.jarActive(m.game.useGame.getState())).toBe(true);
    });

    it("a computer that was never flagged at 25: the jar's line, whatever the arm", async () => {
      await reach(25, { ...UNSAVED, forgets: false, arm: "control" }, EMPTY_JAR);
      expect(goalToast()!.milestone).toEqual({ rung: 25, next: 50, tip: JAR_LINE });
    });

    it("a game with a jar at 50: today's See my key tip", async () => {
      await reach(50, NOT_FLAGGED, EMPTY_JAR);
      expectSeeMyKey();
    });

    it("a game with a jar at 100: no line", async () => {
      await reach(100, NOT_FLAGGED, EMPTY_JAR);
      expectPlain(100, 150);
    });
  });
});
