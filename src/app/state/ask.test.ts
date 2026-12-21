// The Ask's moments (state/ask.ts): arming after discoveries, the calm spell, the row before the
// card, the card's own timeout, the sheet that never closes by itself, and what goes to GA.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import type { ElementDTO, PlayerAction } from "../../shared/api.ts";
import { addDays, localDay } from "../../shared/dates.ts";

const m = vi.hoisted(() => ({ playerAction: vi.fn() }));
vi.mock("../lib/api.ts", async (orig) => ({ ...(await orig<typeof import("../lib/api.ts")>()), playerAction: m.playerAction }));

const { ApiFailure } = await import("../lib/api.ts");
const { ASK_BREAK_MS, ASK_CARD_MS, ASK_IDLE_MS, ASK_SESSION_MIN_MS, ASK_THANKS, askShownHere, markAskShown } = await import("../lib/ask.ts");
const { useCanvas } = await import("./canvas.ts");
const { useGame } = await import("./game.ts");
const { useKeep } = await import("./keep.ts");
const { useUi } = await import("./ui.ts");
const { askAfterDiscovery, askCalm, askCardSeen, dismissAsk, openAskWrite, resetAskForTests, sendAsk, startAskWatch, touchAsk, useAsk } = await import("./ask.ts");

const PLAYER_ID = "0b3e5a1c-7d2f-4c8e-9a6b-1f2e3d4c5a01";
const TODAY = localDay();
/** Well past the session's minimum. */
const LATE = ASK_SESSION_MIN_MS + 1;

const el = (id: string, starter = false): ElementDTO => ({ id, name: `E${id}`, emoji: "✨", img: null, art: "missing", description: null, notable: false, depth: 1, rarity: "common", starter });

