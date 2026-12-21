// Lab secrets (src/app/lib/secrets.ts) and "Others made yours" (server/game/made.ts), against the
// real server. The seeded easy target is Energy, and Energy + Energy is a known recipe: today's
// targets always have a secret, so doubling it plays one (its own emoji rains).
import type { Browser, BrowserContextOptions } from "@playwright/test";
import { recipePathTo } from "./support/fixtures.ts";
import { Game } from "./support/game.ts";
import { drag, tap } from "./support/gestures.ts";
import { expect, test } from "./support/test.ts";

test.describe("lab secrets", () => {
  test("doubling a challenge target plays its secret, once announced, and never gets in the way", async ({ page, game, fx, device, snap }) => {
    await game.startFresh();
    const easy = await game.makeAll(fx.challenge.easyPath);
    expect(easy.at(-1)!.completed).toContain("easy");
    const layer = page.getByTestId("secret-layer");
    await expect(layer).not.toHaveAttribute("data-effect", /./); // a plain mix has none

    await game.combineByTap(["Energy", "Energy"]);
    await expect(layer).toHaveAttribute("data-effect", "rain");
    await expect(page.getByTestId("secret-toast")).toContainText("You found a lab secret!");
    await snap("rain");
    // The board plays on under it: the new tile is dragged while it runs.
    const tile = game.canvasTile("Plasma");
    const from = await game.settledCenter(tile);
    await drag(page, from, { x: from.x + 40, y: from.y - 60 }, device.touch);
    const to = await game.settledCenter(tile);
    expect(Math.hypot(to.x - from.x - 40, to.y - from.y + 60)).toBeLessThan(12);
    await expect(layer).not.toHaveAttribute("data-effect", /./, { timeout: 10_000 });
    await expect(layer.locator("i")).toHaveCount(0);
    expect(await game.settledCenter(tile)).toEqual(to); // nothing moved it

    // Again: the show, not the announcement.
    await expect(page.getByTestId("secret-toast")).toHaveCount(0);
    await game.clearCanvas();
    // By hand: a mix this browser knows is answered here, with no request to wait for.
    const a = await game.spawnByTap("Energy");
    const b = await game.spawnByTap("Energy");
    await tap(a, device.touch);
    await expect(a).toHaveAttribute("data-selected", "true");
    await tap(b, device.touch);
    await expect(layer).toHaveAttribute("data-effect", "rain");
    await expect(page.getByTestId("secret-toast")).toHaveCount(0);
    const stats = await game.openStats();
    await expect(stats.getByTestId("stat-secrets")).toHaveText("Lab secrets found: 1");
  });

  test("switched off by the server, a double is only a double", async ({ page, game, fx }) => {
    await page.route("**/api/bootstrap", async (route) => {
      const response = await route.fetch();
      if (response.status() !== 200) return route.fulfill({ response });
      await route.fulfill({ response, json: { ...((await response.json()) as object), noSecrets: true } });
    });
    await game.startFresh();
    await game.makeAll(fx.challenge.easyPath);
    await game.combineByTap(["Energy", "Energy"]);
    await expect(page.getByTestId("secret-layer")).not.toHaveAttribute("data-effect", /./);
    await expect(page.getByTestId("secret-toast")).toHaveCount(0);
  });
});

/** Another child: a fresh browser context with the same emulation. */
async function another(browser: Browser, opts: BrowserContextOptions, game: Game) {
  const context = await browser.newContext(opts);
  return { context, game: new Game(await context.newPage(), game.device) };
}

test("a world first made by someone else comes back as news, and the card's first moment ignores presses", async ({ browser, page, game, fx, device, snap, contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL }) => {
  test.slow(); // two players and three loads
  const combo = fx.unknownCombos[10 + device.index]!; // 0 to 9 are taken by the other specs (unknownCombo)
  await game.startFresh();
  for (const ingredient of new Set(combo)) await game.makeAll(recipePathTo(fx, ingredient));

  // A press the moment the card appears (meant for the board) neither closes it nor shares.
  await page.evaluate(() => {
    const seen = new MutationObserver(() => {
      const card = document.querySelector<HTMLElement>('[data-testid="discovery-card"]');
      if (!card) return;
      seen.disconnect();
      requestAnimationFrame(() => {
        card.click();
        for (const b of card.querySelectorAll("button")) b.click();
        (window as Window & { __pressed?: boolean }).__pressed = true;
      });
    });
    seen.observe(document.body, { childList: true, subtree: true });
  });
  const res = await game.combineByTap(combo);
  expect(res.firstEver).toBe(true);
  await expect(game.discoveryCard).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as Window & { __pressed?: boolean }).__pressed)).toBe(true);
  await page.waitForTimeout(800);
  await expect(game.discoveryCard).toBeVisible();
  await expect(game.discoveryCard.locator("[data-keep-playing]")).toBeFocused();
  await expect(game.discoveryCard.getByTestId("made-promise")).toHaveText("If anyone else ever makes it, we'll tell you.");
  await snap("first-card");
  await tap(game.discoveryCard.locator("[data-keep-playing]"), device.touch);
  await expect(game.discoveryCard).toBeHidden();

  // Nobody else has made it: no news.
  expect((await game.reload()).made).toBeUndefined();

  const b = await another(browser, { ...contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL }, game);
  await b.game.startFresh();
  for (const ingredient of new Set(combo)) await b.game.makeAll(recipePathTo(fx, ingredient));
  const theirs = await b.game.combineByTap(combo);
  expect(theirs).toMatchObject({ firstEver: false, newForPlayer: true, result: { id: res.result.id } });
  await b.context.close();

  await expect.poll(async () => (await game.reload()).made, { timeout: 20_000 }).toEqual({ [res.result.id]: 1 });
  const news = page.getByTestId("made-toast");
  await expect(news).toContainText(res.result.name);
  await expect(news).toContainText("1 other has made it since");
  await snap("made-news");
  await tap(news, device.touch);
  await expect(page.getByTestId("made-since")).toHaveText("1 other has made it since");
  await page.keyboard.press("Escape");
  // Told once a day.
  await game.reload();
  await page.waitForTimeout(3_000);
  await expect(news).toHaveCount(0);
  const stats = await game.openStats();
  await expect(stats.getByTestId("stat-made")).toContainText("Others have made them 1 time since.");
});
