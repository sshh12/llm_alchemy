// (12) "Not saved": on a network whose computers forget the player when the child signs out, the
// treatment arm is told so and offered the lab key as a Save button. The door on the welcome
// sheet, the pill in the top bar (from 1024 px), the goal tip, the Save card with its type-back
// check, and the welcome back after a lab key opened the lab on a fresh browser. The control arm
// on the same computer is today's game.
//
// The e2e server never flags the test network, so each test turns the feature on by rewriting
// every /api/bootstrap answer on its way into the page. The same rewrite takes the Night Jar out
// of the answer: half of the players made here are in the jar's treatment arm, and this spec
// tests "Not saved" alone (the two together are night-jar.spec.ts's). Google Analytics is not
// loaded on localhost: a recording gtag stands in for it where a test reads the events.
import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import type { BootstrapResponse } from "../src/shared/api.ts";
import { LAB_KEY_WORDS } from "../src/shared/labKeyWords.ts";
import { recipePathTo, type Fixtures, type Recipe } from "./support/fixtures.ts";
import { Game } from "./support/game.ts";
import { tap } from "./support/gestures.ts";
import { expect, snapshot, test } from "./support/test.ts";

const NOTICE = "This computer may forget your lab when you sign out. A lab key brings it back.";
const GOAL_TIP = "This computer may forget your lab when you sign out.";
const LAB_KEY_TIP = "Tip: a lab key opens this lab on any computer.";
const SAVE_INTRO = "Four words bring this lab back, on this computer or any other.";
const WRITE_DOWN = "Write them on paper. Keep them to yourself.";
const SAVED_NOW = "Saved. Next time, tap 'Have a lab key?' on the first screen and type these four words.";
const NOT_QUITE = "Not quite. Look again.";
const SAVED_BEFORE = "Your lab is saved under your lab key. Keep your four words on paper: they are the only way back to this lab.";
/** The pill shows from this viewport width (styles/save.css, TopBar.tsx). */
const PILL_FROM = 1024;

type Arm = NonNullable<BootstrapResponse["saveLab"]>["arm"];

interface Forgetful {
  /**
   * Which answers say "this computer forgets". Every one by default; "creation" is the real
   * server's way: only the answer that creates the browser's player (the first 200), with the
   * arm alone after that, so the browser has to remember it.
   */
  forgets?: "always" | "creation";
  /** Further changes to each answer (the bar at its fullest, a library one short of a goal). */
  patch?: (body: BootstrapResponse) => void;
}

/**
 * This page is on a computer that forgets its player: its bootstrap answers say so, in `arm`.
 * Every answer it rewrites also loses its `jar`, whatever Night Jar arm the player is in.
 */
async function forgetful(page: Page, arm: Arm, { forgets = "always", patch }: Forgetful = {}): Promise<void> {
  let answered = 0;
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response }); // the proof-of-work round trip
    const body = (await response.json()) as BootstrapResponse;
    body.saveLab = forgets === "always" || answered++ === 0 ? { arm, forgets: true } : { arm };
    delete body.jar;
    patch?.(body);
    await route.fulfill({ response, json: body });
  });
}

/** Every gtag call this page makes from now on, as [command, name, params]. Call before the page loads. */
async function recordAnalytics(page: Page): Promise<unknown[][]> {
  const calls: unknown[][] = [];
  await page.exposeFunction("__gtagCall", (json: string) => void calls.push(JSON.parse(json) as unknown[]));
  await page.addInitScript(() => {
    const w = window as Window & { gtag?: (...args: unknown[]) => void; __gtagCall?: (json: string) => void };
    w.gtag = (...args) => void w.__gtagCall?.(JSON.stringify(args));
  });
  return calls;
}

/**
 * The "Not saved" events among `calls`, in order. A run of one name counts once: the dev server
 * renders in StrictMode, which runs an effect twice when its component mounts.
 */
function saveEvents(calls: unknown[][]): string[] {
  const events = calls.filter((c) => c[0] === "event" && String(c[1]).startsWith("save_"));
  for (const e of events) expect(e[2] ?? null, `${String(e[1])} is sent by name only`).toBeNull();
  return events.map((e) => String(e[1])).filter((name, i, all) => name !== all[i - 1]);
}

/** The action of every /api/player call this page makes from now on. */
function playerCalls(page: Page): string[] {
  const actions: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/player")) actions.push(r.postDataJSON()?.action);
  });
  return actions;
}

/** A second computer: a fresh browser context (no cookie, no storage) with the same emulation. */
async function freshBrowser(browser: Browser, opts: BrowserContextOptions, game: Game) {
  const context = await browser.newContext(opts);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
  return { context, page, game: new Game(page, game.device), errors };
}