/** A ready game of a returning player with `found` discoveries, asked in arm `ask`. */
function game(over: { ask?: "a" | "b" | "c" | "d" | null; createdAt?: string; found?: number } = {}) {
  const list = [...Array.from({ length: 5 }, (_, i) => el(`s${i}`, true)), ...Array.from({ length: over.found ?? 60 }, (_, i) => el(`d${i}`))];
  useGame.setState({
    status: "ready",
    player: { id: PLAYER_ID, createdAt: over.createdAt ?? new Date(`${addDays(TODAY, -5)}T12:00:00`).toISOString(), legacy: false },
    day: TODAY,
    elements: Object.fromEntries(list.map((e) => [e.id, e])),
    owned: Object.fromEntries(list.map((e) => [e.id, { discoveredAt: "", first: false }])),
    stats: { known: 100, mine: list.length, firsts: 0, challengesCompleted: 0, streak: { current: 0, best: 0 } },
    ask: over.ask === undefined ? "b" : over.ask,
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

let events: [string, Record<string, unknown> | undefined][];
let docListeners: Map<string, Set<() => void>>;
const doc = {
  visibilityState: "visible",
  addEventListener: (t: string, l: () => void) => void (docListeners.get(t) ?? docListeners.set(t, new Set()).get(t)!).add(l),
  removeEventListener: (t: string, l: () => void) => void docListeners.get(t)?.delete(l),
};
const fire = (type: string) => docListeners.get(type)?.forEach((l) => l());
const useDragFake = create<{ source: "canvas" | "library" | null }>(() => ({ source: null }));
const actions = () => m.playerAction.mock.calls.map((c) => c[0] as PlayerAction);
const feedback = () => events.filter(([n]) => n === "feedback").map(([, p]) => p!);

/** `n` discoveries, `now` ms into the page. */
function discover(n = 2, now = LATE) {
  for (let i = 0; i < n; i++) askAfterDiscovery(now);
}

beforeEach(() => {
  vi.useFakeTimers();
  events = [];
  docListeners = new Map();
  doc.visibilityState = "visible";
  vi.stubGlobal("window", {
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    gtag: (_cmd: string, name: string, params: Record<string, unknown> | undefined) => events.push([name, params]),
  });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { userAgent: "", maxTouchPoints: 0 });
  m.playerAction.mockReset();
  m.playerAction.mockImplementation(async (a: PlayerAction) => (a.action === "ask-shown" ? { ok: true, action: "ask-shown", first: true } : { ok: true, action: a.action }));
  resetAskForTests();
  useUi.setState({ sheet: null, onboarding: false, toasts: [], celebrations: [], details: null, jarPop: false });
  useCanvas.setState({ tiles: [] });
  useDragFake.setState({ source: null });
  useKeep.setState({ open: null, pressed: false, shownThisLoad: false });
  game();
  startAskWatch(useDragFake);
});

afterEach(() => {
  resetAskForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("arming after discoveries", () => {
  it("is due after two new discoveries three minutes into a later day's load, and opens nothing by itself", () => {
    discover(1);
    expect(useAsk.getState().due).toBe(false);
    discover(1);
    expect(useAsk.getState()).toMatchObject({ due: true, open: null, arm: "b" });
    expect(m.playerAction).not.toHaveBeenCalled();
  });

  it("does nothing without ask, on the player's first local day, before three minutes, after one find, or once Keep opened this load", () => {
    game({ ask: null });
    discover(3);
    expect(useAsk.getState().due).toBe(false);

    resetAskForTests();
    game({ createdAt: new Date().toISOString() });
    discover(3);
    expect(useAsk.getState().due).toBe(false);

    resetAskForTests();
    game();
    discover(3, ASK_SESSION_MIN_MS - 1);
    expect(useAsk.getState().due).toBe(false);
    discover(1, ASK_SESSION_MIN_MS); // finds made earlier in the load count once the time is up
    expect(useAsk.getState().due).toBe(true);

    resetAskForTests();
    game();
    discover(1);
    expect(useAsk.getState().due).toBe(false);

    resetAskForTests();
    game();
    useKeep.setState({ shownThisLoad: true });
    discover(3);
    expect(useAsk.getState().due).toBe(false);
  });

  it("does nothing for a player this browser already showed it to", () => {
    markAskShown(PLAYER_ID);
    discover(3);
    expect(useAsk.getState().due).toBe(false);
  });
});

describe("the calm moment", () => {
  beforeEach(() => startAskWatch(useDragFake));

  it("asks the server only after the whole calm spell, then shows the card", async () => {
    discover();
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS - 1);
    expect(m.playerAction).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(actions()).toEqual([{ action: "ask-shown", clientDate: localDay() }]);
    expect(useAsk.getState()).toMatchObject({ due: false, open: "card", arm: "b", found: 60 });
    expect(askShownHere(PLAYER_ID)).toBe(true);
  });

  /** The last field: its end is a natural break, so the shorter spell follows. */
  const busy: [string, () => void, () => void, boolean?][] = [
    ["a combine on its way", () => useCanvas.setState({ tiles: [{ uid: "t1", pending: { inputs: [] } } as never] }), () => useCanvas.setState({ tiles: [{ uid: "t2" } as never] })],
    ["a drag", () => useDragFake.setState({ source: "library" }), () => useDragFake.setState({ source: null })],
    ["a celebration", () => useUi.setState({ celebrations: [{ kind: "challenge", tiers: ["easy"] }] }), () => useUi.setState({ celebrations: [] }), true],
    ["an open sheet", () => useUi.setState({ sheet: "stats" }), () => useUi.setState({ sheet: null }), true],
    ["a toast", () => useUi.setState({ toasts: [{ id: 1, kind: "new", text: "Mud", duration: 1 }] }), () => useUi.setState({ toasts: [] })],
    ["the jar's popover", () => useUi.setState({ jarPop: true }), () => useUi.setState({ jarPop: false })],
    ["the welcome sheet", () => useUi.setState({ onboarding: true }), () => useUi.setState({ onboarding: false })],
    ["Keep's dock", () => useKeep.setState({ open: "offer" }), () => useKeep.setState({ open: null })],
    ["a hidden page", () => void (doc.visibilityState = "hidden"), () => ((doc.visibilityState = "visible"), fire("visibilitychange"))],
  ];
  for (const [what, start, stop, isBreak] of busy) {
    it(`waits while ${what} is going on, then for the ${isBreak ? "short" : "whole"} spell more`, async () => {
      discover();
      await vi.advanceTimersByTimeAsync(ASK_IDLE_MS - 1_000);
      start();
      await vi.advanceTimersByTimeAsync(ASK_IDLE_MS * 5);
      expect(m.playerAction, what).not.toHaveBeenCalled();
      expect(askCalm()).toBe(false);
      stop();
      await vi.advanceTimersByTimeAsync((isBreak ? ASK_BREAK_MS : ASK_IDLE_MS) - 1);
      expect(m.playerAction, what).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(useAsk.getState().open, what).toBe("card");
    });
  }

  it("clearing the board is a natural break, until the next press", async () => {
    useCanvas.setState({ tiles: [{ uid: "t1" } as never] });
    discover();
    useCanvas.setState({ tiles: [] });
    await vi.advanceTimersByTimeAsync(ASK_BREAK_MS - 1);
    fire("pointerdown"); // on to the next thing: the whole spell again
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS - 1);
    expect(m.playerAction).not.toHaveBeenCalled();
    useCanvas.setState({ tiles: [{ uid: "t2" } as never] });
    useCanvas.setState({ tiles: [] });
    await vi.advanceTimersByTimeAsync(ASK_BREAK_MS);
    expect(useAsk.getState().open).toBe("card");
  });

  it("a press or a key starts the calm spell again", async () => {
    discover();
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS - 1);
    fire("pointerdown");
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS - 1);
    fire("keydown");
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS - 1);
    expect(m.playerAction).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(useAsk.getState().open).toBe("card");
  });

  it("a failed ask-shown (offline, 429, 5xx) shows nothing and arms no more on this load, but marks nothing: a later load tries again", async () => {
    for (const err of [new ApiFailure("network", "offline"), new ApiFailure("rate_limited", "slow down", 429), new ApiFailure("server_error", "oops", 503)]) {
      resetAskForTests();
      window.localStorage.clear();
      startAskWatch(useDragFake);
      m.playerAction.mockReset();
      m.playerAction.mockRejectedValue(err);
      discover();
      await vi.advanceTimersByTimeAsync(ASK_IDLE_MS);
      expect(useAsk.getState().open).toBeNull();
      expect(askShownHere(PLAYER_ID), err.message).toBe(false);
      discover(3);
      await vi.advanceTimersByTimeAsync(ASK_IDLE_MS * 3);
      expect(actions()).toHaveLength(1);
    }
    // The next load, with the server back: asked.
    resetAskForTests();
    startAskWatch(useDragFake);
    m.playerAction.mockReset();
    m.playerAction.mockResolvedValue({ ok: true, action: "ask-shown", first: true });
    discover();
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS);
    expect(useAsk.getState().open).toBe("card");
  });

  it("a 404 (switched off, or no longer asked), or first: false, shows nothing and marks this browser", async () => {
    m.playerAction.mockRejectedValue(new ApiFailure("not_found", "Nothing to ask here.", 404));
    discover();
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS);
    expect(useAsk.getState().open).toBeNull();
    expect(askShownHere(PLAYER_ID)).toBe(true);
    discover(3);
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS * 3);
    expect(actions()).toHaveLength(1);

    resetAskForTests();
    window.localStorage.clear();
    startAskWatch(useDragFake);
    m.playerAction.mockResolvedValue({ ok: true, action: "ask-shown", first: false });
    discover();
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS);
    expect(useAsk.getState().open).toBeNull();
    expect(askShownHere(PLAYER_ID)).toBe(true);
    expect(feedback()).toEqual([]);
  });

  it("waits for the next calm moment when the player got busy while the server answered", async () => {
    let answer: (v: unknown) => void = () => {};
    m.playerAction.mockImplementation(() => new Promise((r) => (answer = r)));
    discover();
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS);
    useUi.setState({ celebrations: [{ kind: "challenge", tiers: ["easy"] }] });
    answer({ ok: true, action: "ask-shown", first: true });
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS * 2);
    expect(useAsk.getState().open).toBeNull();
    useUi.setState({ celebrations: [] });
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS);
    expect(useAsk.getState().open).toBe("card");
    expect(actions()).toHaveLength(1);
  });
});

