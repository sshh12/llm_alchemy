// "Keep": the moments after a discovery. The card at the 15th discovery of a Chromebook's first
// day (once, with ?b=1 and a short title while it is open, Ctrl + D counted once), the install
// toast at 30 elements on a home device, nothing for the control arm or a computer that forgets,
// and what goes to GA and to the server's daily totals.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ElementDTO, PlayerAction } from "../../shared/api.ts";
import { localDay } from "../../shared/dates.ts";

const m = vi.hoisted(() => ({ playerAction: vi.fn() }));
vi.mock("../lib/api.ts", async (orig) => ({ ...(await orig<typeof import("../lib/api.ts")>()), playerAction: m.playerAction }));

const { KEEP_CARD_MS, KEEP_OFFER_MS, resetKeepForTests, watchInstall } = await import("../lib/keep.ts");
const { NO_SAVE_LAB } = await import("../lib/saveLab.ts");
const { useGame } = await import("./game.ts");
const { acceptOffer, closeKeep, keepAfterDiscovery, onKeepKey, useKeep } = await import("./keep.ts");

const PLAYER_ID = "0b3e5a1c-7d2f-4c8e-9a6b-1f2e3d4c5a01";
const TODAY = localDay();

const el = (id: string, starter = false): ElementDTO => ({
  id,
  name: `E${id}`,
  emoji: "✨",
  img: null,
  art: "missing",
  description: null,
  notable: false,
  depth: 1,
  rarity: "common",
  starter,
});

/** A ready game whose library holds the five starters and `found` discoveries, the player created `createdAt`. */
function game(found: number, over: { keep?: boolean; forgets?: boolean; createdAt?: string } = {}) {
  const list = [...Array.from({ length: 5 }, (_, i) => el(`s${i}`, true)), ...Array.from({ length: found }, (_, i) => el(`d${i}`))];
  useGame.setState({
    status: "ready",
    player: { id: PLAYER_ID, createdAt: over.createdAt ?? new Date().toISOString(), legacy: false },
    day: TODAY,
    elements: Object.fromEntries(list.map((e) => [e.id, e])),
    owned: Object.fromEntries(list.map((e) => [e.id, { discoveredAt: "", first: false }])),
    stats: { known: 100, mine: list.length, firsts: 0, challengesCompleted: 0, streak: { current: 0, best: 0 } },
    saveLab: { ...NO_SAVE_LAB, forgets: over.forgets ?? false },
    keep: over.keep ?? true,
  });
}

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

let events: [string, unknown][];
let address: string;
let listeners: Set<unknown>;
const doc = { title: "Infinite Alchemy: the original AI element-combining game" };
const sent = () => m.playerAction.mock.calls.map((c) => (c[0] as Extract<PlayerAction, { action: "keep" }>).event);

beforeEach(() => {
  vi.useFakeTimers();
  events = [];
  listeners = new Set();
  address = "/?utm_source=x";
  doc.title = "Infinite Alchemy: the original AI element-combining game";
  vi.stubGlobal("window", {
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    gtag: (_cmd: string, name: string, params: unknown) => events.push([name, params]),
    addEventListener: (_t: string, l: unknown) => void listeners.add(l),
    removeEventListener: (_t: string, l: unknown) => void listeners.delete(l),
    matchMedia: () => ({ matches: false }),
  });
  vi.stubGlobal("location", {
    get href() {
      return `https://alchemy.test${address}`;
    },
  });
  vi.stubGlobal("history", { state: null, replaceState: (_s: unknown, _t: string, url: string) => (address = url) });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { userAgent: "", maxTouchPoints: 0 });
  m.playerAction.mockReset();
  m.playerAction.mockResolvedValue({ ok: true, action: "keep" });
  resetKeepForTests();
  closeKeep();
});

