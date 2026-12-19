// (13) The Night Jar: a jar at the top right of the workbench for the treatment arm, from 25
// elements. The child leaves one of their own elements in it, one new element comes out at once,
// and on any later local day the jar gives three more. The control arm's workbench is today's.
//
// The arm is a digit of the player's random id (NIGHT_JAR in server/game/arm.ts), so each test
// opens fresh browsers until one is in the arm it needs (labInArm). A library of 25 is made
// through the API with the page's cookies (combineAll): the known recipes answer at once and no
// tile is dragged for them. What a jar gives depends on which elements are painted when it is
// asked, and other specs paint art as they run, so the tests read the names from the server's
// answers instead of expecting any. The seed paints eight results that pair Time with other
// elements (fixtures.json `jar`); this spec combines none of those pairs.
//
// A jar opens on a later local day than the one it was planted on, and the server takes a
// client's day only while it is "today" somewhere on Earth. So the two days are today and
// tomorrow where tomorrow has begun somewhere, else yesterday and today (twoDays), and the
// browser's clock is set to the one that is not today (Playwright's page.clock; timers run on).
// Google Analytics is not loaded on localhost: a recording gtag stands in for it.
//
// Three more tests put the jar on the page by rewriting the bootstrap answer, so they need no
// player in the arm and ask the server nothing about the jar: the layout guard, the jar on a
// computer that forgets its lab ("Not saved"), and the ready toast in a tab that stays open.
import fs from "node:fs";
import type { Browser, BrowserContext, BrowserContextOptions, Page, Response, TestInfo } from "@playwright/test";
import { API_HEADER, type BootstrapResponse, type CombineResponse, type JarState, type PlayerResponse } from "../src/shared/api.ts";
import { addDays, isPlausibleClientDay, localDay } from "../src/shared/dates.ts";
import { JAR_GROWS, JAR_MIN_LIBRARY } from "../src/shared/jar.ts";
import { FIXTURES_PATH } from "./support/env.ts";
import type { Fixtures, Recipe } from "./support/fixtures.ts";
import { Game, type Device } from "./support/game.ts";
import { center, drag, tap, type Point } from "./support/gestures.ts";
import { expect, snapshot, test } from "./support/test.ts";

const GOAL_LINE = "New in your lab: the Night Jar.";
const ABOUT = "Night Jar. Drop one of your elements in. It grows new elements while you are away, ready tomorrow.";
const READY_TOAST = "Your Night Jar is ready.";
const CLOSED = "The Night Jar is closed for now.";
const NO_ANSWER = "The Night Jar did not answer. Try again.";
const CHANGED = "The Night Jar changed. Take another look.";
/** "Not saved" (save-lab.spec.ts): the goal toast's line on a computer that forgets a lab that is not saved, and the Save card's last word. */
const SAVE_TIP = "This computer may forget your lab when you sign out.";
const SAVED_NOW = "Saved. Next time, tap 'Have a lab key?' on the first screen and type these four words.";
const EMPTY_JAR: JarState = { planted: null, setDay: null };
/** The element the seed's painted results grow from (fixtures.json `jar.planted`). */
const PLANT = "Time";
/**
 * An element nothing grows from: no recipe pairs Pottery with anything, and none pairs two of the
 * fourteen elements a 25-element lab made last (the jar's second look, server/game/jar.ts).
 */
const BARREN = "Pottery";

type Arm = "treatment" | "control";
type JarAnswer = Extract<PlayerResponse, { action: "jar-set" | "jar-open" }>;

/** A fresh browser with a new player in it, onboarding dismissed. */
interface Lab {
  context: BrowserContext;
  page: Page;
  game: Game;
  boot: BootstrapResponse;
  /** Uncaught errors of this page (the shared guard only watches the test's own page). */
  errors: string[];
  /** Every gtag call this page made, as [command, name, params]. */
  ga: unknown[][];
}

/** The arm the server puts a player in: the hex digit at index 33 of the public id, odd for treatment. */
const armOfId = (id: string): Arm => (Number.parseInt(id[33]!, 16) % 2 === 1 ? "treatment" : "control");

/**
 * The local day to plant on and the one to open on: two days in a row that the server accepts
 * as a client's "today" at this moment.
 */
function twoDays(): { plant: string; open: string } {
  const today = localDay();
  const tomorrow = addDays(today, 1);
  return isPlausibleClientDay(tomorrow) ? { plant: today, open: tomorrow } : { plant: addDays(today, -1), open: today };
}

/** Set the page's clock to noon of `day`, or leave it at the real time when `day` is today. Timers keep running. */
async function clockTo(page: Page, day: string): Promise<void> {
  await page.clock.setFixedTime(day === localDay() ? new Date() : new Date(`${day}T12:00:00`));
}

/**
 * How many fresh browsers labInArm opens before it gives up. Half of all players are in each
 * arm, so two tries are expected. A full run looks for an arm twelve times (three journeys on
 * four projects): with eight tries about one run in 22 failed with nothing wrong (twelve chances
 * of eight misses in a row, one in 256 each); with sixteen it is one run in about 5,500.
 */
const ARM_TRIES = 16;

/**
 * A new player in the wanted arm: fresh browsers (no cookie, no storage) until the bootstrap
 * answer has a jar (treatment) or none (control), ARM_TRIES at most. `day`: the local day the
 * page's clock starts on.
 */
async function labInArm(browser: Browser, opts: BrowserContextOptions, device: Device, arm: Arm, day: string): Promise<Lab> {
  const seen: string[] = [];
  for (let attempt = 1; attempt <= ARM_TRIES; attempt++) {
    const context = await browser.newContext(opts);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.stack ?? e.message));
    const ga: unknown[][] = [];
    await page.exposeFunction("__gtagCall", (json: string) => void ga.push(JSON.parse(json) as unknown[]));
    await page.addInitScript(() => {
      const w = window as Window & { gtag?: (...args: unknown[]) => void; __gtagCall?: (json: string) => void };
      w.gtag = (...args) => void w.__gtagCall?.(JSON.stringify(args));
    });
    if (day !== localDay()) await clockTo(page, day);
    const game = new Game(page, device);
    const boot = await game.open();
    const got: Arm = boot.jar ? "treatment" : "control";
    // The jar comes with the arm and with nothing else (a `jar:off` row in meta would break this).
    expect(got, `player ${boot.player.id}: bootstrap ${boot.jar ? "has" : "has no"} jar`).toBe(armOfId(boot.player.id));
    if (got === arm) {
      await game.dismissOnboarding();
      return { context, page, game, boot, errors, ga };
    }
    seen.push(boot.player.id);
    await context.close();
  }
  throw new Error(`No player in the Night Jar's ${arm} arm in ${ARM_TRIES} fresh browsers (ids ${seen.join(", ")}). Is NIGHT_JAR on, and is there no 'jar:off' row in meta?`);
}

