import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ElementDTO, ImageResponse } from "../../shared/api.ts";

// The art queue keeps module state, so every test imports a fresh copy (and a fresh mock store).
const m = vi.hoisted(() => ({ requestImage: vi.fn() }));
vi.mock("./api.ts", async (orig) => ({ ...(await orig<typeof import("./api.ts")>()), requestImage: m.requestImage }));
vi.mock("../state/game.ts", async () => {
  const { create } = await import("zustand");
  const useGame = create<{ elements: Record<string, ElementDTO>; owned: Record<string, unknown>; challenge: unknown }>(() => ({
    elements: {},
    owned: {},
    challenge: null,
  }));
  const setElementArt = (id: string, art: ElementDTO["art"], img: string | null) =>
    useGame.setState((s) => ({ elements: { ...s.elements, [id]: { ...s.elements[id]!, art, img } } }));
  return { useGame, setElementArt };
});

type Queue = typeof import("./images.ts");
type Game = typeof import("../state/game.ts");
let q: Queue;
let game: Game;

const MIN = 60_000;
const el = (id: string): ElementDTO => ({
  id,
  name: `E${id}`,
  emoji: "✨",
  img: null,
  art: "missing",
  description: null,
  notable: false,
  depth: 1,
  rarity: "common",
  starter: false,
});

/** Owned elements without art. */
function own(...ids: string[]): void {
  game.useGame.setState((s) => ({
    elements: { ...s.elements, ...Object.fromEntries(ids.map((id) => [id, el(id)])) },
    owned: { ...s.owned, ...Object.fromEntries(ids.map((id) => [id, { discoveredAt: "", first: false }])) },
  }));
}

