// (10) The lab key: four words, shown in Stats and Settings only after a tap, that open the lab
// on another device from "Have a lab key?" on the welcome sheet (word boxes that complete from
// the list, then the transfer confirm and reload). A wrong key gets the friendly error and
// changes nothing, and Reset progress is paused for a day on a lab a key has just opened.
import type { Browser, BrowserContextOptions } from "@playwright/test";
import { recipePathTo } from "./support/fixtures.ts";
import { Game } from "./support/game.ts";
import { tap } from "./support/gestures.ts";
import { expect, snapshot, test } from "./support/test.ts";

test.skip(({ device }) => device.project !== "desktop-chrome" && device.project !== "iphone-15", "one desktop and one phone cover it");

const WRITE_DOWN = "Write these four words down. They open your lab on any computer.";
const KEEP_SECRET = "Keep them to yourself: anyone who has these words can open your lab.";
const WRONG_KEY = "That lab key didn't work. Check the four words and try again.";
const RESET_PAUSED = "Reset is paused for a day after a lab key is used.";

/** A second device: a fresh browser context (no cookie, no storage) with the same emulation. */
async function freshDevice(browser: Browser, opts: BrowserContextOptions, game: Game) {
  const context = await browser.newContext(opts);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  return { context, page, game: new Game(page, game.device), errors };
}

