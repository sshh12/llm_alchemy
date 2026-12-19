// The Night Jar's actions on this screen (actions.ts): a tap and a dropped tile, planting,
// opening, the new elements arriving, the ready toast, what a failed request leaves behind (and
// what the re-sync after it brings), and the tiles that must not come to rest under the jar.
// Each test loads fresh modules over memory Web Storage, a fake transport and fake timers, as
// actions.test.ts does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BootstrapResponse, DailyChallengeDTO, ElementDTO, JarState, LibraryEntry, PlayerResponse } from "../../../shared/api.ts";
import { addDays, localDay } from "../../../shared/dates.ts";
import type { Rect } from "../../lib/geometry.ts";
import type { SaveLabState } from "../../lib/saveLab.ts";

type Mods = {
  game: typeof import("../../state/game.ts");
  ui: typeof import("../../state/ui.ts");
  canvas: typeof import("../../state/canvas.ts");
  actions: typeof import("./actions.ts");
};
type JarAnswer = Extract<PlayerResponse, { action: "jar-set" | "jar-open" }>;

let m: Mods;
let gtag: ReturnType<typeof vi.fn>;
/** Every request body that reached the server, by path. */
let sent: { path: string; body: Record<string, unknown> }[];
/** What POST /api/player answers: a body, or a status and an error code, or "drop" (no reply at all). */
let player: JarAnswer | { status: number; error: string } | "drop";
/** What POST /api/bootstrap answers (the re-sync after a 400). */
let boot: BootstrapResponse | null;
/** Set to hold POST /api/player until released. */
let gate: Promise<void> | null;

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
  return { id, name, emoji: null, img: `/img/${id}.webp`, art: "ready", description: null, notable: false, depth: 1, rarity: "common", starter: false };
}
const entry = (e: ElementDTO): LibraryEntry => ({ ...e, discoveredAt: "2026-12-16T09:00:00.000Z", first: false });

const FIRE = el("1", "Fire");
const WATER = el("2", "Water");
const STEAM = el("10", "Steam");
const GEYSER = el("20", "Geyser");
const CLOUD = el("21", "Cloud");
const RAIN = el("22", "Rain");
const TODAY = localDay();
const EMPTY: JarState = { planted: null, setDay: null };
const GROWING: JarState = { planted: STEAM, setDay: TODAY };
const READY: JarState = { planted: STEAM, setDay: addDays(TODAY, -1) };
const PLAYER = { id: "p1", createdAt: "", legacy: false };
/** "Not saved" on a computer that forgets its player, with a lab that is not saved there, in each arm. */
const FORGOTTEN: SaveLabState = { arm: "treatment", forgets: true, saved: false, entered: false };
const FORGOTTEN_CONTROL: SaveLabState = { ...FORGOTTEN, arm: "control" };

/** A ready game that owns Fire, Water and Steam, with `jar` and a library of `mine`. */
function start(jar: JarState | null, mine = 30, challenge: DailyChallengeDTO | null = null): void {
  const own = [FIRE, WATER, STEAM];
  m.game.useGame.setState({
    status: "ready",
    player: PLAYER,
    elements: Object.fromEntries(own.map((e) => [e.id, e])),
    owned: Object.fromEntries(own.map((e) => [e.id, { discoveredAt: "2026-12-01T00:00:00.000Z", first: false }])),
    stats: { known: 100, mine, firsts: 0, challengesCompleted: 4, streak: { current: 2, best: 5 } },
    challenge,
    history: [],
    day: TODAY,
    jar,
  });
}

/** Measure the workbench, so tiles can be placed on it. */
const bench = () => m.canvas.setBounds({ w: 800, h: 600, left: 8, right: 8, top: 8, bottom: 8 }, 76, []);
/** The jar's box at the top right of that workbench, as Workbench.tsx measures it (a 56 px jar and 6 px of clearance). */
const JAR_BOX: Rect = { x: 800 - 12 - 56 - 6, y: 80 - 6, w: 56 + 12, h: 56 + 12 };
/** The same workbench with the jar on it. */
const benchWithJar = () => m.canvas.setBounds({ w: 800, h: 600, left: 8, right: 8, top: 8, bottom: 8 }, 76, [JAR_BOX], false, [JAR_BOX]);
/** Whether a 76 px tile centred at `p` touches the jar's box. */
const underJar = (p: { x: number; y: number }, box: Rect = JAR_BOX) => p.x + 38 > box.x && p.x - 38 < box.x + box.w && p.y + 38 > box.y && p.y - 38 < box.y + box.h;
/** Put a tile on the workbench and select it. */
function select(...elements: ElementDTO[]): string[] {
  const uids = elements.map((e, i) => m.canvas.addTile({ elementId: e.id, x: 100 + i * 100, y: 100 }));
  m.canvas.setSelection(uids, uids.length > 1);
  return uids;
}
/** Let the answer land and every timer up to `ms` run. */
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

