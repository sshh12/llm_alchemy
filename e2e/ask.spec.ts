// The Ask (src/app/state/ask.ts, server/game/feedback.ts): one question, once per player, in a
// calm moment after a new discovery. A fresh e2e player is never over the server's bar (40
// discoveries, 3 days, 30 active minutes), so the bootstrap answer is rewritten to carry
// `ask: {arm}` and a player created 5 days ago, and the ask-* actions are answered here and
// recorded (every other player action goes to the server). The Ask reads "3 minutes into the
// load" from `performance.now()`: for calls from state/ask.ts only, the page's clock reads 185 s
// later. Nothing else is moved: an installed Playwright clock, or a page-wide shift, starts the
// animations' WAAPI exits ahead of the document timeline, so the undo snackbar never leaves and
// covers the tiles on a phone. The calm passes in real time: each find here
// ends with the board cleared or a card closed, a natural break, so ASK_BREAK_MS is enough. Google Analytics is not
// loaded on localhost: a recording `gtag` stands in for it. One test runs against the real
// server: a player under the bar is refused with 404 and never sees the card.
import type { Page, Route } from "@playwright/test";
import type { AskArm, BootstrapResponse, PlayerAction } from "../src/shared/api.ts";
import type { Fixtures } from "./support/fixtures.ts";
import type { Game } from "./support/game.ts";
import { tap } from "./support/gestures.ts";
import { expect, test } from "./support/test.ts";

const DAY_MS = 86_400_000;

const dock = (page: Page) => page.getByTestId("ask-dock");

interface Harness {
  /** The ask-* bodies the page sent, in order. */
  asks: PlayerAction[];
  /** GA calls: ["event", name, params]. */
  ga: unknown[][];
  /** The real server's answers to the ask-* actions it was sent (when not stubbed). */
  served: { action: string; status: number; body: unknown }[];
}

/**
 * Rewrite every bootstrap answer to carry the Ask in `arm`, for a player created `ageDays` ago;
 * answer the ask-* actions (when `stub`) and record them; record GA.
 */
async function harness(page: Page, arm: AskArm, opts: { ageDays?: number; stub?: boolean } = {}): Promise<Harness> {
  const h: Harness = { asks: [], ga: [], served: [] };
  await page.exposeFunction("__gtagCall", (json: string) => void h.ga.push(JSON.parse(json) as unknown[]));
  await page.addInitScript(() => {
    const w = window as Window & { gtag?: (...args: unknown[]) => void; __gtagCall?: (json: string) => void };
    w.gtag = (...args) => void w.__gtagCall?.(JSON.stringify(args));
  });
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response }); // the proof-of-work round trip
    const body = (await response.json()) as BootstrapResponse;
    body.ask = { arm };
    body.player = { ...body.player, createdAt: new Date(Date.now() - (opts.ageDays ?? 5) * DAY_MS).toISOString() };
    await route.fulfill({ response, json: body });
  });
  await page.route("**/api/player", async (route: Route) => {
    const body = route.request().postDataJSON() as PlayerAction;
    if (!body.action.startsWith("ask-")) return route.continue();
    h.asks.push(body);
    if (opts.stub === false) {
      const response = await route.fetch();
      h.served.push({ action: body.action, status: response.status(), body: await response.json() });
      return route.fulfill({ response });
    }
    await route.fulfill({ json: body.action === "ask-shown" ? { ok: true, action: body.action, first: true } : { ok: true, action: body.action } });
  });
  // For the Ask alone the load "began" 185 s ago: past its 3 minutes (ASK_SESSION_MIN_MS). The
  // caller is the next frame of the stack (Chromium has an "Error" line first, WebKit does not).
  await page.addInitScript(() => {
    const now = performance.now.bind(performance);
    performance.now = () => {
      const t = now();
      const frames = (new Error().stack ?? "").split("\n").slice(0, 3);
      return frames.some((f) => f.includes("/src/app/state/ask.ts")) ? t + 185_000 : t;
    };
  });
  return h;
}

/** The `feedback` events GA got: their params. */
const feedbackEvents = (h: Harness) => h.ga.filter((c) => c[0] === "event" && c[1] === "feedback").map((c) => (c[2] ?? {}) as Record<string, unknown>);