/**
 * The seed's jar pairs (fixtures.json `jar`, which the shared loader does not carry): the painted
 * results a jar with `planted` in it can give, each with the pair that makes it.
 */
function jarFixture(): { planted: string; recipes: Recipe[] } {
  const raw = JSON.parse(fs.readFileSync(FIXTURES_PATH, "utf8")) as { jar?: { planted: string; recipes: Recipe[] } };
  if (!raw.jar || raw.jar.recipes.length < 1 + JAR_GROWS) throw new Error(`fixtures.json needs \`jar\` with at least ${1 + JAR_GROWS} recipes: run npm run db:seed-e2e`);
  return raw.jar;
}

const pairKey = (names: string[]) => [...names].sort().join(" + ");

/**
 * The first `n` known recipes, each makeable from the starters and the ones before it: `n` new
 * elements. None is a jar pair, and together they hold the second ingredient of enough jar
 * pairs for a planting and an opening.
 */
function firstRecipes(fx: Fixtures, n: number): Recipe[] {
  const jar = jarFixture();
  expect(jar.planted).toBe(PLANT);
  const jarPairs = new Set(jar.recipes.map((r) => pairKey(r.ingredients)));
  const have = new Set(fx.starters);
  const out = fx.recipes.slice(0, n);
  expect(out, `fixtures.json needs ${n} recipes`).toHaveLength(n);
  for (const r of out) {
    expect(r.ingredients.every((i) => have.has(i)), `fixtures.json recipes are in an order that can be made: ${r.ingredients.join(" + ")}`).toBe(true);
    expect(jarPairs.has(pairKey(r.ingredients)), `${r.ingredients.join(" + ")} is a jar pair: this spec must not combine it`).toBe(false);
    expect(r.ingredients, `${BARREN} must stay an element no recipe uses`).not.toContain(BARREN);
    have.add(r.result);
  }
  const growable = jar.recipes.filter((r) => r.ingredients.every((i) => have.has(i)));
  expect(growable.length, `a ${n + fx.starters.length}-element lab can grow a planting and an opening from ${PLANT}`).toBeGreaterThanOrEqual(1 + JAR_GROWS);
  expect(have.has(BARREN), `${BARREN} is in the lab`).toBe(true);
  return out;
}

/**
 * Two known recipes of two starters each whose results are not today's targets: each adds one
 * element to a new library with no celebration card. Neither is a jar pair, and neither uses
 * the element this spec plants. A goal is reached with one of them by starting the library one
 * short of it (the bootstrap answer's `stats.mine`).
 */
function starterRecipes(fx: Fixtures): [Recipe, Recipe] {
  const jarPairs = new Set(jarFixture().recipes.map((r) => pairKey(r.ingredients)));
  const targets = [fx.challenge.easy, fx.challenge.hard, fx.challenge.expert];
  const plain = fx.recipes.filter(
    (r) => r.ingredients.length === 2 && r.ingredients.every((i) => fx.starters.includes(i) && i !== PLANT) && !targets.includes(r.result) && !jarPairs.has(pairKey(r.ingredients)),
  );
  const [first, second] = [plain[0], plain.find((r) => r.result !== plain[0]?.result)];
  if (!first || !second) throw new Error("fixtures.json needs two starter recipes that are neither challenge targets nor jar pairs");
  return [first, second];
}

/** The id of every element in a bootstrap answer's library, by name. */
const idsOf = (boot: BootstrapResponse) => new Map(boot.library.map((e) => [e.name, e.id]));

/**
 * Make `recipes` through the API with the page's cookies, on local day `day`, adding each result
 * to `ids` (the player's elements by name). Recipes whose ingredients are there go out together,
 * round after round: a known recipe takes over a second on the e2e database, and twenty of them
 * one by one would be most of a test. The page does not see them until it reloads.
 */
async function combineAll(page: Page, ids: Map<string, string>, recipes: Recipe[], day: string): Promise<void> {
  let left = recipes;
  while (left.length > 0) {
    const round = left.filter((r) => r.ingredients.every((name) => ids.has(name)));
    expect(round.length, `no recipe left can be made: ${left.map((r) => r.ingredients.join(" + ")).join(", ")}`).toBeGreaterThan(0);
    left = left.filter((r) => !round.includes(r));
    const made = await Promise.all(
      round.map(async (r) => {
        const res = await page.request.post("/api/combine", {
          headers: { [API_HEADER]: "1" },
          data: { ids: r.ingredients.map((name) => ids.get(name)), clientDate: day },
        });
        const body = (await res.json()) as CombineResponse;
        expect(res.status(), `${r.ingredients.join(" + ")} failed: ${JSON.stringify(body)}`).toBe(200);
        expect(body.result.name).toBe(r.result);
        return body.result;
      }),
    );
    for (const el of made) ids.set(el.name, el.id);
  }
}

/** The next answer to a jar action (register before triggering it). */
const nextJar = (page: Page, action: JarAnswer["action"]): Promise<Response> =>
  page.waitForResponse((r) => r.url().endsWith("/api/player") && r.request().postDataJSON()?.action === action, { timeout: 30_000 });

async function jarOk(res: Response): Promise<JarAnswer> {
  const body = (await res.json()) as JarAnswer & { error?: string };
  expect(res.status(), `the jar request failed: ${JSON.stringify(body)}`).toBe(200);
  return body;
}

/** The action of every /api/player call this page makes from now on. */
function playerCalls(page: Page): string[] {
  const actions: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/player")) actions.push(r.postDataJSON()?.action);
  });
  return actions;
}

/** The `action` of every "jar" event so far, in order. Each carries that one param and no name of an element. */
function jarEvents(ga: unknown[][]): string[] {
  const events = ga.filter((c) => c[0] === "event" && c[1] === "jar");
  for (const e of events) expect(Object.keys((e[2] ?? {}) as object), "a jar event has one param").toEqual(["action"]);
  return events.map((e) => String((e[2] as { action: string }).action));
}

/**
 * The `device` of every `name` event so far (jar_shown, jar_planted): that one param, a device
 * class (src/shared/ua.ts), and no name of an element.
 */
function deviceEvents(ga: unknown[][], name: "jar_shown" | "jar_planted"): string[] {
  const events = ga.filter((c) => c[0] === "event" && c[1] === name);
  for (const e of events) expect(Object.keys((e[2] ?? {}) as object), `${name} has one param`).toEqual(["device"]);
  const devices = events.map((e) => String((e[2] as { device: string }).device));
  for (const d of devices) expect(d).toMatch(/^(bot|chromeos|android|ios|windows|mac|linux|other|unknown|ipad)$/);
  return devices;
}