test.describe("lab key", () => {
  test("four words from Stats open the lab on a fresh device", async ({ browser, page, game, fx, snap, contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL }, testInfo) => {
    test.slow(); // two devices, two bootstraps and a held reset
    // Player A, with something beyond the starters.
    const a = await game.startFresh();
    await game.makeAll(recipePathTo(fx, "Steam"));

    // Stats: the key is there, but no word is on screen before the tap.
    const stats = await game.openStats();
    const card = game.labKeyCard(stats);
    await expect(card).toContainText("Your lab key");
    await expect(card.getByTestId("lab-key-words")).toHaveCount(0);
    const issued = page.waitForResponse((r) => r.url().endsWith("/api/player") && r.request().postDataJSON()?.action === "lab-key");
    const words = await game.showLabKey(stats);
    expect((await issued).status()).toBe(200);
    expect(words).toHaveLength(4);
    for (const w of words) expect(w).toMatch(/^[A-Z]{3,6}$/);
    await expect(card).toContainText(WRITE_DOWN);
    await expect(card).toContainText(KEEP_SECRET);
    // Focus follows the tap: the Show button is gone, so it goes to the words.
    await expect(card.getByTestId("lab-key-words")).toBeFocused();
    await snap("stats-lab-key");
    // The words stay in the sheet: no toast, nothing in the address bar.
    await expect(game.toasts.filter({ hasText: words[0]! })).toHaveCount(0);
    expect(new URL(page.url()).search + new URL(page.url()).hash).toBe("");

    // Hide, and show again: the same four words.
    await tap(card.getByTestId("lab-key-hide"), game.device.touch);
    await expect(card.getByTestId("lab-key-words")).toHaveCount(0);
    await expect(card.getByTestId("lab-key-show")).toBeFocused();
    expect(await game.showLabKey(stats)).toEqual(words);
    // Closing the sheet hides them: whoever opens Stats next has to tap again.
    await game.closeSheet(stats);
    await game.openStats();
    await expect(card.getByTestId("lab-key-show")).toBeVisible();
    await expect(card.getByTestId("lab-key-words")).toHaveCount(0);
    await game.closeSheet(stats);
    // Settings has the same card, and the same key.
    const settings = await game.openSettings();
    expect(await game.showLabKey(settings)).toEqual(words);
    // Leaving the page (another tab, Back, a closed lid) hides them as well.
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await expect(game.labKeyCard(settings).getByTestId("lab-key-words")).toHaveCount(0);
    await expect(game.labKeyCard(settings).getByTestId("lab-key-show")).toBeVisible();
    await game.closeSheet(settings);

    // Device B: its first visit, the welcome sheet, and its small link (in the title line on a
    // computer, under "Start mixing" on a phone).
    const b = await freshDevice(browser, { ...contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL }, game);
    try {
      const bBoot = await b.game.open();
      expect(bBoot.player.id).not.toBe(a.player.id);
      await expect(b.game.onboarding).toBeVisible();
      const entry = await b.game.openLabKeyEntry(b.game.onboarding);
      const boxes = b.game.labKeyBoxes();
      await expect(boxes.first()).toBeFocused();

      // Type the key the ways a child would: the first letters and a tap on the word that
      // comes up (four letters name one word), or the whole word in small letters.
      let completed = false;
      for (const [i, word] of words.entries()) {
        if (!completed && word.length >= 5) {
          await boxes.nth(i).pressSequentially(word.slice(0, 4).toLowerCase());
          await expect(boxes.nth(i)).toHaveValue(word.slice(0, 4));
          const suggestions = entry.getByTestId("lab-key-suggestion");
          await expect(suggestions).toHaveCount(1);
          await expect(suggestions).toHaveAttribute("data-word", word);
          await snapshot(b.page, testInfo, "typing");
          await tap(suggestions, b.game.device.touch);
          if (i < 3) await expect(boxes.nth(i + 1)).toBeFocused();
          completed = true;
        } else {
          await boxes.nth(i).fill(word.toLowerCase());
          // Enter only settles a word once the word list (its own chunk) is in.
          await expect(boxes.nth(i)).toHaveAttribute("data-state", "word");
          // Enter finishes a word and moves on (the last box keeps the focus).
          if (i < 3) {
            await boxes.nth(i).press("Enter");
            await expect(boxes.nth(i + 1)).toBeFocused();
          }
        }
        await expect(boxes.nth(i)).toHaveValue(word);
        await expect(boxes.nth(i)).toHaveAttribute("data-state", "word");
      }
      await snapshot(b.page, testInfo, "entered");

      // "Open my lab", then the same confirm and reload a transfer link gets.
      const reboot = b.game.waitForBootstrap();
      const redeem = await b.game.submitLabKey();
      expect(redeem.status()).toBe(200);
      const switched = await reboot;
      await b.game.waitReady();
      expect(switched.player.id).toBe(a.player.id);
      expect(switched.library.map((e) => e.name)).toContain("Steam");
      await expect(await b.game.findInLibrary("Steam")).toBeVisible();
      await b.game.clearSearch();
      await b.page.waitForTimeout(800); // a late onboarding or prompt would show up by now
      await expect(b.game.onboarding).toBeHidden();
      await b.game.expectNoDialogs();
      await snapshot(b.page, testInfo, "switched");

      // Whoever holds a key could be a classmate: for a day, this lab cannot be reset.
      const reset = b.page.waitForResponse((r) => r.url().endsWith("/api/player") && r.request().postDataJSON()?.action === "reset");
      await b.game.resetProgress();
      expect((await reset).status()).toBe(403);
      await expect(b.game.toast("error").filter({ hasText: RESET_PAUSED })).toBeVisible();
      await b.game.expectNoDialogs();
      await b.game.expectLibraryCount(switched.library.length);
      await snapshot(b.page, testInfo, "reset-paused");
      expect(b.errors, "uncaught errors on device B").toEqual([]);
    } finally {
      await b.context.close();
    }
  });

  test("a wrong key shows the friendly error and changes nothing", async ({ page, game, snap }) => {
    const boot = await game.open();
    await expect(game.onboarding).toBeVisible();
    // On a computer or tablet the link is in the title line: on screen the moment the welcome
    // opens, with nothing to scroll. (A phone's title fills its line; there the link is under
    // "Start mixing", as before.)
    if (game.device.project === "desktop-chrome") {
      await expect(game.onboarding.getByTestId("lab-key-link").filter({ visible: true })).toBeInViewport({ ratio: 1 });
    }
    const playerCalls: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/player")) playerCalls.push(r.postDataJSON()?.action);
    });

    const entry = await game.openLabKeyEntry(game.onboarding);
    const open = entry.getByTestId("lab-key-open");
    await expect(open).toBeDisabled();
    // A short word that also starts a longer one (CAT, CATNIP): the chip that was tapped is the
    // word that stays, not the three letters the box held before.
    const boxes = game.labKeyBoxes();
    await boxes.nth(0).pressSequentially("cat");
    await expect(boxes.nth(0)).toHaveValue("CAT");
    const catnip = entry.locator('[data-testid="lab-key-suggestion"][data-word="CATNIP"]');
    await expect(catnip).toBeVisible();
    await tap(catnip, game.device.touch);
    await expect(boxes.nth(1)).toBeFocused();
    await expect(boxes.nth(0)).toHaveValue("CATNIP");
    await expect(boxes.nth(0)).toHaveAttribute("data-state", "word");
    // A word that is not on the list: its box says so, and nothing can be sent.
    await game.fillLabKey(["zebra", "zebra", "zebra", "xyzzy"]);
    await expect(game.labKeyBoxes().nth(3)).toHaveAttribute("data-state", "unknown");
    await expect(open).toBeDisabled();

    // Four real words that are nobody's key: the server says no, and the boxes come back, still
    // filled, with the friendly copy.
    await game.fillLabKey(["zebra", "zebra", "zebra", "zebra"]);
    const refused = await game.submitLabKey();
    expect(refused.status()).toBe(400);
    await expect(entry.getByTestId("lab-key-error")).toHaveText(WRONG_KEY);
    await expect(page.getByTestId("transfer-confirm")).toBeHidden();
    await expect(game.labKeyBoxes().nth(3)).toHaveValue("ZEBRA");
    await snap("wrong-key");
    // A whole key pasted over the first box replaces all four words (the first one too).
    await boxes.nth(0).fill("comet otter lava moon");
    for (const [i, word] of ["COMET", "OTTER", "LAVA", "MOON"].entries()) await expect(boxes.nth(i)).toHaveValue(word);

    // Cancel: the welcome sheet is still there, and this browser keeps its own player.
    await tap(entry.getByRole("button", { name: "Cancel" }), game.device.touch);
    await expect(game.labKeyEntry).toBeHidden();
    await game.dismissOnboarding();
    const again = await game.reload();
    expect(again.player.id).toBe(boot.player.id);
    expect(playerCalls).toEqual(["redeem-key"]);

    // Settings offers the same way in, next to "Play on another device"; Escape closes only the boxes.
    const settings = await game.openSettings();
    await expect(settings).toContainText("Play on another device");
    await game.openLabKeyEntry(settings);
    await page.keyboard.press("Escape");
    await expect(game.labKeyEntry).toBeHidden();
    await expect(settings).toBeVisible();
    // Focus is back on the link, not lost on the page.
    await expect(settings.getByTestId("lab-key-link")).toBeFocused();
    await game.closeSheet(settings);
  });
});