const events = (name: string) => gtag.mock.calls.filter((c) => c[0] === "event" && c[1] === name).map((c): unknown => c[2]);
const eventNames = () => gtag.mock.calls.filter((c) => c[0] === "event").map((c) => String(c[1]));
const toasts = () => m.ui.useUi.getState().toasts;
const toastTexts = (kind: string) => toasts().filter((t) => t.kind === kind).map((t) => t.text);
const jar = () => m.game.useGame.getState().jar;
const mine = () => m.game.useGame.getState().stats.mine;
const requests = (path = "/api/player") => sent.filter((s) => s.path === path).map((s) => s.body);
const tilesOf = (e: ElementDTO) => m.canvas.useCanvas.getState().tiles.filter((t) => t.elementId === e.id);
const spoken = () => m.ui.useUi.getState().live;

const set = (granted: ElementDTO[], state: JarState = GROWING): JarAnswer => ({ ok: true, action: "jar-set", jar: state, granted: granted.map(entry) });
const opened = (granted: ElementDTO[]): JarAnswer => ({ ok: true, action: "jar-open", jar: EMPTY, granted: granted.map(entry) });

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  gtag = vi.fn();
  sent = [];
  player = "drop";
  boot = null;
  gate = null;
  vi.stubGlobal("window", { localStorage: memoryStorage(), sessionStorage: memoryStorage(), addEventListener: () => {}, gtag });
  const api = await import("../../lib/api.ts");
  m = {
    game: await import("../../state/game.ts"),
    ui: await import("../../state/ui.ts"),
    canvas: await import("../../state/canvas.ts"),
    actions: await import("./actions.ts"),
  };
  // Just what lib/api.ts reads from a Response (avoids real body streams under fake timers).
  const reply = (status: number, body: unknown) => ({ ok: status === 200, status, statusText: "", headers: new Headers(), json: async () => body }) as unknown as Response;
  api.setTransport(async (path, init) => {
    sent.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    if (path === "/api/bootstrap") return boot ? reply(200, boot) : reply(401, { error: "unauthorized", message: "no" });
    if (gate) await gate;
    if (player === "drop") throw new TypeError("Failed to fetch");
    if ("error" in player) return reply(player.status, { error: player.error, message: player.error });
    return reply(200, player);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a page without a jar", () => {
  it("does nothing on a tap, a dropped tile or a planting, and sends nothing", async () => {
    for (const [state, size, saveLab] of [
      [null, 300, null], // the control arm, an older server, the jar switched off
      [EMPTY, 24, null], // a jar that is not on the workbench yet
      // A computer that forgets a lab that is not saved: no jar, whatever the server's jar holds.
      [EMPTY, 30, FORGOTTEN],
      [READY, 30, FORGOTTEN],
      [READY, 30, FORGOTTEN_CONTROL],
    ] as const) {
      start(state, size);
      if (saveLab) m.game.useGame.setState({ saveLab });
      bench();
      select(STEAM);
      m.actions.tapJar();
      m.actions.dropOnJar(STEAM.id);
      m.actions.stackOnJar();
      m.actions.jarIsReady();
      await m.actions.plantJar(STEAM.id);
      await m.actions.openJar();
      await settle(2_000);
      expect(sent).toEqual([]);
      expect(toasts()).toEqual([]);
      expect(m.actions.useJarUi.getState()).toEqual({ busy: false, offered: null, pop: false });
      expect(m.canvas.useCanvas.getState().selection).toHaveLength(1);
    }
    expect(eventNames()).toEqual([]);
  });
});