const jarOf = (page: Page) => page.getByTestId("night-jar");

/**
 * Put `name` on the workbench, select its tile and tap the jar. (On a phone the search that finds
 * `name` opens the library sheet, and the jar steps aside while it is open: close it first.)
 */
async function plantByTap(lab: Lab, name: string): Promise<void> {
  const tile = await lab.game.spawnByTap(name);
  await lab.game.collapseLibrary();
  await tap(tile, lab.game.device.touch);
  await expect(tile).toHaveAttribute("data-selected", "true");
  await tap(jarOf(lab.page), lab.game.device.touch);
}

/** The jar's state, its spoken name and its caption (at every width). */
async function expectJar(page: Page, state: "empty" | "growing" | "ready", planted?: string): Promise<void> {
  const jar = jarOf(page);
  await expect(jar).toBeVisible();
  await expect(jar).toHaveAttribute("data-state", state);
  const caption = { empty: "Drop an element in", growing: "Ready tomorrow", ready: "Ready: tap to open" }[state];
  await expect(jar).toHaveAccessibleName(state === "growing" ? `Night Jar. ${planted} is growing. Ready tomorrow.` : `Night Jar. ${caption}.`);
  await expect(page.getByTestId("night-jar-caption")).toBeVisible();
  await expect(page.getByTestId("night-jar-caption")).toHaveText(caption);
}

/** No trace of the jar on the page: today's workbench. */
async function expectNoJar(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="night-jar"], [data-testid="night-jar-popover"], [data-testid="jar-ready"], .night-jar, .nj-pop')).toHaveCount(0);
  await expect(page.locator("[data-jar]")).toHaveCount(0);
}

/**
 * Wait until a press at `at` would land on a workbench tile: on a phone the top toasts reach down
 * over the first rows of the workbench while they are up or moving.
 */
async function tileUnder(page: Page, at: Point): Promise<void> {
  await expect
    .poll(() => page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-testid="canvas-tile"]'), at), { message: "a tile is under the finger", timeout: 10_000 })
    .toBe(true);
}

/** The page turns to local day `day` while it stays open: the clock moves and the tab is shown again. */
async function dayTurns(page: Page, day: string): Promise<void> {
  await clockTo(page, day);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
}

/** Boxes of the jar and of what it must keep clear of, in client pixels. */
const boxes = (page: Page) =>
  page.evaluate(() => {
    const box = (sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const drawn = r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
      return drawn ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
    };
    return {
      jar: box('[data-testid="night-jar"]'),
      canvas: box('[data-testid="canvas"]'),
      tools: box(".canvas-tools"),
      hint: box(".empty-zone"),
      tiles: [...document.querySelectorAll('[data-testid="canvas-tile"]')].map((t) => {
        const r = t.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { name: t.getAttribute("data-name"), left: r.left, top: r.top, right: r.right, bottom: r.bottom, reachable: !!hit && hit.closest('[data-testid="canvas-tile"]') === t };
      }),
      scroll: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      width: document.documentElement.clientWidth,
    };
  });

type Box = { left: number; top: number; right: number; bottom: number };
const meet = (a: Box, b: Box) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
const within = (a: Box, b: Box) => a.left >= b.left - 1 && a.top >= b.top - 1 && a.right <= b.right + 1 && a.bottom <= b.bottom + 1;

/**
 * The jar is finger-sized, on the workbench, clear of the toolbar and of the empty-workbench
 * hint, and no tile is under it, off the workbench or covered. Polled: tiles settle on springs.
 */
async function expectJarFits(page: Page, label: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const b = await boxes(page);
        if (!b.jar || !b.canvas) return ["the jar is not drawn"];
        const problems: string[] = [];
        if (Math.min(b.jar.right - b.jar.left, b.jar.bottom - b.jar.top) < 44) problems.push("the jar is under 44px");
        if (!within(b.jar, b.canvas)) problems.push("the jar is off the workbench");
        if (b.tools && meet(b.jar, b.tools)) problems.push("the jar is on the toolbar");
        if (b.hint && meet(b.jar, b.hint)) problems.push("the jar is on the hint");
        if (b.scroll > b.width) problems.push(`the page is ${b.scroll}px wide in a ${b.width}px viewport`);
        for (const t of b.tiles) {
          if (meet(t, b.jar)) problems.push(`${t.name} is under the jar`);
          if (!within(t, b.canvas)) problems.push(`${t.name} is off the workbench`);
          if (!t.reachable) problems.push(`${t.name} is covered`);
        }
        return problems;
      },
      { message: `the jar and the tiles (${label})`, timeout: 6_000 },
    )
    .toEqual([]);
}

/** The emulation of this project, for a second browser context. */
type Emulation = Pick<BrowserContextOptions, "viewport" | "userAgent" | "isMobile" | "hasTouch" | "deviceScaleFactor" | "baseURL">;

/**
 * Run a test's steps in its lab, then close the lab. A step that fails leaves a screenshot of the
 * lab's page (the shared one is only taken of the test's own page), and an uncaught error in
 * that page fails the test.
 */
async function inLab(lab: Lab, testInfo: TestInfo, steps: () => Promise<void>): Promise<void> {
  try {
    await steps();
  } catch (e) {
    await snapshot(lab.page, testInfo, "failed").catch(() => {});
    throw e;
  } finally {
    await lab.context.close();
  }
  expect(lab.errors, "uncaught errors in the lab's page").toEqual([]);
}

/**
 * Today's merge by dragging one workbench tile onto another, on a cleared workbench (a third
 * tile on the way would be gathered into the stack). Both tiles are placed by tap: a library
 * that had to be searched is a grid on a phone, where a drag out of it starts sideways or with a
 * hold, which the shared helper does not do.
 */
async function mergeOnBench(game: Game, a: string, b: string): Promise<CombineResponse> {
  await game.clearCanvas();
  const target = await game.spawnByTap(a);
  const moved = await game.spawnByTap(b);
  const combined = game.nextCombine();
  await drag(game.page, await game.settledCenter(moved), await game.settledCenter(target), game.device.touch);
  return game.expectCombineOk(await combined);
}