const asked = () => m.requestImage.mock.calls.map(([req]) => (req as { id: string }).id);
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
/** Show a tile, then (optionally) hide it again. */
const view = (id: string) => q.setArtVisible(id, true);
const hide = (id: string) => q.setArtVisible(id, false);
const deferred = (over: Partial<Extract<ImageResponse, { state: "deferred" }>> = {}): ImageResponse => ({
  state: "deferred",
  retryAfterMs: MIN,
  limited: true,
  lane: "backlog",
  reason: "pace",
  ...over,
});

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  m.requestImage.mockReset();
  game = await import("../state/game.ts");
  q = await import("./images.ts");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("art queue", () => {
  it("leaves a deferred backlog element resting, with no timer re-request", async () => {
    own("1");
    m.requestImage.mockResolvedValue(deferred());
    view("1");
    await tick();
    expect(asked()).toEqual(["1"]);
    await tick(6 * 60 * MIN); // hours on screen: no polling
    expect(asked()).toEqual(["1"]);
    expect(game.useGame.getState().elements["1"]!.art).toBe("missing"); // the emoji stays
  });

  it("asks again the next time a tile shows it after the rest", async () => {
    own("1");
    m.requestImage.mockResolvedValue(deferred({ retryAfterMs: MIN }));
    view("1");
    await tick();
    hide("1");
    await tick(5 * MIN);
    view("1"); // too soon: rests at least 10 minutes
    await tick();
    expect(asked()).toEqual(["1"]);
    hide("1");
    await tick(6 * MIN);
    m.requestImage.mockResolvedValue({ state: "ready", img: "/img/1/a.webp" });
    view("1");
    await tick();
    expect(asked()).toEqual(["1", "1"]);
    expect(game.useGame.getState().elements["1"]).toMatchObject({ art: "ready", img: "/img/1/a.webp" });
  });

  it("puts fresh discoveries at the front of the queue", async () => {
    own("1", "2", "3", "9");
    const pending: ((r: ImageResponse) => void)[] = [];
    m.requestImage.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    view("1");
    view("2"); // two in flight
    view("3"); // waits
    q.noteFresh("9");
    view("9"); // waits, but ahead of 3
    await tick();
    expect(asked()).toEqual(["1", "2"]);
    pending[0]!({ state: "ready", img: "/img/1/a.webp" });
    await tick();
    expect(asked()).toEqual(["1", "2", "9"]);
  });

  it("holds the backlog after a limited deferral while fresh art keeps going", async () => {
    own("1", "2", "9");
    m.requestImage.mockResolvedValueOnce(deferred({ retryAfterMs: 5 * MIN })).mockResolvedValue({ state: "ready", img: "/img/x.webp" });
    view("1");
    await tick();
    view("2"); // a library scroll during the hold: not sent yet
    q.noteFresh("9");
    view("9");
    await tick(MIN);
    expect(asked()).toEqual(["1", "9"]);
    await tick(4 * MIN);
    expect(asked()).toEqual(["1", "9", "2"]);
  });

  it("holds other fresh art until a fresh deferral's hint passes", async () => {
    own("1", "2");
    q.noteFresh("1");
    q.noteFresh("2");
    m.requestImage.mockResolvedValueOnce(deferred({ lane: "fresh", retryAfterMs: MIN })).mockResolvedValue({ state: "ready", img: "/img/x.webp" });
    view("1");
    await tick();
    view("2"); // the next discovery: the server would refuse it too before the hint
    await tick(30_000);
    expect(asked()).toEqual(["1"]);
    await tick(30_000);
    expect(asked()).toEqual(["1", "2"]);
  });

  it("holds every lane for at most 30 minutes after a budget deferral of fresh art", async () => {
    own("1", "2", "3");
    q.noteFresh("1");
    q.noteFresh("2");
    m.requestImage
      .mockResolvedValueOnce(deferred({ lane: "fresh", reason: "budget", retryAfterMs: 12 * 60 * MIN }))
      .mockResolvedValue({ state: "ready", img: "/img/x.webp" });
    view("1");
    await tick();
    view("2"); // fresh
    view("3"); // backlog
    await tick(29 * MIN);
    expect(asked()).toEqual(["1"]);
    await tick(MIN);
    expect(asked()).toEqual(["1", "2", "3"]);
  });

  it("retries deferred fresh art on a timer while it is on screen, at most three deferrals", async () => {
    own("9");
    q.noteFresh("9");
    m.requestImage.mockResolvedValue(deferred({ lane: "fresh", retryAfterMs: 30_000 }));
    view("9");
    await tick();
    await tick(2 * MIN); // retried after max(30 s, 2 min)
    expect(asked()).toEqual(["9", "9"]);
    await tick(2 * MIN);
    expect(asked()).toEqual(["9", "9", "9"]);
    await tick(60 * MIN); // the third deferral put it to rest
    expect(asked()).toHaveLength(3);
  });

  it("pauses the whole queue briefly on an HTTP 429", async () => {
    const { ApiFailure } = await import("./api.ts");
    own("1", "2");
    m.requestImage.mockRejectedValueOnce(new ApiFailure("rate_limited", "slow down", 429, undefined, undefined, "platform"));
    m.requestImage.mockResolvedValue({ state: "ready", img: "/img/x.webp" });
    view("1");
    await tick();
    view("2");
    await tick(9_000);
    expect(asked()).toEqual(["1"]);
    await tick(1_000);
    expect(asked()).toEqual(["1", "1", "2"]); // the limited element is retried too
  });

  it("stops asking for backlog art after 150 failed replies, while fresh art keeps going", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => String(i + 1));
    own(...ids, "50", "99");
    m.requestImage.mockRejectedValue(new Error("Failed to fetch"));
    for (const id of ids) view(id);
    await tick(10 * MIN); // 8 attempts each would be 160 requests
    const sent = asked().length;
    expect(sent).toBeGreaterThanOrEqual(150);
    expect(sent).toBeLessThanOrEqual(151); // one more was already in flight at the 150th failure
    view("50"); // a library scroll after the limit
    await tick(10 * MIN);
    expect(asked()).toHaveLength(sent);
    m.requestImage.mockResolvedValue({ state: "ready", img: "/img/99/a.webp" });
    q.noteFresh("99");
    view("99");
    await tick();
    expect(asked().slice(sent)).toEqual(["99"]);
    expect(game.useGame.getState().elements["99"]!.art).toBe("ready");
  });

  it("waits for a share card's art even with no tile on screen", async () => {
    own("5");
    m.requestImage.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 2_000));
      return { state: "ready", img: "/img/5/a.webp" };
    });
    const art = q.waitForArt("5", 3_000);
    await tick(2_000);
    await expect(art).resolves.toBe("/img/5/a.webp");
    m.requestImage.mockImplementation(() => new Promise(() => {}));
    own("6");
    const late = q.waitForArt("6", 3_000);
    await tick(3_000);
    await expect(late).resolves.toBeNull();
  });

  it("stops a share card's wait as soon as the art can't arrive in time", async () => {
    const { ApiFailure } = await import("./api.ts");
    /** The promise's value once it settles (undefined while it waits). */
    const watch = (p: Promise<string | null>) => {
      const out: { v?: string | null } = {};
      void p.then((v) => (out.v = v));
      return out;
    };
    own("1", "2", "3", "4");
    m.requestImage.mockResolvedValueOnce(deferred({ lane: "backlog", reason: "pace" })); // an old library element
    const deferredWait = watch(q.waitForArt("1", 10_000));
    m.requestImage.mockRejectedValueOnce(new ApiFailure("not_found", "gone", 404));
    const goneWait = watch(q.waitForArt("2", 10_000));
    await tick(); // the replies, not the 10 s timeout
    expect(deferredWait.v).toBeNull();
    expect(goneWait.v).toBeNull();
    // A 429 pauses the queue for at least 10 s: every waiter stops, including one still queued.
    let fail: (e: unknown) => void = () => {};
    m.requestImage.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    const limitedWait = watch(q.waitForArt("3", 10_000));
    const queuedWait = watch(q.waitForArt("4", 10_000));
    await tick();
    expect(limitedWait.v).toBeUndefined(); // still waiting while the request is in flight
    fail(new ApiFailure("rate_limited", "slow down", 429, 1_000, undefined, "platform"));
    await tick();
    expect(limitedWait.v).toBeNull();
    expect(queuedWait.v).toBeNull();
  });

  it("keeps waiting while art is being generated", async () => {
    own("1");
    m.requestImage.mockResolvedValueOnce({ state: "pending", retryAfterMs: 1_500 }).mockResolvedValue({ state: "ready", img: "/img/1/a.webp" });
    const art = q.waitForArt("1", 3_000);
    await tick(1_500);
    await expect(art).resolves.toBe("/img/1/a.webp");
  });

  it("does not re-ask for a share card after a firm refusal, until its hint passes", async () => {
    own("1");
    m.requestImage.mockResolvedValue(deferred({ reason: "player", retryAfterMs: 15 * MIN }));
    view("1");
    await tick();
    expect(asked()).toEqual(["1"]);
    await expect(q.waitForArt("1", 3_000)).resolves.toBeNull();
    expect(asked()).toEqual(["1"]); // the server would only say no again
    await tick(15 * MIN);
    void q.waitForArt("1", 3_000);
    await tick();
    expect(asked()).toEqual(["1", "1"]);
  });

  it("does not ask for a share card's art during a fresh hold", async () => {
    own("1", "2");
    q.noteFresh("1");
    m.requestImage.mockResolvedValue(deferred({ lane: "fresh", retryAfterMs: 5 * MIN }));
    view("1");
    await tick();
    await expect(q.waitForArt("2", 3_000)).resolves.toBeNull();
    expect(asked()).toEqual(["1"]);
  });

  it("ends a queued share card's wait on a fresh hold, but not one whose ask is in flight", async () => {
    own("1", "2", "3");
    const pending: ((r: ImageResponse) => void)[] = [];
    m.requestImage.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    const settledWith: Record<string, string | null> = {};
    for (const id of ["1", "2", "3"]) void q.waitForArt(id, 10_000).then((img) => (settledWith[id] = img));
    await tick();
    expect(asked()).toEqual(["1", "2"]); // "3" waits in the queue
    pending[0]!(deferred({ lane: "fresh", retryAfterMs: 5 * MIN }));
    await tick();
    expect(settledWith).toEqual({ "1": null, "3": null });
    const again = q.waitForArt("2", 10_000); // another tap on Share: its ask is still in flight
    pending[1]!({ state: "ready", img: "/img/2/a.webp" }); // painted by someone else meanwhile
    await tick();
    expect(settledWith["2"]).toBe("/img/2/a.webp");
    await expect(again).resolves.toBe("/img/2/a.webp");
    expect(asked()).toEqual(["1", "2"]);
  });

  it("still polls for a share card's art that someone is painting during a fresh hold", async () => {
    own("1", "2");
    const pending: ((r: ImageResponse) => void)[] = [];
    m.requestImage.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
    const settledWith: Record<string, string | null> = {};
    for (const id of ["1", "2"]) void q.waitForArt(id, 10_000).then((img) => (settledWith[id] = img));
    await tick();
    pending[1]!({ state: "pending", retryAfterMs: 3_000 }); // a classmate holds the lease for "2"
    await tick();
    pending[0]!(deferred({ lane: "fresh", retryAfterMs: 5 * MIN })); // the fresh hold
    await tick();
    expect(settledWith).toEqual({ "1": null }); // "2" keeps waiting
    await tick(3_000);
    expect(asked()).toEqual(["1", "2", "2"]); // the poll is not held: the server answers it free
    pending[2]!({ state: "ready", img: "/img/2/a.webp" });
    await tick();
    expect(settledWith["2"]).toBe("/img/2/a.webp");
  });

  it("treats a discovery made before a reload (owned.discoveredAt) as fresh", async () => {
    own("1", "2");
    game.useGame.setState((s) => ({ owned: { ...s.owned, "2": { discoveredAt: new Date(Date.now() - MIN).toISOString(), first: false } } }));
    m.requestImage.mockResolvedValueOnce(deferred({ retryAfterMs: 5 * MIN })).mockResolvedValue({ state: "ready", img: "/img/x.webp" });
    view("1"); // an old tile: deferred, so the backlog is held for 5 minutes
    await tick();
    view("2"); // discovered a minute ago, in an earlier page load: skips the hold
    await tick();
    expect(asked()).toEqual(["1", "2"]);
  });
});