/** The colour a theme token resolves to on this page, as the browser computes it. */
const tokenColor = (page: Page, token: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);

const pillColor = (page: Page) => page.locator('[data-testid="save-pill"] .pill').evaluate((el) => getComputedStyle(el).color);

/** The top bar's buttons, left to right, by test id (the brand button by its name). */
const barControls = (page: Page) =>
  page.locator("header.topbar button").evaluateAll((els) => els.map((b) => b.getAttribute("data-testid") ?? b.getAttribute("aria-label")));

/** Nothing this browser keeps (localStorage, sessionStorage) holds a word of the key. */
async function expectNotStored(page: Page, words: string[]): Promise<void> {
  const kept = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]));
  for (const w of words) expect(kept, "storage holds no lab key word").not.toMatch(new RegExp(`\\b${w}\\b`));
}

/**
 * Known recipes of two starters whose result is not one of today's targets: each adds one
 * element to a new library with no celebration card. A goal is reached with one of them by
 * starting the library one short of it (the bootstrap answer's `stats.mine`).
 */
function plainRecipes(fx: Fixtures): Recipe[] {
  const targets = [fx.challenge.easy, fx.challenge.hard, fx.challenge.expert];
  const plain = fx.recipes.filter((r) => r.ingredients.length === 2 && r.ingredients.every((i) => fx.starters.includes(i)) && !targets.includes(r.result));
  if (plain.length < 2) throw new Error("fixtures.json needs two starter recipes that are not challenge targets");
  return plain;
}

/** Fill the word boxes of `scope`, from the first one, with whole words and wait until each one reads as a word of the list. */
async function typeKey(scope: ReturnType<Page["getByTestId"]>, words: string[]): Promise<void> {
  const boxes = scope.getByTestId("lab-key-box");
  await expect(boxes).toHaveCount(4);
  for (const [i, word] of words.entries()) {
    await boxes.nth(i).fill(word);
    await expect(boxes.nth(i)).toHaveValue(word.toUpperCase());
    await expect(boxes.nth(i)).toHaveAttribute("data-state", "word");
  }
}

/**
 * `word` typed wrong, in a way the boxes cannot put right: three letters or more that no word of
 * the list starts with (the start of a word would be completed to it). OTTER gives TTER.
 */
function misspelt(word: string): string {
  const tries = [word.slice(1), word[1]! + word[0]! + word.slice(2), "XQZ"];
  return tries.find((t) => t.length >= 3 && !LAB_KEY_WORDS.some((w) => w.startsWith(t)))!;
}

/**
 * The page reads as hidden (another tab, a closed lid) or as visible again, with no event: what
 * an answer finds when it comes back after the child has looked away.
 */
const pageHidden = (page: Page, hidden: boolean) =>
  page.evaluate((h) => {
    if (h) Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    else Reflect.deleteProperty(document, "hidden");
  }, hidden);

/**
 * Tap the card's `testId` button from inside the page and read the card one frame later, while
 * it is still animating out: its Radix state, and the step it shows on the way.
 */
const closingCard = (page: Page, testId: string | null) =>
  page.evaluate(async (id) => {
    const sheet = document.querySelector('[data-testid="save-card"]')!;
    sheet.querySelector<HTMLButtonElement>(id ? `[data-testid="${id}"]` : 'button[aria-label="Close"]')!.click();
    await new Promise((r) => requestAnimationFrame(r));
    return { state: sheet.getAttribute("data-state"), step: sheet.querySelector('[data-testid="save-step"]')?.getAttribute("data-step") ?? null };
  }, testId);