test.describe("night jar", () => {
  // (a) and (c): the jar's whole life in the treatment arm, on every device.
  test("treatment: the jar appears at 25, takes an element, waits a day and gives three more", async ({ browser, device, fx, contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL }, testInfo) => {
    test.slow(); // about two browsers, twenty combines, a reload and a day
    const emulation: Emulation = { viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL };
    const days = twoDays();
    const recipes = firstRecipes(fx, JAR_MIN_LIBRARY - fx.starters.length);
    const lab = await labInArm(browser, { ...contextOptions, ...emulation }, device, "treatment", days.plant);
    const { page, game, ga } = lab;
    const touch = device.touch;
    await inLab(lab, testInfo, async () => {
      expect(lab.boot.jar).toEqual(EMPTY_JAR);
      const calls = playerCalls(page);

      // 24 elements: the server has sent a jar, and the workbench is still today's.
      await combineAll(page, idsOf(lab.boot), recipes.slice(0, -1), days.plant);
      const at24 = await game.reload();
      expect(at24.library).toHaveLength(JAR_MIN_LIBRARY - 1);
      expect(at24.jar).toEqual(EMPTY_JAR);
      await expectNoJar(page);
      expect(jarEvents(ga)).toEqual([]);

      // The 25th element, made by hand: the first goal, with the jar's line, and the jar is there.
      const last = recipes.at(-1)!;
      const made = await game.combineByTap(last.ingredients);
      expect(made.result.name).toBe(last.result);
      await game.collapseLibrary();
      const goal = game.toast("milestone");
      await expect(goal.getByTestId("milestone-toast")).toHaveAttribute("data-rung", String(JAR_MIN_LIBRARY));
      await expect(goal.getByTestId("milestone-tip")).toHaveText(GOAL_LINE);
      await expect(goal.getByRole("button")).toHaveCount(0);
      await expectJar(page, "empty");
      await expect(game.canvas).toHaveAttribute("data-jar", "");
      await expectJarFits(page, "the jar appears");
      await snapshot(page, testInfo, "appears");
      await expect.poll(() => jarEvents(ga)).toEqual(["shown"]);
      // And by device: once for this page load, when the jar was drawn.
      await expect.poll(() => deviceEvents(ga, "jar_shown")).toHaveLength(1);
      expect(deviceEvents(ga, "jar_planted")).toEqual([]);

      // A tap with nothing selected: the popover, which goes with Escape. No request.
      await game.clearCanvas();
      await tap(jarOf(page), touch);
      const popover = page.getByTestId("night-jar-popover");
      await expect(popover).toHaveText(ABOUT);
      await expect(popover).toBeInViewport({ ratio: 1 });
      await expect(jarOf(page)).toHaveAttribute("aria-expanded", "true");
      await snapshot(page, testInfo, "popover");
      await page.keyboard.press("Escape");
      await expect(popover).toHaveCount(0);
      // A press on the popover itself puts it away too, and a tap on the jar brings it back.
      await tap(jarOf(page), touch);
      await expect(popover).toHaveText(ABOUT);
      await tap(popover, touch);
      await expect(popover).toHaveCount(0);
      await expect(jarOf(page)).toHaveAttribute("aria-expanded", "false");
      await tap(jarOf(page), touch);
      await expect(popover).toHaveText(ABOUT);
      await tap(jarOf(page), touch);
      await expect(popover).toHaveCount(0);
      expect(calls).toEqual([]);

      // (c) An element nothing grows from: the jar says so and stays empty.
      const refused = nextJar(page, "jar-set");
      await plantByTap(lab, BARREN);
      expect(await jarOk(await refused)).toMatchObject({ jar: EMPTY_JAR, granted: [] });
      await expect(game.toast("info").filter({ hasText: `${BARREN} will not grow. Try another element.` })).toBeVisible();
      await expectJar(page, "empty");
      await game.expectLibraryCount(JAR_MIN_LIBRARY);
      await expect(game.canvasTile(BARREN)).toHaveCount(1);

      // Planting by tap: one new element at once, and the jar is growing.
      await game.clearCanvas();
      const set = nextJar(page, "jar-set");
      await plantByTap(lab, PLANT);
      const planted = await jarOk(await set);
      expect(planted.jar).toMatchObject({ planted: { name: PLANT }, setDay: days.plant });
      expect(planted.granted).toHaveLength(1);
      const first = planted.granted[0]!;
      expect(at24.library.map((e) => e.name)).not.toContain(first.name);
      expect(first).toMatchObject({ art: "ready", first: false }); // it already had its picture: no model, no painting
      await expectJar(page, "growing", PLANT);
      await expect(game.toast("new").filter({ hasText: first.name })).toBeVisible();
      await expect(game.toast("info").filter({ hasText: `${PLANT} is growing in the Night Jar. ${JAR_GROWS} more new elements tomorrow.` })).toBeVisible();
      await game.expectLibraryCount(JAR_MIN_LIBRARY + 1);
      // Nothing is used up: the tile is still there, no longer selected, and the new element sits beside it.
      await expect(game.canvasTile(PLANT)).toHaveCount(1);
      await expect(game.canvasTile(PLANT)).toHaveAttribute("data-selected", "false");
      await expect(game.canvasTile(first.name)).toHaveCount(1);
      await expect(game.discoveryCard).toBeHidden();
      await expectJarFits(page, "growing");
      await snapshot(page, testInfo, "growing");
      expect(jarEvents(ga)).toEqual(["shown", "refused", "set"]);
      // The refused one is no planting: one jar_planted, from the same device as jar_shown.
      expect(deviceEvents(ga, "jar_planted")).toEqual(deviceEvents(ga, "jar_shown"));

      // A reload keeps it, and a tap says when it will be ready.
      const again = await game.reload();
      expect(again.jar).toMatchObject({ planted: { name: PLANT }, setDay: days.plant });
      expect(again.library.map((e) => e.name)).toContain(first.name);
      await expectJar(page, "growing", PLANT);
      await tap(jarOf(page), touch);
      await expect(popover).toHaveText(`${PLANT} is growing. Open the jar tomorrow for ${JAR_GROWS} new elements. It waits for you as long as you need.`);
      await tap(jarOf(page), touch);
      await expect(popover).toHaveCount(0);
      await expect(page.getByTestId("jar-ready")).toHaveCount(0);

      // The day turns while the tab is open: the jar is ready, with one toast.
      await dayTurns(page, days.open);
      await expectJar(page, "ready");
      const ready = page.getByTestId("jar-ready");
      await expect(ready).toContainText(READY_TOAST);
      await expect(ready.getByRole("button")).toHaveText(["Open"]);
      await snapshot(page, testInfo, "ready");

      // Opening: three new elements, one by one, and the jar is empty again.
      const opening = nextJar(page, "jar-open");
      await tap(jarOf(page), touch);
      const opened = await jarOk(await opening);
      expect(opened.jar).toEqual(EMPTY_JAR);
      expect(opened.granted).toHaveLength(JAR_GROWS);
      const names = opened.granted.map((e) => e.name);
      expect(new Set(names).size).toBe(JAR_GROWS);
      for (const e of opened.granted) {
        expect(again.library.map((x) => x.name)).not.toContain(e.name);
        expect(e).toMatchObject({ art: "ready", first: false });
        await expect(game.toast("new").filter({ hasText: e.name })).toBeVisible();
      }
      await expect(ready).toHaveCount(0);
      await expectJar(page, "empty");
      await game.expectLibraryCount(JAR_MIN_LIBRARY + 1 + JAR_GROWS);
      for (const name of names) await expect(game.canvasTile(name)).toHaveCount(1);
      await expect(game.discoveryCard).toBeHidden();
      await expectJarFits(page, "opened");
      await snapshot(page, testInfo, "opened");
      expect(jarEvents(ga).slice(-1)).toEqual(["open"]);
      // No combine or discovery was counted for what the jar gave: the one combine made by hand is all.
      expect(ga.filter((c) => c[0] === "event" && c[1] === "combine")).toHaveLength(1);
      expect(calls).toEqual(["jar-set", "jar-set", "jar-open"]);

      // And the server has it all: four more elements than the 25, and an empty jar.
      const after = await game.reload();
      expect(after.jar).toEqual(EMPTY_JAR);
      expect(after.library).toHaveLength(JAR_MIN_LIBRARY + 1 + JAR_GROWS);
      await expectJar(page, "empty");
    });
  });

  // (b) and (e): a bigger lab has the jar on load; dragging onto it plants, every other drag is
  // what it was; and when the server switches the jar off, it leaves and play goes on.
  test("treatment: a tile dragged onto the jar is planted, other drags are unchanged, and a switched-off jar leaves", async ({ browser, device, fx, contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL }, testInfo) => {
    test.slow();
    const emulation: Emulation = { viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL };
    const days = twoDays();
    const recipes = firstRecipes(fx, JAR_MIN_LIBRARY - fx.starters.length);
    const lab = await labInArm(browser, { ...contextOptions, ...emulation }, device, "treatment", days.plant);
    const { page, game } = lab;
    const touch = device.touch;
    await inLab(lab, testInfo, async () => {
      // 25 elements made elsewhere: the jar is simply there on load, with no goal toast.
      await combineAll(page, idsOf(lab.boot), recipes, days.plant);
      const at25 = await game.reload();
      expect(at25.library).toHaveLength(JAR_MIN_LIBRARY);
      await expectJar(page, "empty");
      await expect(game.toast("milestone")).toHaveCount(0);
      const calls = playerCalls(page);

      // Today's merge with the jar on the workbench: one tile dragged onto another. With a mouse,
      // the core loop from the library too: drag Water out, drag Fire onto it.
      const steam = await mergeOnBench(game, "Water", "Fire");
      expect(steam.result.name).toBe("Steam");
      expect(steam.newForPlayer).toBe(false);
      await expect(game.canvasTiles()).toHaveCount(1);
      await expectJar(page, "empty");
      if (!touch) {
        await game.clearCanvas();
        expect((await game.combineByDrag(["Earth", "Water"])).result.name).toBe("Mud");
        await expect(game.canvasTiles()).toHaveCount(1);
      }

      // The merge wins beside the jar. Earth rests just left of it; Water, held by its right
      // edge, is let go on Earth with the finger inside the jar's box (on a phone that is the
      // margin beside the round glass, over the caption's width). The two are combined, and
      // nothing is planted.
      await game.clearCanvas();
      const neighbour = await game.spawnByTap("Earth");
      const carried = await game.spawnByTap("Water");
      await game.collapseLibrary();
      const jarBox = (await jarOf(page).boundingBox())!;
      const orbBox = (await page.locator(".nj-orb").boundingBox())!;
      const level = orbBox.y + orbBox.height / 2;
      await drag(page, await game.settledCenter(neighbour), { x: jarBox.x - 14, y: level }, touch);
      await expectJarFits(page, "a tile beside the jar");
      const rests = await game.settledCenter(neighbour);
      const lifted = await game.settledCenter(carried);
      const size = (await carried.boundingBox())!.width;
      const grip = size / 2 - 6; // how far right of its centre the tile is held
      const letGo: Point = { x: jarBox.x + 4, y: level };
      expect(letGo.x, "the finger comes down inside the jar's box").toBeGreaterThan(jarBox.x);
      expect(Math.hypot(letGo.x - grip - rests.x, letGo.y - rests.y), "the tile's centre comes down on Earth").toBeLessThan(0.4 * size);
      await drag(page, { x: lifted.x + grip, y: lifted.y }, letGo, touch);
      await expect(game.canvasTile("Mud")).toHaveCount(1);
      await expect(game.canvasTile("Mud")).not.toHaveAttribute("data-pending", "true");
      await expect(game.canvasTiles()).toHaveCount(1);
      await expect(jarOf(page)).not.toHaveAttribute("data-over", "");
      await expectJar(page, "empty");
      await expectJarFits(page, "merged beside the jar");
      expect(calls).toEqual([]);

      // A tile released beside the jar is placed there, clear of the jar. Nothing is planted.
      await game.clearCanvas();
      const tile = await game.spawnByTap(PLANT);
      await game.collapseLibrary();
      const beside: Point = { x: jarBox.x - 14, y: jarBox.y + jarBox.height / 2 };
      await drag(page, await game.settledCenter(tile), beside, touch);
      await expectJarFits(page, "a tile released beside the jar");
      const rested = await game.settledCenter(tile);
      expect(Math.abs(rested.y - beside.y), "the tile stays where it was released, beside the jar").toBeLessThan(60);
      expect(rested.x).toBeLessThan(jarBox.x);
      await expectJar(page, "empty");
      expect(calls).toEqual([]);

      // The jar is its round glass: the caption under it is no place to drop, on a phone too. A
      // tile let go there is placed clear of the jar, and nothing is planted.
      await drag(page, await game.settledCenter(tile), await center(page.getByTestId("night-jar-caption")), touch);
      await expectJarFits(page, "a tile released on the jar's caption");
      await expect(jarOf(page)).not.toHaveAttribute("data-over", "");
      await expectJar(page, "empty");
      await expect(page.getByTestId("night-jar-popover")).toHaveCount(0);
      expect(calls).toEqual([]);

      // Released over the jar: it springs back to where it was, and its element is planted.
      const from = await game.settledCenter(tile);
      const set = nextJar(page, "jar-set");
      await drag(page, from, await center(page.locator(".nj-orb")), touch);
      const planted = await jarOk(await set);
      expect(planted.jar).toMatchObject({ planted: { name: PLANT }, setDay: days.plant });
      expect(planted.granted).toHaveLength(1);
      await expectJar(page, "growing", PLANT);
      await expect(game.canvasTile(PLANT)).toHaveCount(1);
      const back = await game.settledCenter(tile);
      expect(Math.hypot(back.x - from.x, back.y - from.y), "the tile sprang back").toBeLessThan(3);
      await expect(jarOf(page)).not.toHaveAttribute("data-over", "");
      await expect(game.canvasTile(planted.granted[0]!.name)).toHaveCount(1);
      await snapshot(page, testInfo, "dragged-in");

      // A drag onto a growing jar plants nothing: the tile springs back and the jar says when it is ready.
      // (On a phone the two toasts of the planting reach down to the tile for a moment.)
      await tileUnder(page, back);
      await drag(page, back, await center(page.locator(".nj-orb")), touch);
      await expect(page.getByTestId("night-jar-popover")).toContainText(`${PLANT} is growing.`);
      const still = await game.settledCenter(tile);
      expect(Math.hypot(still.x - from.x, still.y - from.y)).toBeLessThan(3);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("night-jar-popover")).toHaveCount(0);
      expect(calls).toEqual(["jar-set"]);

      // The next day, on load: ready, with its toast.
      await clockTo(page, days.open);
      const next = await game.reload();
      expect(next.jar).toMatchObject({ planted: { name: PLANT }, setDay: days.plant });
      await expectJar(page, "ready");
      const ready = page.getByTestId("jar-ready");
      await expect(ready).toContainText(READY_TOAST);

      // (e) The jar is switched off on the server: its actions answer 404. It leaves, and play goes on.
      await page.route("**/api/player", async (route) => {
        const action = route.request().postDataJSON()?.action as string | undefined;
        if (!action?.startsWith("jar-")) return route.fallback();
        await route.fulfill({ status: 404, json: { error: "not_found", message: "There is no Night Jar in this lab." } });
      });
      const refused = nextJar(page, "jar-open");
      await tap(ready.getByRole("button", { name: "Open" }), touch);
      expect((await refused).status()).toBe(404);
      await expect(game.toast("info").filter({ hasText: CLOSED })).toBeVisible();
      await expectNoJar(page);
      await game.expectLibraryCount(JAR_MIN_LIBRARY + 1);
      await game.clearCanvas();
      // (A pair this page has not combined yet: one it has is answered from its own recipe cache.)
      const energy = await game.combineByTap(["Air", "Fire"]);
      expect(energy.result.name).toBe("Energy");
      await expect(game.canvasTile("Energy")).toHaveCount(1);
      await game.collapseLibrary();
      await expectNoJar(page);
      await snapshot(page, testInfo, "switched-off");

      // Hidden for the session only: with the jar on again, a reload has it back, still ready.
      await page.unroute("**/api/player");
      await game.reload();
      await expectJar(page, "ready");

      // The reply to the opening is lost on its way back: the server has opened the jar and given
      // its three, and the page only knows that no answer came. The jar on screen stays ready.
      const lost: JarAnswer[] = [];
      await page.route("**/api/player", async (route) => {
        if (route.request().postDataJSON()?.action !== "jar-open") return route.fallback();
        const response = await route.fetch();
        expect(response.status(), "the server opens the jar").toBe(200);
        lost.push((await response.json()) as JarAnswer);
        await route.abort("failed");
      });
      await tap(page.getByTestId("jar-ready").getByRole("button", { name: "Open" }), touch);
      await expect(game.toast("error").filter({ hasText: NO_ANSWER })).toBeVisible();
      await page.unroute("**/api/player");
      expect(lost).toHaveLength(1);
      const opened = lost[0]!;
      expect(opened.jar).toEqual(EMPTY_JAR);
      expect(opened.granted).toHaveLength(JAR_GROWS);
      for (const e of opened.granted) expect(next.library.map((x) => x.name)).not.toContain(e.name);
      await expectJar(page, "ready");
      await game.expectLibraryCount(JAR_MIN_LIBRARY + 1);
      for (const e of opened.granted) await expect(game.canvasTile(e.name)).toHaveCount(0);

      // The child taps the jar again. The server's jar is empty, so it refuses (400); the page asks
      // for its state again, and the three it missed arrive as they would have: a toast and a tile
      // each, and the jar is empty.
      const again = nextJar(page, "jar-open");
      const resync = game.waitForBootstrap();
      await tap(jarOf(page), touch);
      expect((await again).status()).toBe(400);
      await expect(game.toast("error").filter({ hasText: CHANGED })).toBeVisible();
      expect((await resync).jar).toEqual(EMPTY_JAR);
      for (const e of opened.granted) await expect(game.toast("new").filter({ hasText: e.name })).toBeVisible();
      await expectJar(page, "empty");
      await game.expectLibraryCount(JAR_MIN_LIBRARY + 1 + JAR_GROWS);
      for (const e of opened.granted) await expect(game.canvasTile(e.name)).toHaveCount(1);
      await expect(game.discoveryCard).toBeHidden();
      // (On a phone the toasts hang over the first rows of the workbench, and on a page loaded
      // under a fixed clock they are slow to leave: wait for them before looking at the tiles.)
      await expect(game.toasts).toHaveCount(0, { timeout: 25_000 });
      await expectJarFits(page, "the lost three arrived");
      // Once: a later load brings them as plain library elements, with no toast.
      await game.reload();
      await expectJar(page, "empty");
      await game.expectLibraryCount(JAR_MIN_LIBRARY + 1 + JAR_GROWS);
      await expect(game.toast("new")).toHaveCount(0);

      // With a mouse, a tile dragged straight out of the library onto the jar is planted too,
      // and no tile is left on the workbench for it.
      if (!touch) {
        await game.clearCanvas();
        const again = nextJar(page, "jar-set");
        await drag(page, await center(await game.findInLibrary(PLANT)), await center(page.locator(".nj-orb")), touch);
        const replanted = await jarOk(await again);
        expect(replanted.jar).toMatchObject({ planted: { name: PLANT }, setDay: days.open });
        expect(replanted.granted).toHaveLength(1);
        await expectJar(page, "growing", PLANT);
        await expect(game.canvasTile(PLANT)).toHaveCount(0);
        await expect(game.canvasTile(replanted.granted[0]!.name)).toHaveCount(1);
        // Out of the library onto the jar's caption: the tile is placed, clear of the jar.
        await drag(page, await center(await game.findInLibrary("Water")), await center(page.getByTestId("night-jar-caption")), touch);
        await expect(game.canvasTile("Water")).toHaveCount(1);
        await expectJarFits(page, "a library tile released on the jar's caption");
        await expect(page.getByTestId("night-jar-popover")).toHaveCount(0);
      }
    });
  });

  // (d) The control arm: no jar at any size, and the server has none for it.
  test("control: no jar at 24, at 25 or after, and the goal toast is today's", async ({ browser, device, fx, contextOptions, viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL }, testInfo) => {
    test.slow();
    const emulation: Emulation = { viewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL };
    const day = localDay();
    const recipes = firstRecipes(fx, JAR_MIN_LIBRARY - fx.starters.length + 1);
    const lab = await labInArm(browser, { ...contextOptions, ...emulation }, device, "control", day);
    const { page, game, ga } = lab;
    await inLab(lab, testInfo, async () => {
      expect(lab.boot).not.toHaveProperty("jar");
      const ids = idsOf(lab.boot);
      await combineAll(page, ids, recipes.slice(0, -2), day);
      const at24 = await game.reload();
      expect(at24.library).toHaveLength(JAR_MIN_LIBRARY - 1);
      expect(at24).not.toHaveProperty("jar");
      await expectNoJar(page);

      // The 25th element: today's goal toast, with no line about a jar, and today's workbench.
      const last = recipes.at(-2)!;
      const made = await game.combineByTap(last.ingredients);
      ids.set(made.result.name, made.result.id);
      const goal = game.toast("milestone");
      await expect(goal.getByTestId("milestone-toast")).toHaveAttribute("data-rung", String(JAR_MIN_LIBRARY));
      await expect(goal).not.toContainText("Night Jar");
      await expect(goal.getByTestId("milestone-tip")).toHaveCount(0);
      await game.expectLibraryCount(JAR_MIN_LIBRARY);
      await game.collapseLibrary();
      await expectNoJar(page);
      for (const id of ["canvas-undo", "canvas-tidy", "canvas-clear"]) await expect(page.getByTestId(id)).toBeVisible();
      await snapshot(page, testInfo, "at-25");

      // The server has no jar for this player: both actions answer 404.
      for (const data of [
        { action: "jar-set", id: ids.get(PLANT), clientDate: day },
        { action: "jar-open", clientDate: day },
      ]) {
        const res = await page.request.post("/api/player", { headers: { [API_HEADER]: "1" }, data });
        expect(res.status(), `${data.action} for the control arm`).toBe(404);
        expect(await res.json()).toMatchObject({ error: "not_found" });
      }

      // A bigger lab, on load: still none.
      await combineAll(page, ids, recipes.slice(-1), day);
      const at26 = await game.reload();
      expect(at26.library).toHaveLength(JAR_MIN_LIBRARY + 1);
      expect(at26).not.toHaveProperty("jar");
      await expectNoJar(page);
      // A drag is what it always was.
      const steam = await mergeOnBench(game, "Water", "Fire");
      expect(steam.result.name).toBe("Steam");
      await expect(game.canvasTiles()).toHaveCount(1);
      expect(jarEvents(ga)).toEqual([]);
    });
  });
});