describe("a computer that forgets its lab", () => {
  it("has the jar, with its ready toast, as soon as the lab is saved there", async () => {
    start(READY);
    m.game.useGame.setState({ saveLab: FORGOTTEN });
    m.actions.jarIsReady();
    m.actions.tapJar();
    expect(toasts()).toEqual([]);
    expect(sent).toEqual([]);
    // The type-back check passed (the Save card).
    m.game.labSavedHere();
    m.actions.jarIsReady();
    expect(toasts().filter((t) => t.testId === "jar-ready")).toHaveLength(1);
    player = opened([GEYSER]);
    m.actions.tapJar();
    await settle();
    expect(requests()).toEqual([{ action: "jar-open", clientDate: TODAY }]);
    expect(jar()).toEqual(EMPTY);
  });

  it("has the jar where the lab was saved before, in either arm", async () => {
    for (const arm of ["treatment", "control"] as const) {
      start(EMPTY);
      m.game.useGame.setState({ saveLab: { ...FORGOTTEN, arm, saved: true } });
      m.actions.tapJar();
      expect(m.actions.useJarUi.getState().pop, arm).toBe(true);
      m.actions.closeJarPopover();
    }
  });
});

describe("a tap on the empty jar", () => {
  it("opens the popover with nothing selected, and closes it again", () => {
    start(EMPTY);
    m.actions.tapJar();
    expect(m.actions.useJarUi.getState().pop).toBe(true);
    expect(spoken().polite).toBe("Night Jar. Drop one of your elements in. It grows new elements while you are away, ready tomorrow.");
    m.actions.tapJar();
    expect(m.actions.useJarUi.getState().pop).toBe(false);
    m.actions.tapJar();
    m.actions.closeJarPopover();
    expect(m.actions.useJarUi.getState().pop).toBe(false);
    expect(sent).toEqual([]);
  });

  it("plants the selected tile: one new element at once, the jar growing, and the tile still on the workbench", async () => {
    start(EMPTY);
    bench();
    const [uid] = select(STEAM);
    player = set([GEYSER]);
    m.actions.tapJar();
    // While the request is out the jar holds the element's picture and takes no second tap.
    expect(m.actions.useJarUi.getState()).toEqual({ busy: true, offered: STEAM.id, pop: false });
    m.actions.tapJar();
    await settle();
    expect(requests()).toEqual([{ action: "jar-set", id: STEAM.id, clientDate: TODAY }]);
    expect(jar()).toEqual(GROWING);
    expect(m.actions.useJarUi.getState()).toEqual({ busy: false, offered: null, pop: false });
    // Nothing is used up: the tile is where it was, no longer selected.
    expect(m.canvas.useCanvas.getState().tiles.find((t) => t.uid === uid)).toMatchObject({ elementId: STEAM.id, x: 100, y: 100 });
    expect(m.canvas.useCanvas.getState().selection).toEqual([]);
    // The new element: in the library, with a new discovery's toast, and on the workbench.
    expect(m.game.useGame.getState().owned[GEYSER.id]).toBeDefined();
    expect(mine()).toBe(31);
    expect(toasts().map((t) => [t.kind, t.text])).toEqual([
      ["new", "Geyser"],
      ["info", "Steam is growing in the Night Jar. 3 more new elements tomorrow."],
    ]);
    expect(toasts()[0]).toMatchObject({ elementId: GEYSER.id, duration: 2_500 });
    expect(tilesOf(GEYSER)).toHaveLength(1);
    expect(spoken().polite).toBe("New: Geyser. Steam is growing in the Night Jar. 3 more new elements tomorrow.");
    // The tile gets the sparkle of a new discovery once it has landed.
    expect(tilesOf(GEYSER)[0]!.fx).toBe("spawn");
    await settle(500);
    expect(tilesOf(GEYSER)[0]!.fx).toBe("new");
  });

  it("is no combine: one jar event and its jar_planted with the device, and no combine or discovery event", async () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 7) Mobile Safari/537.36", maxTouchPoints: 5 });
    start(EMPTY);
    select(STEAM);
    player = set([GEYSER]);
    m.actions.tapJar();
    await settle(1_000);
    expect(events("jar")).toEqual([{ action: "set" }]);
    expect(events("jar_planted")).toEqual([{ device: "android" }]);
    expect(eventNames()).toEqual(["jar", "jar_planted"]);
    expect(m.ui.useUi.getState().celebrations).toEqual([]);
    expect(m.game.useGame.getState().stats).toMatchObject({ firsts: 0, known: 100, challengesCompleted: 4 });
  });

  it("says so when nothing grows from the element, and stays empty", async () => {
    start(EMPTY);
    bench();
    select(FIRE);
    player = set([], EMPTY);
    m.actions.tapJar();
    await settle();
    expect(requests()).toEqual([{ action: "jar-set", id: FIRE.id, clientDate: TODAY }]);
    expect(jar()).toEqual(EMPTY);
    expect(toasts().map((t) => [t.kind, t.text])).toEqual([["info", "Fire will not grow. Try another element."]]);
    expect(events("jar")).toEqual([{ action: "refused" }]);
    expect(events("jar_planted")).toEqual([]); // nothing went in
    expect(mine()).toBe(30);
    expect(m.actions.useJarUi.getState()).toEqual({ busy: false, offered: null, pop: false });
    // Another element can be tried at once.
    select(STEAM);
    player = set([GEYSER]);
    m.actions.tapJar();
    await settle();
    expect(jar()).toEqual(GROWING);
  });

  it("takes one element at a time: two selected tiles get a sentence and no request", () => {
    start(EMPTY);
    bench();
    select(FIRE, WATER);
    m.actions.tapJar();
    expect(toastTexts("info")).toEqual(["The Night Jar takes one element at a time."]);
    expect(sent).toEqual([]);
    expect(m.canvas.useCanvas.getState().selection).toHaveLength(2);
  });

  it("never plants an element the player does not have", async () => {
    start(EMPTY);
    await m.actions.plantJar(GEYSER.id);
    expect(sent).toEqual([]);
  });
});