test.describe("not saved", () => {
  test("treatment: the door, the pill and the Save card, then the way back in on a fresh browser", async ({ browser, page, game, fx, snap, contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL }, testInfo) => {
    test.slow(); // two computers, three bootstraps and the card's three steps
    const touch = game.device.touch;
    const wide = viewport!.width >= PILL_FROM;
    // Like the real server: only the answer that creates the player says the computer forgets.
    await forgetful(page, "treatment", { forgets: "creation" });
    const calls = playerCalls(page);
    const ga = await recordAnalytics(page);

    // (a) The door: the notice and two full-width buttons, on screen as the welcome opens.
    const a = await game.open();
    await expect(game.onboarding).toBeVisible();
    await game.entranceDone(game.onboarding);
    const door = game.onboarding.getByTestId("save-door");
    const notice = door.getByTestId("save-notice");
    const haveKey = door.getByRole("button", { name: "Have a lab key?" });
    const startNew = door.getByRole("button", { name: "Start a new lab" });
    await expect(notice).toHaveText(NOTICE);
    await expect(haveKey).toBeVisible();
    await expect(startNew).toBeVisible();
    await expect(door).toBeInViewport({ ratio: 1 });
    const width = (await notice.boundingBox())!.width;
    for (const button of [haveKey, startNew]) expect(Math.abs((await button.boundingBox())!.width - width), "a full-width button").toBeLessThanOrEqual(1);
    // The door's button stands in for the two small links of today's sheet.
    await expect(game.onboarding.getByTestId("lab-key-link")).toHaveCount(1);
    expect(a.saveLab).toEqual({ arm: "treatment", forgets: true });
    expect(saveEvents(ga)).toEqual(["save_door"]);
    await snap("door");

    // "Start a new lab" starts play, like "Start mixing".
    await tap(startNew, touch);
    await expect(game.onboarding).toBeHidden();
    await game.expectNoDialogs();
    await game.expectLibraryCount(5);
    await game.makeAll(recipePathTo(fx, "Steam"));
    await game.expectLibraryCount(6);

    const pill = page.getByTestId("save-pill");
    let words: string[];
    if (wide) {
      // The pill: amber "Not saved" while the lab is not saved.
      await expect(pill).toBeVisible();
      await expect(pill).toHaveText("Not saved");
      await expect(pill).not.toHaveAttribute("data-saved");
      expect(await pillColor(page)).toBe(await tokenColor(page, "--hard"));
      // A real button: Tab reaches it after the wordmark, with the focus ring of its neighbours.
      await page.getByRole("button", { name: "Infinite Alchemy: about and how to play" }).focus();
      await page.keyboard.press("Tab");
      await expect(pill).toBeFocused();
      expect(await pill.locator(".pill").evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
      await snap("pill-not-saved");

      // The Save card, step 1: no word before the tap.
      await page.keyboard.press("Enter");
      const card = page.getByTestId("save-card");
      await expect(card).toBeVisible();
      await game.entranceDone(card);
      await expect(card.getByRole("heading", { name: "Save your lab" })).toBeVisible();
      await expect(card).toContainText(SAVE_INTRO);
      await expect(card.getByTestId("lab-key-word")).toHaveCount(0);
      expect(calls).toEqual([]);

      // Step 2: the lab-key request, then the four words in the grid. An answer that comes
      // while the page is hidden puts no word on it: the card waits at its button, and the next
      // tap shows the words with no second request.
      const keyAnswer = () => page.waitForResponse((r) => r.url().endsWith("/api/player") && r.request().postDataJSON()?.action === "lab-key");
      const issued = keyAnswer();
      const show = card.getByRole("button", { name: "Show my lab key" });
      const shown = card.getByTestId("lab-key-word");
      const stepOf = card.getByTestId("save-step");
      await pageHidden(page, true);
      await show.click();
      expect((await issued).status()).toBe(200);
      await expect(show).toBeEnabled(); // its name is back: the answer has been dealt with
      await expect(shown).toHaveCount(0);
      await expect(stepOf).toHaveAttribute("data-step", "intro");
      await pageHidden(page, false);
      await show.click();
      await expect(shown).toHaveCount(4);
      expect(calls).toEqual(["lab-key"]);
      words = (await shown.allTextContents()).map((w) => w.trim());
      for (const w of words) expect(w).toMatch(/^[A-Z]{3,6}$/);
      await expect(card).toContainText(WRITE_DOWN);
      await expect(card.getByTestId("lab-key-words")).toBeFocused();
      await snap("card-words");
      // The words stay in the card: no toast, nothing in the address bar.
      await expect(game.toasts.filter({ hasText: words[0]! })).toHaveCount(0);
      expect(new URL(page.url()).search + new URL(page.url()).hash).toBe("");
      // Leaving the page (another tab, Back, a closed lid) hides them: back to the tap.
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      await expect(shown).toHaveCount(0);
      await show.click();
      await expect(shown).toHaveText(words);

      // Step 3: the words are hidden, and the boxes are up.
      const wrote = card.getByRole("button", { name: "I wrote them down" });
      const boxes = card.getByTestId("lab-key-box");
      await wrote.click();
      await expect(card.getByRole("heading", { name: "Now type them" })).toBeVisible();
      await expect(shown).toHaveCount(0);
      await expect(boxes.first()).toBeFocused();
      // Closed here, the card keeps this step while it animates out (it does not flip back to
      // the first one on the way). The next opening starts over: step 1, and the words are
      // asked for again, because a closing card lets go of them.
      expect(await closingCard(page, null)).toEqual({ state: "closed", step: "type" });
      await expect(card).toBeHidden();
      await pill.click();
      await expect(card).toBeVisible();
      await game.entranceDone(card);
      await expect(stepOf).toHaveAttribute("data-step", "intro");
      await expect(shown).toHaveCount(0);
      const reissued = keyAnswer();
      await show.click();
      expect((await reissued).status()).toBe(200);
      await expect(shown).toHaveText(words);
      await wrote.click();

      // The right words in the wrong order do not pass.
      const check = card.getByRole("button", { name: "Save my lab" });
      await expect(check).toBeDisabled();
      await typeKey(card, [...words.slice(1), words[0]!]);
      await snap("card-type");
      await check.click();
      await expect(card.getByTestId("save-outcome")).toHaveText(NOT_QUITE);
      await expect(card.getByTestId("save-outcome")).toBeFocused();
      await expect(pill).toHaveText("Not saved");
      // "Show my lab key" goes back to step 2 with the same words.
      await show.click();
      await expect(shown).toHaveText(words);
      await wrote.click();
      await expect(boxes.first()).toHaveValue("");

      // A misspelt word, one that is not on the word list, can be sent too, from three letters
      // in every box: it gets the same "Not quite" and the way back to the words, not a button
      // that stays grey. Enter in the last box sends it as it is.
      const wrongWord = misspelt(words[3]!);
      await typeKey(card, words.slice(0, 3));
      await expect(check).toBeDisabled();
      await boxes.last().fill(wrongWord.slice(0, 2));
      await expect(check).toBeDisabled();
      await boxes.last().fill(wrongWord);
      await expect(boxes.last()).toHaveValue(wrongWord);
      await expect(boxes.last()).toHaveAttribute("data-state", "unknown");
      await expect(check).toBeEnabled();
      await boxes.last().press("Enter");
      await expect(card.getByTestId("save-outcome")).toHaveText(NOT_QUITE);
      await expect(pill).toHaveText("Not saved");
      await show.click();
      await expect(shown).toHaveText(words);
      await wrote.click();
      await expect(boxes.first()).toHaveValue("");

      // Small letters are fine, as in "Have a lab key?"; Enter in the last box sends them.
      await typeKey(card, words.map((w) => w.toLowerCase()));
      await boxes.last().press("Enter");
      await expect(card.getByTestId("save-outcome")).toHaveText(SAVED_NOW);
      await snap("card-saved");
      // All of that was two requests, both for the words (the second after the card was closed
      // and opened again): the check is done in the browser, and nothing was redeemed.
      expect(calls).toEqual(["lab-key", "lab-key"]);
      expect(saveEvents(ga)).toEqual(["save_door", "save_card", "save_words", "save_card", "save_words", "save_wrong", "save_words", "save_wrong", "save_words", "save_checked"]);
      // "Done" closes the card on its outcome: it does not flip to another step on the way out.
      expect(await closingCard(page, "save-done")).toEqual({ state: "closed", step: "done" });
      await expect(card).toBeHidden();
      await game.expectNoDialogs();

      // The pill is green, and stays green over a reload.
      await expect(pill).toHaveText("Saved");
      await expect(pill).toHaveAttribute("data-saved", "");
      expect(await pillColor(page)).toBe(await tokenColor(page, "--success"));
      await snap("pill-saved");
      // (This answer carries the arm alone: the browser remembers that the computer forgets.)
      const reloaded = await game.reload();
      expect(reloaded.player.id).toBe(a.player.id);
      expect(reloaded.saveLab).toEqual({ arm: "treatment" });
      await expect(pill).toHaveText("Saved");

      // From the green pill: the reminder, and the key behind a tap, as in Stats.
      await pill.click();
      await expect(card).toBeVisible();
      await game.entranceDone(card);
      await expect(card.getByRole("heading", { name: "Saved" })).toBeVisible();
      await expect(card).toContainText(SAVED_BEFORE);
      await expect(shown).toHaveCount(0);
      // The key card (the one of Stats) keeps an answer off a hidden page too, and shows it at
      // the next tap with no request.
      const keyCardShow = card.getByTestId("lab-key-show");
      const asked = keyAnswer();
      await pageHidden(page, true);
      await keyCardShow.click();
      expect((await asked).status()).toBe(200);
      await expect(keyCardShow).toBeEnabled();
      await expect(shown).toHaveCount(0);
      await pageHidden(page, false);
      expect(await game.showLabKey(card)).toEqual(words);
      expect(calls).toEqual(["lab-key", "lab-key", "lab-key"]);
      // Closing the card hides them: whoever opens it next has to tap again.
      await game.closeSheet(card);
      await pill.click();
      await expect(card).toBeVisible();
      await expect(shown).toHaveCount(0);
      await expect(card.getByTestId("lab-key-show")).toBeVisible();
      await game.closeSheet(card);
      expect(calls).toEqual(["lab-key", "lab-key", "lab-key"]);
      // What makes the pill green is this player's id, not the key.
      expect(await page.evaluate(() => localStorage.getItem("ia:saveLabs"))).toBe(JSON.stringify([a.player.id]));
    } else {
      // Under 1024 px the bar has no pill; the key is where it is today, in Stats.
      await expect(pill).toHaveCount(0);
      const stats = await game.openStats();
      words = await game.showLabKey(stats);
      await game.closeSheet(stats);
    }

    // A lab with discoveries keeps the "Open this lab here?" step, at the door too. (The welcome
    // only comes back by hand here: a wiped browser has no lab of its own.)
    await expectNotStored(page, words);
    for (const w of words) expect(JSON.stringify(ga), "analytics gets no lab key word").not.toMatch(new RegExp(`\\b${w}\\b`));
    await page.evaluate(() => localStorage.removeItem("ia:onboarded"));
    await game.reload();
    await expect(game.onboarding.getByTestId("save-door")).toBeVisible();
    const own = await game.openLabKeyEntry(game.onboarding);
    await game.fillLabKey(words);
    await tap(own.getByTestId("lab-key-open"), touch);
    const confirm = page.getByTestId("transfer-confirm");
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("Open this lab here?");
    await game.entranceDone(confirm);
    await tap(page.getByTestId("transfer-cancel"), touch);
    await expect(confirm).toBeHidden();
    await tap(own.getByRole("button", { name: "Cancel" }), touch);
    await expect(game.labKeyEntry).toBeHidden();
    expect(calls).not.toContain("redeem-key");

    // (b) Another sitting: a wiped browser on the same kind of computer. The door, the four
    // words, and the lab opens at once: this browser's own lab has nothing in it to lose.
    const b = await freshBrowser(browser, { ...contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL }, game);
    try {
      await forgetful(b.page, "treatment", { forgets: "creation" });
      const bBoot = await b.game.open();
      expect(bBoot.player.id).not.toBe(a.player.id);
      await expect(b.game.onboarding.getByTestId("save-notice")).toHaveText(NOTICE);
      const entry = await b.game.openLabKeyEntry(b.game.onboarding);
      await b.game.fillLabKey(words);
      const reboot = b.game.waitForBootstrap();
      const redeem = b.page.waitForResponse((r) => r.url().endsWith("/api/player") && r.request().postDataJSON()?.action === "redeem-key");
      const open = entry.getByTestId("lab-key-open");
      await expect(open).toBeEnabled();
      await tap(open, touch);
      expect((await redeem).status()).toBe(200);
      await expect(b.page.getByTestId("transfer-confirm")).toHaveCount(0);
      const switched = await reboot;
      await b.game.waitReady();
      expect(switched.player.id).toBe(a.player.id);
      expect(switched.saveLab).toEqual({ arm: "treatment" });
      expect(switched.library.map((e) => e.name)).toContain("Steam");

      // Welcome back, with the size of the lab and none of the words.
      const welcome = b.page.getByTestId("save-welcome");
      await expect(welcome).toHaveText(`Welcome back! Your lab is here: ${switched.library.length} elements.`);
      expect(switched.library).toHaveLength(6);
      await snapshot(b.page, testInfo, "welcome-back");
      for (const w of words) await expect(welcome).not.toContainText(w);
      expect(new URL(b.page.url()).search + new URL(b.page.url()).hash).toBe("");
      await expectNotStored(b.page, words);
      expect(await b.page.evaluate(() => localStorage.getItem("ia:saveLabs"))).toBe(JSON.stringify([a.player.id]));
      await expect(b.game.onboarding).toBeHidden();
      await b.game.expectNoDialogs();
      await b.game.expectLibraryCount(6);

      // A lab its key opened here is saved here: the pill is green from the start.
      const bPill = b.page.getByTestId("save-pill");
      if (wide) {
        await expect(bPill).toHaveText("Saved");
        await expect(bPill).toHaveAttribute("data-saved", "");
        expect(await pillColor(b.page)).toBe(await tokenColor(b.page, "--success"));
      } else {
        await expect(bPill).toHaveCount(0);
      }
      // One welcome: a reload of the same lab has none.
      await b.game.reload();
      await b.page.waitForTimeout(800); // a late toast would show up by now
      await expect(welcome).toHaveCount(0);
      expect(b.errors, "uncaught errors on the fresh browser").toEqual([]);
    } finally {
      await b.context.close();
    }
  });

  // The goal tip: the 25 goal of a lab that is not saved says so and offers the Save card. On a
  // phone or a tablet this toast is the way into the card, so its three steps run here on every
  // device. Once the lab is saved, the 50 goal is today's.
  test("treatment: the 25 goal toast offers the Save card; a saved lab gets today's 50 goal", async ({ page, game, fx, snap, viewport }) => {
    const touch = game.device.touch;
    const [first, second] = plainRecipes(fx) as [Recipe, Recipe];
    let mine = 24;
    await forgetful(page, "treatment", {
      patch: (body) => {
        body.stats = { ...body.stats, mine };
      },
    });
    const calls = playerCalls(page);
    await game.open();
    await tap(game.onboarding.getByRole("button", { name: "Start a new lab" }), touch);
    await expect(game.onboarding).toBeHidden();
    await game.expectNoDialogs();

    // One more element: the 25 goal, with the tip and its one button.
    await game.combineByTap(first.ingredients);
    const goal = game.toast("milestone");
    await expect(goal.getByTestId("milestone-toast")).toHaveAttribute("data-rung", "25");
    await expect(goal.getByTestId("milestone-tip")).toHaveText(GOAL_TIP);
    await expect(goal.getByRole("button")).toHaveText(["Save my lab"]);
    await snap("goal-tip");
    await tap(goal.getByRole("button", { name: "Save my lab" }), touch);
    await expect(goal).toHaveCount(0);
    const card = page.getByTestId("save-card");
    await expect(card).toBeVisible();
    await game.entranceDone(card);
    await expect(card.getByRole("heading", { name: "Save your lab" })).toBeVisible();
    await expect(card).toContainText(SAVE_INTRO);

    // Show, write down, type back: saved.
    const show = card.getByRole("button", { name: "Show my lab key" });
    const wrote = card.getByRole("button", { name: "I wrote them down" });
    const save = card.getByRole("button", { name: "Save my lab" });
    await tap(show, touch);
    const shown = card.getByTestId("lab-key-word");
    await expect(shown).toHaveCount(4);
    const words = (await shown.allTextContents()).map((w) => w.trim());
    await expect(card).toContainText(WRITE_DOWN);
    await expect(shown.last()).toBeInViewport({ ratio: 1 });
    await snap("card-words");
    const before = (await card.boundingBox())!;
    await tap(wrote, touch);
    await expect(card.getByRole("heading", { name: "Now type them" })).toBeVisible();
    await expect(shown).toHaveCount(0);

    // While the boxes are up, a touch screen has the card at the top, where the key entry card
    // sits: lower down, the on-screen keyboard would cover the boxes and "Save my lab". With a
    // mouse the card is where it was.
    const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
    expect(coarse, "a touch project has a coarse pointer").toBe(touch);
    await expect(card).toHaveAttribute("data-typing", "");
    await game.entranceDone(card);
    const place = (await card.boundingBox())!;
    if (coarse) {
      expect(Math.abs(place.y - 12), "12px under the top of the screen").toBeLessThanOrEqual(0.5);
      expect(place.x, "a margin on the left").toBeGreaterThanOrEqual(15.5);
      expect(Math.abs(place.x + place.width / 2 - viewport!.width / 2), "centred").toBeLessThanOrEqual(0.5);
      await expect(save).toBeInViewport({ ratio: 1 });
    } else {
      expect(Math.abs(place.x - before.x), "the card has not moved sideways").toBeLessThanOrEqual(0.5);
      expect(Math.abs(place.y + place.height / 2 - viewport!.height / 2), "the card is still centred").toBeLessThanOrEqual(1);
    }

    // A word typed wrong, one that is not on the word list, can still be sent: "Not quite", and
    // the way back to the words. (The boxes mark it; they do not hold the button back.)
    const boxes = card.getByTestId("lab-key-box");
    const wrongWord = misspelt(words[1]!);
    await expect(save).toBeDisabled();
    for (const [i, word] of [words[0]!, wrongWord, words[2]!, words[3]!].entries()) {
      await boxes.nth(i).fill(word);
      await expect(boxes.nth(i)).toHaveValue(word);
    }
    await expect(boxes.nth(1)).toHaveAttribute("data-state", "unknown");
    await expect(save).toBeEnabled();
    await tap(save, touch);
    await expect(card.getByTestId("save-outcome")).toHaveText(NOT_QUITE);
    await expect(card).not.toHaveAttribute("data-typing");
    await tap(show, touch);
    await expect(shown).toHaveText(words);
    await tap(wrote, touch);
    await expect(boxes.first()).toHaveValue("");

    await typeKey(card, words);
    await snap("card-type");
    await tap(save, touch);
    await expect(card.getByTestId("save-outcome")).toHaveText(SAVED_NOW);
    await tap(card.getByRole("button", { name: "Done" }), touch);
    await expect(card).toBeHidden();
    await game.expectNoDialogs();
    expect(calls).toEqual(["lab-key"]);
    await expectNotStored(page, words);

    // Saved: the 50 goal carries today's lab key tip and "See my key", which opens Stats.
    mine = 49;
    await game.reload();
    await game.combineByTap(second.ingredients);
    await expect(goal.getByTestId("milestone-toast")).toHaveAttribute("data-rung", "50");
    await expect(goal.getByTestId("milestone-tip")).toHaveText(LAB_KEY_TIP);
    await expect(goal.getByRole("button")).toHaveText(["See my key"]);
    await tap(goal.getByRole("button", { name: "See my key" }), touch);
    await expect(game.statsSheet).toBeVisible();
    await expect(card).toBeHidden();
  });

  // (c) The same flagged computer in the control arm: the flag is kept, and nothing shows.
  test("control: the welcome sheet, the key entry, the top bar and the goal toast are today's", async ({ page, game, fx }) => {
    const touch = game.device.touch;
    let mine: number | null = null;
    await forgetful(page, "control", {
      patch: (body) => {
        if (mine !== null) body.stats = { ...body.stats, mine };
      },
    });
    const ga = await recordAnalytics(page);
    const boot = await game.open();
    expect(boot.saveLab).toEqual({ arm: "control", forgets: true });
    await expect(game.onboarding).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("ia:saveForgets"))).toBe("1");

    // Today's welcome: no notice, "Start mixing", and the small link (one of its two is visible).
    await expect(page.getByTestId("save-door")).toHaveCount(0);
    await expect(game.onboarding).not.toContainText("This computer may forget");
    await expect(page.getByRole("button", { name: "Start a new lab" })).toHaveCount(0);
    await expect(page.getByTestId("onboarding-dismiss")).toHaveText("Start mixing");
    await expect(game.onboarding.getByTestId("lab-key-link")).toHaveCount(2);
    await expect(game.onboarding.getByTestId("lab-key-link").filter({ visible: true })).toHaveCount(1);
    await game.dismissOnboarding();

    // Today's top bar: no pill at any width, the same controls in the same order.
    await expect(page.getByTestId("save-pill")).toHaveCount(0);
    expect((await barControls(page)).filter((c) => c !== "school-chip")).toEqual(["Infinite Alchemy: about and how to play", "challenge-chip", "stats-chip", "menu-button"]);

    // Today's key entry: a right key gets the "Open this lab here?" step even with nothing here.
    const stats = await game.openStats();
    const words = await game.showLabKey(stats);
    await game.closeSheet(stats);
    await page.evaluate(() => localStorage.removeItem("ia:onboarded"));
    await game.reload();
    await expect(page.getByTestId("save-door")).toHaveCount(0);
    const entry = await game.openLabKeyEntry(game.onboarding);
    await game.fillLabKey(words);
    await tap(entry.getByTestId("lab-key-open"), touch);
    const confirm = page.getByTestId("transfer-confirm");
    await expect(confirm).toBeVisible();
    await game.entranceDone(confirm);
    await tap(page.getByTestId("transfer-cancel"), touch);
    await expect(confirm).toBeHidden();
    await tap(entry.getByRole("button", { name: "Cancel" }), touch);
    await game.dismissOnboarding();
    await expect(page.getByTestId("save-welcome")).toHaveCount(0);

    // Today's 25 goal: the goal alone, with no tip and no button.
    mine = 24;
    await game.reload();
    await game.combineByTap(plainRecipes(fx)[0]!.ingredients);
    const goal = game.toast("milestone");
    await expect(goal.getByTestId("milestone-toast")).toHaveAttribute("data-rung", "25");
    await expect(goal.getByTestId("milestone-tip")).toHaveCount(0);
    await expect(goal.getByRole("button")).toHaveCount(0);
    await expect(goal).not.toContainText("forget");
    // Nothing of the experiment was counted either.
    expect(saveEvents(ga)).toEqual([]);
    expect(ga.some((c) => c[0] === "event" && c[1] === "onboarding"), "the recorder is in place").toBe(true);
  });

  // (d) The bar at its fullest: the school chip with its word, a two-digit streak, a four-figure
  // library with firsts, and the pill. On a phone or a tablet the pill is not there at all.
  test("the pill shows from 1024 px only, and the bar holds it beside the school chip @layout", async ({ page, game, viewport, snap }) => {
    await forgetful(page, "treatment", {
      patch: (body) => {
        body.school = { players: 14 };
        body.stats = { ...body.stats, mine: 1234, firsts: 12, streak: { current: 12, best: 12 } };
      },
    });
    await game.open();
    await expect(game.onboarding).toBeVisible();
    await game.entranceDone(game.onboarding);
    if (viewport!.width >= PILL_FROM) {
      // The door at 200% zoom on a school Chromebook (1366x768 leaves 683x384): the notice wraps
      // inside the sheet with nothing cut off, and both buttons are on the first screen.
      await page.setViewportSize({ width: 683, height: 384 });
      const notice = game.onboarding.getByTestId("save-notice");
      await expect(notice).toBeInViewport({ ratio: 1 });
      expect(await notice.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight), "the notice shows all of its text").toBe(true);
      await expect(game.onboarding.getByRole("button", { name: "Have a lab key?" })).toBeInViewport({ ratio: 1 });
      await expect(game.onboarding.getByRole("button", { name: "Start a new lab" })).toBeInViewport({ ratio: 1 });
      await snap("door-zoom-200");
      await page.setViewportSize(viewport!);
    }
    await tap(game.onboarding.getByRole("button", { name: "Start a new lab" }), game.device.touch);
    await expect(game.onboarding).toBeHidden();
    await game.expectNoDialogs();
    await expect(page.getByTestId("school-chip")).toBeVisible();
    await expect(page.getByTestId("library-count")).toHaveText("1,234");
    await page.evaluate(async () => void (await document.fonts.ready)); // measured in the game's own font
    const pill = page.getByTestId("save-pill");
    const TODAY = ["Infinite Alchemy: about and how to play", "school-chip", "challenge-chip", "stats-chip", "menu-button"];

    /** Every control of the bar on one line, left to right without overlap, inside a bar that does not scroll. */
    const expectBarFits = async (controls: string[], label: string) => {
      expect(await barControls(page), `the bar's controls (${label})`).toEqual(controls);
      const m = await page.locator("header.topbar").evaluate((bar) => ({
        bar: bar.getBoundingClientRect().toJSON() as DOMRect,
        scroll: bar.scrollWidth - bar.clientWidth,
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        boxes: [...bar.querySelectorAll("button")].map((b) => b.getBoundingClientRect().toJSON() as DOMRect),
      }));
      expect.soft(m.scroll, `the bar does not overflow (${label})`).toBeLessThanOrEqual(0);
      expect.soft(m.page, `no sideways page scroll (${label})`).toBeLessThanOrEqual(0);
      let edge = m.bar.left;
      for (const [i, box] of m.boxes.entries()) {
        const name = `${controls[i]} (${label})`;
        expect.soft(box.width, `${name} is rendered`).toBeGreaterThan(0);
        expect.soft(box.left, `${name} starts after the control before it`).toBeGreaterThanOrEqual(edge - 0.5);
        expect.soft(box.top, `${name} is on the bar's one line`).toBeGreaterThanOrEqual(m.bar.top - 0.5);
        expect.soft(box.bottom, `${name} is on the bar's one line`).toBeLessThanOrEqual(m.bar.bottom + 0.5);
        edge = box.right;
      }
      expect.soft(edge, `settings ends inside the bar (${label})`).toBeLessThanOrEqual(m.bar.right + 0.5);
    };

    if (viewport!.width < PILL_FROM) {
      await expect(pill).toHaveCount(0);
      await expectBarFits(TODAY, `${viewport!.width}px`);
      await snap("no-pill");
      return;
    }
    for (const width of [1024, 1280, 1366]) {
      await page.setViewportSize({ width, height: 768 });
      await expect(pill).toBeVisible();
      await expect(pill).toHaveText("Not saved");
      await expect(page.getByTestId("school-chip")).toContainText("at school");
      const box = (await pill.boundingBox())!;
      expect.soft(box.height, "the pill has its neighbours' 44px box").toBeGreaterThanOrEqual(44);
      await expectBarFits([TODAY[0]!, "save-pill", ...TODAY.slice(1)], `${width}px`);
      await snap(`bar-${width}`);
    }
    // One pixel narrower and the bar is today's again.
    await page.setViewportSize({ width: PILL_FROM - 1, height: 768 });
    await expect(pill).toHaveCount(0);
    await expectBarFits(TODAY, `${PILL_FROM - 1}px`);
  });
});