// (f) The layout guard with the jar showing, at a phone's width and on its side. A phone has the
// jar's two caption lines as a computer does, and its whole box is the button. The jar is put
// on the page by the bootstrap answer alone (a jar, and a library count of 30), so this runs on
// real WebKit too and needs no player in the arm: nothing here asks the server about the jar.
test("layout: the jar fits a 360px phone and its turned workbench, clear of the hint, the toolbar and every tile @layout", async ({ page, game, device, snap }) => {
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response }); // the proof-of-work round trip
    const body = (await response.json()) as BootstrapResponse;
    body.jar = EMPTY_JAR;
    body.stats = { ...body.stats, mine: 30 };
    await route.fulfill({ response, json: body });
  });
  await page.setViewportSize({ width: 360, height: 740 });
  await game.startFresh();

  // An empty workbench: the jar above the hint, a real button with a spoken name and its caption,
  // "Night Jar" and "Drop an element in", whole and on the screen.
  const jar = jarOf(page);
  await expect(jar).toBeVisible();
  await expect(jar).toHaveAccessibleName("Night Jar. Drop an element in.");
  expect(await jar.evaluate((el) => el.tagName)).toBe("BUTTON");
  const caption = page.getByTestId("night-jar-caption");
  await expect(caption).toBeVisible();
  await expect(caption).toHaveText("Drop an element in");
  await expect(jar.locator(".nj-title")).toHaveText("Night Jar");
  await expect(jar.locator(".nj-caption")).toBeInViewport({ ratio: 1 });
  for (const line of [jar.locator(".nj-title"), caption]) {
    // Each line fits its box: nothing is cut off or runs past the jar.
    const fits = await line.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const box = el.closest(".night-jar")!.getBoundingClientRect();
      return r.left >= box.left - 0.5 && r.right <= box.right + 0.5;
    });
    expect(fits, `"${await line.textContent()}" fits the jar's box`).toBe(true);
  }
  // A comfortable tap: the whole box is the button, well over 44px each way.
  const tapBox = (await jar.boundingBox())!;
  expect(tapBox.width).toBeGreaterThanOrEqual(100);
  expect(tapBox.height).toBeGreaterThanOrEqual(90);
  await expect(page.locator(".empty-zone")).toBeVisible();
  await expectJarFits(page, "360x740, empty");
  await snap("caption");
  await tap(jar, device.touch);
  const popover = page.getByTestId("night-jar-popover");
  await expect(popover).toHaveText(ABOUT);
  await expect(popover).toBeInViewport({ ratio: 1 });
  await snap("popover");
  await page.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  // A press on the popover itself closes it too.
  await tap(jar, device.touch);
  await expect(popover).toHaveText(ABOUT);
  await tap(popover, device.touch);
  await expect(popover).toHaveCount(0);

  // The library sheet open over the workbench: the toolbar rises to stay above it, and the jar
  // steps aside until the sheet closes.
  await tap(page.getByRole("button", { name: "Expand library" }), device.touch);
  await expect(jar).toBeHidden();
  await game.collapseLibrary();
  await expect(jar).toBeVisible();
  await expectJarFits(page, "360x740, the library closed again");

  // Seven tiles, as layout.spec.ts places them, then Tidy: its rows go around the jar.
  for (const name of ["Earth", "Water", "Air", "Fire", "Time", "Water", "Fire"]) await game.spawnByTap(name);
  await expectJarFits(page, "360x740, seven tiles");
  await tap(page.getByTestId("canvas-tidy"), device.touch);
  await expectJarFits(page, "360x740, tidied");
  await expect(game.canvasTiles()).toHaveCount(7);
  await snap("tidied");

  // On its side: the rail layout, where the jar has its caption too. Then back.
  await page.setViewportSize({ width: 740, height: 360 });
  await expectJarFits(page, "740x360");
  await expect(page.getByTestId("night-jar-caption")).toBeVisible();
  await expect(page.getByTestId("night-jar-caption")).toHaveText("Drop an element in");
  await expect(game.canvasTiles()).toHaveCount(7);
  await snap("turned");
  await tap(page.getByTestId("canvas-clear"), device.touch);
  await expect(game.canvasTiles()).toHaveCount(0);
  await expect(page.locator(".empty-zone")).toBeVisible();
  await expectJarFits(page, "740x360, empty");

  await page.setViewportSize({ width: 360, height: 740 });
  await expectJarFits(page, "360x740 again");
});