describe("a tap on a growing jar", () => {
  it("says when it will be ready, whatever is selected, and sends nothing", () => {
    start(GROWING);
    bench();
    select(FIRE);
    m.actions.tapJar();
    expect(m.actions.useJarUi.getState().pop).toBe(true);
    expect(spoken().polite).toBe("Steam is growing. Open the jar tomorrow for 3 new elements. It waits for you as long as you need.");
    expect(sent).toEqual([]);
    expect(m.canvas.useCanvas.getState().selection).toHaveLength(1);
  });

  it("is not planted in again", async () => {
    start(GROWING);
    await m.actions.plantJar(FIRE.id);
    expect(sent).toEqual([]);
  });

  it("is not opened today", async () => {
    start(GROWING);
    await m.actions.openJar();
    expect(sent).toEqual([]);
    expect(m.actions.useJarUi.getState().pop).toBe(true);
  });
});

describe("a ready jar", () => {
  it("says so once per page load, with a button that opens it", async () => {
    // Not for a jar that is still growing.
    start(GROWING);
    m.actions.jarIsReady();
    expect(toasts()).toEqual([]);
    start(READY);
    m.actions.jarIsReady();
    m.actions.jarIsReady();
    const ready = toasts().filter((t) => t.testId === "jar-ready");
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ kind: "info", text: "Your Night Jar is ready." });
    expect(ready[0]!.action?.label).toBe("Open");
    player = opened([GEYSER, CLOUD, RAIN]);
    ready[0]!.action!.run();
    await settle();
    expect(requests()).toEqual([{ action: "jar-open", clientDate: TODAY }]);
    expect(jar()).toEqual(EMPTY);
  });

  it("says so again for the next planting in a tab that stays open, once", async () => {
    // Planted yesterday: ready today, said once.
    start(READY);
    bench();
    m.actions.jarIsReady();
    expect(toasts().filter((t) => t.testId === "jar-ready")).toHaveLength(1);
    // Opened and planted again today, in the same tab.
    player = opened([GEYSER]);
    m.actions.tapJar();
    await settle();
    expect(jar()).toEqual(EMPTY);
    select(STEAM);
    player = set([CLOUD]);
    m.actions.tapJar();
    await settle(12_000); // every toast of today is gone
    expect(jar()).toEqual(GROWING);
    m.actions.jarIsReady();
    expect(toasts()).toEqual([]);
    // The tab is still open tomorrow: that jar is ready, and says so.
    vi.setSystemTime(new Date(`${addDays(TODAY, 1)}T12:00:00`));
    m.actions.jarIsReady();
    m.actions.jarIsReady();
    const ready = toasts().filter((t) => t.testId === "jar-ready");
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ kind: "info", text: "Your Night Jar is ready." });
    // Gone on its own, it does not come back for the same planting.
    await settle(12_000);
    m.actions.jarIsReady();
    expect(toasts()).toEqual([]);
  });

  it("opens on a tap: three new elements arrive one by one and the jar is empty again", async () => {
    start(READY);
    bench();
    m.actions.jarIsReady();
    select(FIRE); // a selection does not turn the tap into a planting
    player = opened([GEYSER, CLOUD, RAIN]);
    m.actions.tapJar();
    expect(m.actions.useJarUi.getState().busy).toBe(true);
    await settle();
    expect(requests()).toEqual([{ action: "jar-open", clientDate: TODAY }]);
    expect(jar()).toEqual(EMPTY);
    // All three are in the library at once; the tap that opened it took the ready toast away.
    expect(mine()).toBe(33);
    expect(toasts().some((t) => t.testId === "jar-ready")).toBe(false);
    expect(spoken().polite).toBe("New: Geyser, Cloud and Rain.");
    // On screen they come one by one.
    expect(toastTexts("new")).toEqual(["Geyser"]);
    expect(tilesOf(GEYSER)).toHaveLength(1);
    expect(tilesOf(CLOUD)).toHaveLength(0);
    await settle(600);
    expect(toastTexts("new")).toEqual(["Geyser", "Cloud"]);
    await settle(600);
    expect(toastTexts("new")).toEqual(["Geyser", "Cloud", "Rain"]);
    expect([GEYSER, CLOUD, RAIN].map((e) => tilesOf(e).length)).toEqual([1, 1, 1]);
    expect(events("jar")).toEqual([{ action: "open" }]);
    expect(eventNames()).toEqual(["jar"]);
    expect(m.ui.useUi.getState().celebrations).toEqual([]);
    // Each tile is an undo step, like a tapped library element.
    expect(m.canvas.useCanvas.getState().undo).toHaveLength(3);
  });

  it("says so when it gave nothing", async () => {
    start(READY);
    player = opened([]);
    m.actions.tapJar();
    await settle();
    expect(jar()).toEqual(EMPTY);
    expect(toasts().map((t) => [t.kind, t.text])).toEqual([["info", "The jar was empty this time. Try another element."]]);
    expect(events("jar")).toEqual([{ action: "open" }]);
  });

  it("gives fewer than three when the world has no more", async () => {
    start(READY);
    player = opened([GEYSER]);
    m.actions.tapJar();
    await settle(2_000);
    expect(toastTexts("new")).toEqual(["Geyser"]);
    expect(mine()).toBe(31);
    expect(spoken().polite).toBe("New: Geyser.");
  });

  it("still puts the elements in the library when the workbench has no room or is not measured", async () => {
    start(READY);
    player = opened([GEYSER, CLOUD]);
    m.actions.tapJar();
    await settle(1_000);
    expect(mine()).toBe(32);
    expect(m.canvas.useCanvas.getState().tiles).toEqual([]);
    expect(toasts().filter((t) => t.kind === "error")).toEqual([]);
  });
});