afterEach(() => {
  closeKeep();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** One discovery: the library grows by one, then the game asks. */
function discover(device: "school" | "home" | "none") {
  const s = useGame.getState();
  const n = Object.keys(s.owned).length;
  const e = el(`n${n}`);
  useGame.setState({
    elements: { ...s.elements, [e.id]: e },
    owned: { ...s.owned, [e.id]: { discoveredAt: "", first: false } },
    stats: { ...s.stats, mine: s.stats.mine + 1 },
  });
  keepAfterDiscovery(s.stats.mine, device);
}

describe("the Chromebook card", () => {
  it("opens at the 15th discovery of the first day, with ?b=1 and a short title, and counts it", () => {
    game(13);
    discover("school"); // the 14th
    expect(useKeep.getState().open).toBeNull();
    discover("school"); // the 15th
    expect(useKeep.getState().open).toBe("card");
    expect(address).toBe("/?utm_source=x&b=1");
    expect(doc.title).toBe("Infinite Alchemy");
    expect(listeners.size).toBe(1);
    expect(events).toEqual([["keep_card_shown", undefined]]);
    expect(sent()).toEqual(["card"]);
  });

  it("stays 20 seconds, then takes ?b=1, the title and the key listener with it", () => {
    game(14);
    discover("school");
    vi.advanceTimersByTime(KEEP_CARD_MS - 1);
    expect(useKeep.getState().open).toBe("card");
    vi.advanceTimersByTime(1);
    expect(useKeep.getState().open).toBeNull();
    expect(address).toBe("/?utm_source=x");
    expect(doc.title).toBe("Infinite Alchemy: the original AI element-combining game");
    expect(listeners.size).toBe(0);
  });

  it("counts Ctrl + D (or Cmd + D) once per card, and nothing else, and never after it closed", () => {
    game(14);
    discover("school");
    onKeepKey({ key: "d", ctrlKey: false, metaKey: false });
    onKeepKey({ key: "z", ctrlKey: true, metaKey: false });
    expect(useKeep.getState().pressed).toBe(false);
    onKeepKey({ key: "D", ctrlKey: false, metaKey: true });
    onKeepKey({ key: "d", ctrlKey: true, metaKey: false });
    expect(events.filter(([n]) => n === "keep_card_ctrl_d")).toHaveLength(1);
    expect(sent()).toEqual(["card", "ctrl_d"]);
    closeKeep();
    onKeepKey({ key: "d", ctrlKey: true, metaKey: false });
    expect(sent()).toEqual(["card", "ctrl_d"]);
  });

  it("comes once per player: a later page load that crosses the 15th again gets nothing", () => {
    game(14);
    discover("school");
    closeKeep();
    game(14);
    discover("school");
    expect(useKeep.getState().open).toBeNull();
    expect(sent()).toEqual(["card"]);
  });

  it("never on a later day, or on another device", () => {
    game(14, { createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString() });
    discover("school");
    expect(useKeep.getState().open).toBeNull();
    game(14);
    discover("home");
    discover("none");
    expect(useKeep.getState().open).toBeNull();
    expect(sent()).toEqual([]);
  });

  it("never for the control arm, or on a computer that was told it forgets the player", () => {
    game(14, { keep: false });
    discover("school");
    game(14, { forgets: true });
    discover("school");
    expect(useKeep.getState().open).toBeNull();
    expect(events).toEqual([]);
    expect(sent()).toEqual([]);
    expect(address).toBe("/?utm_source=x");
  });
});

describe("the install toast", () => {
  function offerInstall(answer: "accepted" | "dismissed") {
    const target = new EventTarget();
    watchInstall(target as unknown as Window);
    const e = new Event("beforeinstallprompt");
    const prompt = vi.fn(async () => {});
    Object.assign(e, { prompt, userChoice: Promise.resolve({ outcome: answer }) });
    target.dispatchEvent(e);
    return prompt;
  }

  it("opens at 30 elements when the browser offers to install, for 15 seconds, and counts it", () => {
    offerInstall("dismissed");
    game(23); // 28 elements
    discover("home");
    expect(useKeep.getState().open).toBeNull();
    discover("home"); // 30
    expect(useKeep.getState().open).toBe("offer");
    expect(address).toBe("/?utm_source=x"); // the address is the card's business only
    expect(events).toEqual([["install_offer_shown", undefined]]);
    expect(sent()).toEqual(["offer"]);
    vi.advanceTimersByTime(KEEP_OFFER_MS);
    expect(useKeep.getState().open).toBeNull();
  });

  it("waits for the browser's offer, and comes once per player", () => {
    game(30);
    discover("home");
    expect(useKeep.getState().open).toBeNull();
    offerInstall("dismissed");
    discover("home");
    expect(useKeep.getState().open).toBe("offer");
    closeKeep();
    offerInstall("dismissed");
    discover("home");
    expect(useKeep.getState().open).toBeNull();
  });

  it("Add opens the browser's dialog and counts what it came to", async () => {
    const prompt = offerInstall("accepted");
    game(30);
    discover("home");
    await acceptOffer();
    expect(prompt).toHaveBeenCalledOnce();
    expect(useKeep.getState().open).toBeNull();
    expect(events).toContainEqual(["install_offer_accepted", { outcome: "accepted" }]);
    expect(sent()).toEqual(["offer", "installed"]);
  });

  it("a dismissed dialog is counted in GA only", async () => {
    offerInstall("dismissed");
    game(30);
    discover("home");
    await acceptOffer();
    expect(events).toContainEqual(["install_offer_accepted", { outcome: "dismissed" }]);
    expect(sent()).toEqual(["offer"]);
  });

  it("never for the control arm, a computer that forgets, a Chromebook or an iPad", () => {
    offerInstall("dismissed");
    game(30, { keep: false });
    discover("home");
    game(30, { forgets: true });
    discover("home");
    game(30);
    discover("school");
    discover("none");
    expect(useKeep.getState().open).toBeNull();
    expect(sent()).toEqual([]);
  });

  it("a lost count never shows", async () => {
    m.playerAction.mockRejectedValue(new Error("offline"));
    offerInstall("dismissed");
    game(30);
    discover("home");
    await vi.advanceTimersByTimeAsync(0);
    expect(useKeep.getState().open).toBe("offer");
  });
});