// (g) The jar and "Not saved" together. On a computer that forgets its player the jar's promise
// ("3 more new elements tomorrow") would be broken when the child signs out, so there is no jar
// there, and no word of it, in either "Not saved" arm, until the lab is saved on that browser.
// Both are put on the page by the bootstrap answer (a jar, a library count and `saveLab`), so this
// needs no player in either arm and asks the server nothing about the jar. The Save card is the
// real one (save-lab.spec.ts walks all of it).
test("a computer that forgets its lab has no jar, and no word of it, until the lab is saved there", async ({ page, game, fx, device, snap }) => {
  const touch = device.touch;
  const sent: { arm: "control" | "treatment"; mine: number } = { arm: "control", mine: JAR_MIN_LIBRARY - 1 };
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response }); // the proof-of-work round trip
    const body = (await response.json()) as BootstrapResponse;
    body.jar = EMPTY_JAR;
    body.stats = { ...body.stats, mine: sent.mine };
    body.saveLab = { arm: sent.arm, forgets: true };
    await route.fulfill({ response, json: body });
  });
  const [first, second] = starterRecipes(fx);
  const goal = game.toast("milestone");

  // The control arm of "Not saved": the browser keeps the flag, and nothing of "Not saved" shows.
  // The 25th element: today's goal toast, with no line about a jar, and no jar.
  await game.startFresh();
  expect(await page.evaluate(() => localStorage.getItem("ia:saveForgets"))).toBe("1");
  await game.combineByTap(first.ingredients);
  await game.collapseLibrary();
  await expect(goal.getByTestId("milestone-toast")).toHaveAttribute("data-rung", String(JAR_MIN_LIBRARY));
  await expect(goal.getByTestId("milestone-tip")).toHaveCount(0);
  await expect(goal).not.toContainText("Night Jar");
  await expectNoJar(page);
  // A bigger lab, on load: still none.
  sent.mine = 30;
  await game.reload();
  await expectNoJar(page);

  // The treatment arm: the 25 goal toast has the save tip, not the jar's line, and still no jar.
  sent.arm = "treatment";
  sent.mine = JAR_MIN_LIBRARY - 1;
  await game.reload();
  await game.clearCanvas();
  await game.combineByTap(second.ingredients);
  await game.collapseLibrary();
  await expect(goal.getByTestId("milestone-toast")).toHaveAttribute("data-rung", String(JAR_MIN_LIBRARY));
  await expect(goal.getByTestId("milestone-tip")).toHaveText(SAVE_TIP);
  await expect(goal).not.toContainText("Night Jar");
  await expectNoJar(page);
  await snap("not-saved");

  // Saved: show the key, write it down, type it back. The jar is there at once, with no reload.
  await tap(goal.getByRole("button", { name: "Save my lab" }), touch);
  const card = page.getByTestId("save-card");
  await expect(card).toBeVisible();
  await game.entranceDone(card);
  await tap(card.getByRole("button", { name: "Show my lab key" }), touch);
  const shown = card.getByTestId("lab-key-word");
  await expect(shown).toHaveCount(4);
  const words = (await shown.allTextContents()).map((w) => w.trim());
  await expectNoJar(page);
  await tap(card.getByRole("button", { name: "I wrote them down" }), touch);
  const boxes = card.getByTestId("lab-key-box");
  await expect(boxes).toHaveCount(4);
  for (const [i, word] of words.entries()) {
    await boxes.nth(i).fill(word);
    await expect(boxes.nth(i)).toHaveValue(word.toUpperCase());
    await expect(boxes.nth(i)).toHaveAttribute("data-state", "word");
  }
  await tap(card.getByRole("button", { name: "Save my lab" }), touch);
  await expect(card.getByTestId("save-outcome")).toHaveText(SAVED_NOW);
  await tap(card.getByRole("button", { name: "Done" }), touch);
  await expect(card).toBeHidden();
  await game.expectNoDialogs();
  await game.collapseLibrary();
  await expectJar(page, "empty");
  await expect(game.canvas).toHaveAttribute("data-jar", "");
  await expectJarFits(page, "the lab is saved");
  await snap("saved");

  // The saved lab keeps its jar on a later load, on this same computer.
  sent.mine = 30;
  await game.reload();
  await expectJar(page, "empty");
  await expectJarFits(page, "the saved lab, loaded again");
});