describe("a goal reached with the jar's elements", () => {
  it("gets its toast with a single element, as for any discovery", async () => {
    start(EMPTY, 49);
    select(STEAM);
    player = set([GEYSER]);
    m.actions.tapJar();
    await settle();
    const goal = toasts().find((t) => t.kind === "milestone")!;
    expect(goal.milestone).toMatchObject({ rung: 50, next: 100 });
    expect(spoken().polite).toContain("New: Geyser. Goal reached: 50 elements.");
  });

  it("gets its toast after the last of three, so it is not pushed out", async () => {
    start(READY, 48);
    player = opened([GEYSER, CLOUD, RAIN]);
    m.actions.tapJar();
    await settle();
    expect(toasts().some((t) => t.kind === "milestone")).toBe(false);
    await settle(1_400);
    expect(toasts().map((t) => t.kind)).toEqual(["new", "new", "milestone"]);
    expect(toasts().at(-1)!.milestone).toMatchObject({ rung: 50, next: 100 });
  });
});

describe("a tile released over the jar", () => {
  it("is planted in an empty jar", async () => {
    start(EMPTY);
    player = set([GEYSER]);
    m.actions.dropOnJar(STEAM.id);
    await settle();
    expect(requests()).toEqual([{ action: "jar-set", id: STEAM.id, clientDate: TODAY }]);
    expect(jar()).toEqual(GROWING);
  });

  it("gets the growing jar's popover, and no request", () => {
    start(GROWING);
    m.actions.dropOnJar(FIRE.id);
    expect(m.actions.useJarUi.getState().pop).toBe(true);
    expect(sent).toEqual([]);
  });

  it("gets the ready toast again over a ready jar, and no request", () => {
    start(READY);
    m.actions.jarIsReady();
    m.actions.dropOnJar(FIRE.id);
    expect(toasts().filter((t) => t.testId === "jar-ready")).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it("a gathered stack is told that the jar takes one element", () => {
    start(EMPTY);
    m.actions.stackOnJar();
    expect(toastTexts("info")).toEqual(["The Night Jar takes one element at a time."]);
    expect(sent).toEqual([]);
  });
});

describe("a jar request that fails", () => {
  /** Plant Steam by tap and let the failure land. */
  async function plantAndFail(): Promise<void> {
    select(STEAM);
    m.actions.tapJar();
    await settle();
  }

  it("leaves the jar as it was with one plain toast when no reply came", async () => {
    start(EMPTY);
    await plantAndFail();
    expect(requests()).toHaveLength(1); // never sent twice on its own
    expect(jar()).toEqual(EMPTY);
    expect(toasts().map((t) => [t.kind, t.text])).toEqual([["error", "The Night Jar did not answer. Try again."]]);
    expect(m.actions.useJarUi.getState()).toEqual({ busy: false, offered: null, pop: false });
    expect(mine()).toBe(30);
    expect(eventNames()).toEqual([]);
  });

  it("says the browser is offline when it is", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    start(READY);
    m.actions.tapJar();
    await settle();
    expect(jar()).toEqual(READY);
    expect(toastTexts("error")).toEqual(["You're offline. The Night Jar needs a connection."]);
  });

  it("keeps the jar when the server rate limits it", async () => {
    start(READY);
    player = { status: 429, error: "rate_limited" };
    m.actions.tapJar();
    await settle();
    expect(jar()).toEqual(READY);
    expect(toastTexts("error")).toEqual(["The Night Jar needs a rest. Try again later."]);
  });

  it("hides the jar for the session when the server answers 404 (switched off), and play goes on", async () => {
    start(EMPTY);
    bench();
    player = { status: 404, error: "not_found" };
    await plantAndFail();
    expect(jar()).toBeNull();
    expect(m.game.jarActive(m.game.useGame.getState())).toBe(false);
    expect(toasts().map((t) => [t.kind, t.text])).toEqual([["info", "The Night Jar is closed for now."]]);
    expect(tilesOf(STEAM)).toHaveLength(1);
    // Nothing the jar could do is left.
    m.actions.tapJar();
    m.actions.dropOnJar(STEAM.id);
    await settle();
    expect(requests()).toHaveLength(1);
  });

  /** What the server has after jar requests this screen never got the reply to: `jar`, and `found` beside Fire, Water and Steam. */
  const serverHas = (state: JarState, found: ElementDTO[], count = 30 + found.length): BootstrapResponse => ({
    player: PLAYER,
    library: [FIRE, WATER, STEAM, ...found].map(entry),
    stats: { known: 100, mine: count, firsts: 0, challengesCompleted: 4, streak: { current: 2, best: 5 } },
    challenge: null,
    history: [],
    recent: [],
    jar: state,
  });

  it("asks for the jar again after a 400: a planting whose reply was lost shows up, with what it gave", async () => {
    start(EMPTY);
    bench();
    // The first request planted Steam and gave Geyser, but its reply never came. The retry is refused.
    player = { status: 400, error: "bad_request" };
    boot = serverHas(GROWING, [GEYSER]);
    await plantAndFail();
    expect(requests("/api/bootstrap")).toEqual([{ clientDate: TODAY, refresh: true }]);
    expect(jar()).toEqual(GROWING);
    expect(m.game.useGame.getState().owned[GEYSER.id]).toBeDefined();
    expect(mine()).toBe(31);
    expect(toastTexts("error")).toEqual(["The Night Jar changed. Take another look."]);
    // Geyser arrives as it would have from the jar: a new discovery's toast, and a tile on the workbench.
    expect(toasts().filter((t) => t.kind === "new")).toMatchObject([{ text: "Geyser", elementId: GEYSER.id, duration: 2_500 }]);
    expect(tilesOf(GEYSER)).toHaveLength(1);
    expect(spoken().polite).toBe("New: Geyser.");
    await settle(500);
    expect(tilesOf(GEYSER)[0]!.fx).toBe("new");
    // It was no jar request that succeeded here, and no combine: nothing is counted.
    expect(eventNames()).toEqual([]);
    expect(m.ui.useUi.getState().celebrations).toEqual([]);
  });

  it("shows what a lost reply gave once: a second refusal brings nothing again", async () => {
    start(EMPTY);
    bench();
    player = { status: 400, error: "bad_request" };
    boot = serverHas(GROWING, [GEYSER]);
    await plantAndFail();
    expect(toastTexts("new")).toEqual(["Geyser"]);
    await settle(12_000); // every toast is gone
    // Another request the server refuses (this screen thinks the jar is ready): it re-syncs again.
    m.game.useGame.setState({ jar: READY });
    m.actions.tapJar();
    await settle(1_000);
    expect(requests("/api/bootstrap")).toHaveLength(2);
    expect(toastTexts("new")).toEqual([]);
    expect(tilesOf(GEYSER)).toHaveLength(1);
    expect(mine()).toBe(31);
  });

  it("shows the three of an opening whose reply was lost, one by one", async () => {
    start(READY);
    bench();
    player = { status: 400, error: "bad_request" };
    boot = serverHas(EMPTY, [GEYSER, CLOUD, RAIN]);
    m.actions.tapJar();
    await settle();
    expect(jar()).toEqual(EMPTY);
    expect(mine()).toBe(33);
    expect(toastTexts("new")).toEqual(["Geyser"]);
    expect(spoken().polite).toBe("New: Geyser, Cloud and Rain.");
    await settle(600);
    expect(toastTexts("new")).toEqual(["Geyser", "Cloud"]);
    await settle(600);
    expect(toastTexts("new")).toEqual(["Geyser", "Cloud", "Rain"]);
    expect([GEYSER, CLOUD, RAIN].map((e) => tilesOf(e).length)).toEqual([1, 1, 1]);
  });

  it("a goal the lost elements reach gets its toast too", async () => {
    start(EMPTY, 49);
    player = { status: 400, error: "bad_request" };
    boot = serverHas(GROWING, [GEYSER], 50);
    await plantAndFail();
    expect(toasts().find((t) => t.kind === "milestone")?.milestone).toMatchObject({ rung: 50, next: 100 });
    expect(spoken().polite).toContain("New: Geyser. Goal reached: 50 elements.");
  });

  it("shows nothing when the re-sync brings no element: another tab planted the jar", async () => {
    start(EMPTY);
    bench();
    player = { status: 400, error: "bad_request" };
    boot = serverHas(GROWING, []);
    await plantAndFail();
    await settle(1_000);
    expect(jar()).toEqual(GROWING);
    expect(toasts().map((t) => t.kind)).toEqual(["error"]);
    expect(m.canvas.useCanvas.getState().tiles.filter((t) => t.elementId !== STEAM.id)).toEqual([]);
  });

  it("folds in quietly more than a jar gives at a time: those were found in another tab or on another device", async () => {
    start(EMPTY);
    bench();
    const SMOKE = el("23", "Smoke");
    player = { status: 400, error: "bad_request" };
    boot = serverHas(GROWING, [GEYSER, CLOUD, RAIN, SMOKE]);
    await plantAndFail();
    await settle(3_000);
    expect(mine()).toBe(34);
    expect(m.game.useGame.getState().owned[SMOKE.id]).toBeDefined();
    expect(toasts().map((t) => t.kind)).toEqual(["error"]);
    expect(m.canvas.useCanvas.getState().tiles.filter((t) => t.elementId !== STEAM.id)).toEqual([]);
  });

  it("keeps the jar after a 400 when the re-sync fails too", async () => {
    start(READY);
    player = { status: 400, error: "bad_request" };
    m.actions.tapJar();
    await settle();
    expect(requests("/api/bootstrap")).toHaveLength(1);
    expect(jar()).toEqual(READY);
    expect(m.actions.useJarUi.getState().busy).toBe(false);
  });

  it("takes one request at a time", async () => {
    start(READY);
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    player = opened([GEYSER]);
    m.actions.tapJar();
    m.actions.tapJar();
    void m.actions.openJar();
    m.actions.dropOnJar(FIRE.id);
    await settle();
    expect(requests()).toHaveLength(1);
    release();
    await settle();
    expect(jar()).toEqual(EMPTY);
    expect(mine()).toBe(31);
  });
});

describe("a tile that would come to rest under the jar", () => {
  /** On the jar's box: where its caption is, a little left of its middle. */
  const ON_JAR = { x: JAR_BOX.x + 20, y: JAR_BOX.y + 30 };
  const FROM = { x: 300, y: 620 };
  const placed = (uid: string | null) => m.canvas.useCanvas.getState().tiles.find((t) => t.uid === uid)!;

  it("dropped out of the library, rests beside the jar instead", () => {
    start(EMPTY);
    benchWithJar();
    const uid = m.actions.dropNewTile(STEAM.id, ON_JAR, FROM);
    const tile = placed(uid);
    expect(tile).toMatchObject({ elementId: STEAM.id, enterFrom: FROM, fx: "drop" });
    expect(underJar(tile)).toBe(false);
    // The smallest step that clears the box: to the left, on the same line.
    expect({ x: tile.x, y: tile.y }).toEqual({ x: JAR_BOX.x - 38 - 2, y: ON_JAR.y });
    // An undo step, as before.
    expect(m.canvas.useCanvas.getState().undo).toHaveLength(1);
  });

  it("dropped clear of the jar, rests where it was let go", () => {
    start(EMPTY);
    benchWithJar();
    const tile = placed(m.actions.dropNewTile(STEAM.id, { x: 300, y: 300 }, FROM));
    expect({ x: tile.x, y: tile.y }).toEqual({ x: 300, y: 300 });
  });

  it("dropped onto a merge target beside the jar, has a clear spot to go back to if the merge fails", async () => {
    start(EMPTY);
    benchWithJar();
    const target = m.canvas.addTile({ elementId: FIRE.id, x: JAR_BOX.x - 40, y: ON_JAR.y });
    // drag.ts: the ghost is let go a little to the right of the target, under the jar's box.
    const uid = m.actions.dropNewTile(WATER.id, ON_JAR, FROM, false)!;
    player = { status: 400, error: "bad_request" }; // the combine is refused: the inputs spring back
    const merged = m.actions.mergeTiles([uid, target], { x: JAR_BOX.x - 40, y: ON_JAR.y }, { snapshot: false });
    await settle(1_000);
    await merged;
    expect(requests("/api/combine")).toHaveLength(1);
    expect(tilesOf(WATER)).toHaveLength(1);
    expect(underJar(tilesOf(WATER)[0]!)).toBe(false);
    expect(underJar(tilesOf(FIRE)[0]!)).toBe(false);
  });

  it("on a workbench without a jar, a dropped tile rests exactly where it was let go, as before", () => {
    for (const state of [null, EMPTY] as const) {
      start(state, state ? 24 : 300);
      bench();
      const tile = placed(m.actions.dropNewTile(STEAM.id, ON_JAR, FROM));
      expect({ x: tile.x, y: tile.y }).toEqual(ON_JAR);
    }
  });

  it("tapped in the library onto a workbench with no free cell, still keeps clear of the jar", () => {
    start(EMPTY);
    // A workbench so small that every cell touches the jar's box or the band along the bottom.
    const small = { w: 200, h: 300, left: 8, right: 8, top: 8, bottom: 8 };
    const box: Rect = { x: 200 - 12 - 56 - 6, y: 80 - 6, w: 56 + 12, h: 56 + 12 };
    m.canvas.setBounds(small, 76, [box], false, [box]);
    /** Nine tiles: one on each cell the search could still take, the rest in a heap. */
    const crowd = () => [{ x: 100, y: 62 }, { x: 100, y: 150 }, ...Array.from({ length: 7 }, () => ({ x: 60, y: 250 }))].forEach((p) => m.canvas.addTile({ elementId: FIRE.id, ...p }));
    crowd();
    const tile = placed(m.actions.spawnElement(STEAM.id));
    expect(tile.elementId).toBe(STEAM.id);
    expect(underJar(tile, box)).toBe(false);
    // Without a jar the same tap puts the tile where it always did: near the middle.
    m.canvas.useCanvas.setState({ tiles: [] });
    m.canvas.setBounds(small, 76, []);
    crowd();
    const before = placed(m.actions.spawnElement(STEAM.id));
    expect({ x: before.x, y: before.y }).toEqual({ x: 120, y: 140 });
    expect(underJar(before, box)).toBe(true); // the spot the jar's tile was moved from
  });
});