/** The card open, as after a calm moment. */
async function openCard() {
  discover();
  await vi.advanceTimersByTimeAsync(ASK_IDLE_MS);
  expect(useAsk.getState().open).toBe("card");
  m.playerAction.mockClear();
}

describe("the card", () => {
  it("closes itself after 45 s untouched: ask-dismiss timeout, GA timeout", async () => {
    await openCard();
    askCardSeen();
    await vi.advanceTimersByTimeAsync(ASK_CARD_MS - 1);
    expect(useAsk.getState().open).toBe("card");
    await vi.advanceTimersByTimeAsync(1);
    expect(useAsk.getState().open).toBeNull();
    expect(actions()).toEqual([{ action: "ask-dismiss", how: "timeout" }]);
    expect(feedback().map((p) => p.action)).toEqual(["shown", "timeout"]);
  });

  it("its 45 s start only once it is seen, stop while the page is hidden, and start over when it comes back", async () => {
    await openCard();
    await vi.advanceTimersByTimeAsync(ASK_CARD_MS * 2); // drawn but never seen: no time runs
    expect(useAsk.getState().open).toBe("card");
    askCardSeen();
    await vi.advanceTimersByTimeAsync(ASK_CARD_MS - 1_000);
    doc.visibilityState = "hidden"; // a tab switch, or the lid closed
    fire("visibilitychange");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(useAsk.getState().open).toBe("card");
    expect(actions()).toEqual([]);
    doc.visibilityState = "visible";
    fire("visibilitychange");
    await vi.advanceTimersByTimeAsync(ASK_CARD_MS - 1);
    expect(useAsk.getState().open).toBe("card");
    await vi.advanceTimersByTimeAsync(1);
    expect(useAsk.getState().open).toBeNull();
    expect(actions()).toEqual([{ action: "ask-dismiss", how: "timeout" }]);
  });

  it("a card first drawn while the page is hidden is not seen until the page is visible", async () => {
    await openCard();
    doc.visibilityState = "hidden";
    askCardSeen();
    expect(feedback()).toEqual([]);
    await vi.advanceTimersByTimeAsync(ASK_CARD_MS * 2);
    expect(useAsk.getState().open).toBe("card");
  });

  it("a touched card stays when a hidden page comes back", async () => {
    await openCard();
    askCardSeen();
    touchAsk();
    doc.visibilityState = "hidden";
    fire("visibilitychange");
    doc.visibilityState = "visible";
    fire("visibilitychange");
    await vi.advanceTimersByTimeAsync(ASK_CARD_MS * 4);
    expect(useAsk.getState().open).toBe("card");
  });

  it("stays once touched, until Close: ask-dismiss close", async () => {
    await openCard();
    touchAsk();
    await vi.advanceTimersByTimeAsync(ASK_CARD_MS * 4);
    expect(useAsk.getState().open).toBe("card");
    dismissAsk("close");
    expect(useAsk.getState().open).toBeNull();
    expect(actions()).toEqual([{ action: "ask-dismiss", how: "close" }]);
    // Final: more discoveries on this load arm nothing.
    discover(4);
    await vi.advanceTimersByTimeAsync(ASK_IDLE_MS * 3);
    expect(useAsk.getState()).toMatchObject({ open: null, due: false });
  });

  it("counts GA's shown once per card", async () => {
    await openCard();
    askCardSeen();
    askCardSeen();
    expect(feedback()).toEqual([{ action: "shown", arm: "b", device: "unknown" }]);
  });
});