// (h) A tab that stays open for days. The ready toast is kept by planting (the jar's day), not
// once for the page: when the next jar is ready, the tab says so again. The jars are put on the
// page by the bootstrap answer: one planted before the first day, then, on the refresh the new
// day asks for, one planted on the first day (as after an opening and a new planting).
test("a tab kept open says the jar is ready again when the next planting is", async ({ page, game }) => {
  const days = twoDays();
  let setDay = addDays(days.plant, -1);
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response }); // the proof-of-work round trip
    const body = (await response.json()) as BootstrapResponse;
    body.jar = { planted: body.library[0]!, setDay };
    body.stats = { ...body.stats, mine: 30 };
    await route.fulfill({ response, json: body });
  });
  if (days.plant !== localDay()) await clockTo(page, days.plant);
  await game.startFresh();
  await expectJar(page, "ready");
  const ready = page.getByTestId("jar-ready");
  await expect(ready).toHaveCount(1);
  await expect(ready).toContainText(READY_TOAST);
  // Mark this toast, so that the next one can be told from it.
  await ready.evaluate((el) => el.setAttribute("data-first", ""));

  // The tab is shown again on the same day, with the same jar: nothing new is said.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(500);
  await expect(page.locator('[data-testid="jar-ready"]:not([data-first])')).toHaveCount(0);

  // The next day in the same tab: the refresh brings a jar planted on the first day. It is
  // ready, and it is another planting, so the tab says so again, once.
  setDay = days.plant;
  const refreshed = game.waitForBootstrap();
  await dayTurns(page, days.open);
  expect((await refreshed).jar).toMatchObject({ setDay: days.plant });
  await expectJar(page, "ready");
  await expect(page.locator('[data-testid="jar-ready"]:not([data-first])')).toContainText(READY_TOAST);
  await expect(ready).toHaveCount(1);
});