/** Make the recipes that produce `results` (from the fixtures), closing any celebration. */
async function discover(game: Game, fx: Fixtures, results: string[]): Promise<void> {
  for (const result of results) {
    const recipe = fx.recipes.find((r) => r.result === result);
    if (!recipe) throw new Error(`no recipe for ${result} in the fixtures`);
    const res = await game.combineByTap(recipe.ingredients);
    expect(res.result.name).toBe(result);
    expect(res.newForPlayer).toBe(true);
    await game.dismissCelebrations(res);
    await game.clearCanvas();
  }
}

/** Long enough for the card to have opened, had it been going to, after a natural break. */
async function calm(page: Page): Promise<void> {
  await page.waitForTimeout(9_000);
}

/** The card opens once the board has been calm (real time). */
async function expectCard(page: Page): Promise<void> {
  await expect(dock(page)).toBeVisible({ timeout: 25_000 });
}

test.describe("the Ask", () => {
  test("shows once after calm, then a sent answer", async ({ page, game, fx, device }) => {
    const h = await harness(page, "b");
    await game.startFresh();
    await discover(game, fx, ["Steam", "Mud"]);
    await expectCard(page);
    await expect(dock(page)).toHaveAttribute("role", "status");
    await expect(dock(page)).toContainText("magic wand");
    expect(h.asks).toEqual([{ action: "ask-shown", clientDate: expect.any(String) }]);

    await tap(page.getByTestId("ask-chip-friends"), device.touch);
    await expect(dock(page)).toBeHidden();
    const sheet = page.getByTestId("ask-sheet");
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId("ask-hint")).toBeVisible();
    await expect(page.getByTestId("ask-hint")).toHaveText("Don't write your name, email or where you live.");
    const box = page.getByTestId("ask-text");
    // The chip asks its follow-up above an empty box.
    await expect(box).toHaveValue("");
    await expect(page.getByTestId("ask-follow-chip")).toHaveText("Play with friends");
    // The tap is the answer already: stored at once, and the sheet says so.
    await expect(page.getByTestId("ask-voted")).toBeVisible();
    expect(h.asks.at(-1)).toEqual({ action: "ask-sent", clientDate: expect.any(String), chip: "friends" });
    await expect(page.getByTestId("ask-follow")).toContainText("How would you play together?");
    await expect(box).toHaveAttribute("placeholder", "My friends and I would…");
    // The sheet never closes by itself (the card's 45 s is the card's only: state/ask.test.ts).
    await calm(page);
    await expect(sheet).toBeVisible();
    await box.fill("a race mode where my class gets the same elements");
    await tap(page.getByTestId("ask-send"), device.touch);
    await expect(page.getByTestId("ask-thanks")).toBeVisible();
    await expect(sheet).toBeHidden();
    expect(h.asks.at(-1)).toEqual({
      action: "ask-sent",
      clientDate: expect.any(String),
      chip: "friends",
      text: "a race mode where my class gets the same elements",
    });

    // GA: shown, chip, sent; the arm and the length band, never the text.
    const events = feedbackEvents(h);
    expect(events.map((e) => e.action)).toEqual(["shown", "chip", "sent"]);
    expect(events.every((e) => e.arm === "b")).toBe(true);
    expect(events[2]).toMatchObject({ chip: 2, len_band: "21-100" });
    for (const e of events) expect(Object.keys(e)).not.toContain("text");
    expect(JSON.stringify(h.ga)).not.toContain("race mode");

    // A reload with the same rewrite: this browser has shown it, so nothing opens.
    await game.reload();
    await discover(game, fx, ["Lava", "Stone"]);
    await calm(page);
    await expect(dock(page)).toHaveCount(0);
    expect(h.asks.filter((a) => a.action === "ask-shown")).toHaveLength(1);
  });

  test("close dismisses for good", async ({ page, game, fx, device }) => {
    const h = await harness(page, "d");
    await game.startFresh();
    await discover(game, fx, ["Steam", "Mud"]);
    await expectCard(page);
    await expect(dock(page)).toContainText("show this game to a friend");
    await tap(page.getByTestId("ask-close"), device.touch);
    await expect(dock(page)).toHaveCount(0);
    expect(h.asks.at(-1)).toEqual({ action: "ask-dismiss", how: "close" });

    // More discoveries on this load: nothing.
    await discover(game, fx, ["Lava", "Stone"]);
    await calm(page);
    await expect(dock(page)).toHaveCount(0);
    // Nor after a reload.
    await game.reload();
    await discover(game, fx, ["Energy", "Cloud"]);
    await calm(page);
    await expect(dock(page)).toHaveCount(0);
    expect(h.asks.filter((a) => a.action === "ask-shown")).toHaveLength(1);
  });

  test("never on the player's first day", async ({ page, game, fx }) => {
    // Created today: the player's first local day. Nothing, ever, on this load.
    const h = await harness(page, "a", { ageDays: 0 });
    await game.startFresh();
    await discover(game, fx, ["Steam", "Mud"]);
    await calm(page);
    await expect(dock(page)).toHaveCount(0);
    expect(h.asks).toEqual([]);
  });

  test("never during a celebration: it waits for the card to close, then a short calm", async ({ page, game, fx }) => {
    // A returning player whose second discovery completes today's challenge: its card stays open.
    const h = await harness(page, "a");
    await game.startFresh();
    await discover(game, fx, ["Steam"]);
    const target = fx.challenge.easyPath.at(-1)!;
    const res = await game.combineByTap(target.ingredients);
    expect(res.completed.length).toBeGreaterThan(0);
    await expect(game.challengeComplete).toBeVisible();
    await calm(page);
    await expect(game.challengeComplete).toBeVisible();
    await expect(dock(page)).toHaveCount(0);
    expect(h.asks).toEqual([]);
    // Closed, a natural break: a moment later, the card.
    await page.keyboard.press("Escape");
    await expect(game.challengeComplete).toBeHidden();
    await expectCard(page);
    expect(h.asks.map((a) => a.action)).toEqual(["ask-shown"]);
  });

  test("server refuses an ineligible player", async ({ page, game, fx }) => {
    // The real server answers ask-shown: a fresh player is under every bar, so 404 and no row.
    const h = await harness(page, "c", { stub: false });
    await game.startFresh();
    await discover(game, fx, ["Steam", "Mud"]);
    await expect.poll(() => h.served.map((r) => r.action), { timeout: 25_000 }).toEqual(["ask-shown"]);
    expect(h.served[0]).toMatchObject({ status: 404, body: { error: "not_found" } });
    await calm(page);
    // The row comes before the card: without it, no card.
    await expect(dock(page)).toHaveCount(0);
    expect(h.asks.map((a) => a.action)).toEqual(["ask-shown"]);
    expect(feedbackEvents(h)).toEqual([]);
  });

  test("layout: the card and the writing sheet on a phone @layout", async ({ page, game, fx, device, snap }) => {
    await harness(page, "c");
    await page.setViewportSize({ width: 360, height: 740 });
    await game.startFresh();
    await discover(game, fx, ["Steam", "Mud"]);
    await expectCard(page);
    // Arm c falls back to arm a's words for a library under 40 (a fresh player's).
    await expect(dock(page)).toContainText("What would make this game better?");
    await expect(dock(page)).toBeInViewport({ ratio: 1 });
    // Every chip is whole on the screen and the card stays within the width.
    for (const chip of ["make", "harder", "friends", "show", "other"]) await expect(page.getByTestId(`ask-chip-${chip}`)).toBeInViewport({ ratio: 1 });
    const box = await dock(page).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    await snap("card");
    await tap(page.getByTestId("ask-tell"), device.touch);
    const sheet = page.getByTestId("ask-sheet");
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId("ask-hint")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("ask-text")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("ask-send")).toBeDisabled();
    await page.getByTestId("ask-text").fill("x".repeat(920));
    await expect(page.getByTestId("ask-count")).toHaveText("920 / 1000");
    await expect(page.getByTestId("ask-send")).toBeEnabled();
    await snap("sheet");
  });
});