describe("the writing sheet", () => {
  it("a chip opens the sheet and is stored at the tap; the sheet never closes by itself", async () => {
    await openCard();
    openAskWrite("friends");
    expect(useAsk.getState()).toMatchObject({ open: "write", chip: "friends" });
    expect(useUi.getState().sheet).toBe("ask");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(useAsk.getState().open).toBe("write");
    expect(useUi.getState().sheet).toBe("ask");
    expect(actions()).toEqual([{ action: "ask-sent", clientDate: localDay(), chip: "friends" }]);
    expect(useAsk.getState().vote).toBe("stored");
    // Closed without a word: the tap was the answer, so no dismiss anywhere.
    useUi.setState({ sheet: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(actions()).toHaveLength(1);
    expect(feedback().map((p) => p.action)).toEqual(["chip"]);
  });

  it("a tap that could not be stored: Send sends the chip again, and a sheet closed on it is a dismiss", async () => {
    await openCard();
    m.playerAction.mockRejectedValueOnce(new ApiFailure("network", "offline"));
    openAskWrite("make");
    await vi.advanceTimersByTimeAsync(0);
    expect(useAsk.getState().vote).toBeNull();
    expect(await sendAsk("")).toBe(true);
    expect(actions().map((a) => a.action)).toEqual(["ask-sent", "ask-sent"]);

    await vi.advanceTimersByTimeAsync(10_000); // the thanks goes (its end would restart the calm)
    resetAskForTests();
    useUi.setState({ sheet: null });
    window.localStorage.clear();
    startAskWatch(useDragFake);
    await openCard();
    let fail: (e: unknown) => void = () => {};
    m.playerAction.mockImplementationOnce(() => new Promise((_r, rej) => (fail = rej)));
    openAskWrite("make");
    dismissAsk("write"); // before the tap was answered
    expect(actions().map((a) => a.action)).toEqual(["ask-sent"]);
    fail(new ApiFailure("network", "offline"));
    await vi.advanceTimersByTimeAsync(0);
    expect(actions().map((a) => a.action)).toEqual(["ask-sent", "ask-dismiss"]);
  });

  it("the chip and the words both on their way: one stored is an answer, both failed is one dismiss", async () => {
    for (const wordsStored of [true, false]) {
      resetAskForTests();
      useUi.setState({ sheet: null, toasts: [] });
      window.localStorage.clear();
      startAskWatch(useDragFake);
      await vi.advanceTimersByTimeAsync(10_000);
      await openCard();
      const settle: { ok: (v: unknown) => void; fail: (e: unknown) => void }[] = [];
      const later = () => new Promise((ok, fail) => settle.push({ ok, fail }));
      m.playerAction.mockImplementationOnce(later).mockImplementationOnce(later);
      openAskWrite("make");
      const sending = sendAsk("a dragon");
      if (!wordsStored) dismissAsk("write");
      if (wordsStored) settle[1]!.ok({ ok: true, action: "ask-sent" });
      else settle[1]!.fail(new ApiFailure("network", "offline"));
      expect(await sending).toBe(wordsStored);
      settle[0]!.fail(new ApiFailure("network", "offline"));
      await vi.advanceTimersByTimeAsync(0);
      expect(actions().map((a) => a.action)).toEqual(wordsStored ? ["ask-sent", "ask-sent"] : ["ask-sent", "ask-sent", "ask-dismiss"]);
      await vi.advanceTimersByTimeAsync(10_000);
    }
  });

  it("words that fail after the chip is stored, with the sheet closed, are not a dismiss", async () => {
    await openCard();
    openAskWrite("make");
    await vi.advanceTimersByTimeAsync(0);
    let fail: (e: unknown) => void = () => {};
    m.playerAction.mockImplementationOnce(() => new Promise((_r, rej) => (fail = rej)));
    const sending = sendAsk("a dragon");
    dismissAsk("write");
    fail(new ApiFailure("network", "offline"));
    expect(await sending).toBe(false);
    expect(actions().map((a) => a.action)).toEqual(["ask-sent", "ask-sent"]);
  });

  it("Send stores the answer, closes with the thanks, and GA gets its length band, never the text", async () => {
    await openCard();
    askCardSeen();
    openAskWrite("friends");
    const text = "Play with friends: a race mode where we both get the same elements";
    expect(await sendAsk(text)).toBe(true);
    expect(actions()).toEqual([
      { action: "ask-sent", clientDate: localDay(), chip: "friends" }, // the tap
      { action: "ask-sent", clientDate: localDay(), chip: "friends", text },
    ]);
    expect(useAsk.getState().open).toBeNull();
    expect(useUi.getState().sheet).toBeNull();
    expect(useUi.getState().toasts.map((t) => t.text)).toEqual([ASK_THANKS]);
    expect(feedback()).toEqual([
      { action: "shown", arm: "b", device: "unknown" },
      { action: "chip", arm: "b", device: "unknown", chip: 2 },
      { action: "sent", arm: "b", device: "unknown", len_band: "21-100", chip: 2 },
    ]);
    const all = JSON.stringify(events);
    expect(all).not.toContain("race mode");
    for (const [, p] of events) expect(Object.keys(p ?? {})).not.toContain("text");
  });

  it("a failed Send keeps the sheet and says so; a 404 closes it quietly", async () => {
    await openCard();
    openAskWrite();
    m.playerAction.mockRejectedValueOnce(new ApiFailure("network", "offline"));
    expect(await sendAsk("more pets")).toBe(false);
    expect(useAsk.getState()).toMatchObject({ open: "write", sending: false, failed: "Couldn't send. Try again?" });
    m.playerAction.mockRejectedValueOnce(new ApiFailure("not_found", "gone", 404));
    expect(await sendAsk("more pets")).toBe(false);
    expect(useAsk.getState().open).toBeNull();
    expect(useUi.getState().toasts).toEqual([]);
  });

  it("a sheet closed while the answer was on its way, then a failed Send: the close is recorded", async () => {
    await openCard();
    openAskWrite();
    let fail: (e: unknown) => void = () => {};
    m.playerAction.mockImplementationOnce(() => new Promise((_r, rej) => (fail = rej)));
    const sending = sendAsk("more pets");
    dismissAsk("write"); // Escape while it is on its way: closes, and leaves the outcome to the answer
    expect(useAsk.getState().open).toBeNull();
    expect(actions()).toEqual([{ action: "ask-sent", clientDate: localDay(), text: "more pets" }]);
    fail(new ApiFailure("network", "offline"));
    expect(await sending).toBe(false);
    expect(actions().at(-1)).toEqual({ action: "ask-dismiss", how: "write" });
    expect(feedback().at(-1)).toMatchObject({ action: "dismiss", how: "write" });
    expect(useAsk.getState()).toMatchObject({ open: null, sending: false, failed: null });
  });

  it("a sheet closed while the answer was on its way, then stored: no dismiss", async () => {
    await openCard();
    openAskWrite();
    let ok: (v: unknown) => void = () => {};
    m.playerAction.mockImplementationOnce(() => new Promise((r) => (ok = r)));
    const sending = sendAsk("more pets");
    dismissAsk("write");
    ok({ ok: true, action: "ask-sent" });
    expect(await sending).toBe(true);
    expect(actions().map((a) => a.action)).toEqual(["ask-sent"]);
  });

  it("refuses an empty Send, with no chip or with one already stored", async () => {
    await openCard();
    openAskWrite();
    expect(await sendAsk("   ")).toBe(false);
    expect(actions()).toEqual([]);
    resetAskForTests();
    useUi.setState({ sheet: null });
    startAskWatch(useDragFake);
    window.localStorage.clear();
    await openCard();
    openAskWrite("make");
    expect(await sendAsk("  ")).toBe(false);
    expect(actions()).toEqual([{ action: "ask-sent", clientDate: localDay(), chip: "make" }]);
  });

  it("closing it unsent (No thanks, Escape, a swipe, the overlay, another sheet) is a dismiss: write", async () => {
    await openCard();
    openAskWrite();
    useUi.setState({ sheet: null }); // as onOpenChange(false) would
    expect(useAsk.getState().open).toBeNull();
    expect(actions()).toEqual([{ action: "ask-dismiss", how: "write" }]);
    expect(feedback().at(-1)).toMatchObject({ action: "dismiss", how: "write" });
  });
});
