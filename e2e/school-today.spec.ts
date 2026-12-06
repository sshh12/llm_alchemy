// "Your school today": the top-bar chip and the wall of what the school discovered, and a
// classmate who reports an element on the wall that they do not have.
// The e2e env sets SCHOOL_MIN_FLEET=1 (e2e/support/env.ts): every e2e player shares one address,
// so that address counts as a school as soon as one player has combined today, whatever the
// device or the weekday, and the server does not cache the answer.
import { emojiSafety, isSchoolSafe } from "../src/shared/schoolSafety.ts";
import { recipePathTo, type Fixtures } from "./support/fixtures.ts";
import { Game } from "./support/game.ts";
import { tap } from "./support/gestures.ts";
import { expect, snapshot, test } from "./support/test.ts";

/**
 * A combination nobody has made, distinct per project. Taken from the END of the list:
 * `unknownCombo` hands out entries from the start (two per project) to the first-discovery specs.
 */
function schoolCombo(fx: Fixtures, projectIdx: number): string[] {
  const combo = fx.unknownCombos[fx.unknownCombos.length - 1 - projectIdx];
  if (!combo || fx.unknownCombos.length < 14) throw new Error(`fixtures.json needs at least 14 unknownCombos (has ${fx.unknownCombos.length})`);
  return combo;
}

test("a discovery shows on the school chip and the school wall", async ({ browser, page, game, fx, device, snap, contextOptions, viewport: deviceViewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL }, testInfo) => {
  test.slow(); // two players: a discovery and a wall, then a classmate's bootstrap, wall and report
  await game.startFresh();

  // A world-first, so it is new to the "school" (every e2e player today) and tops the wall.
  const combo = schoolCombo(fx, device.index);
  for (const ingredient of new Set(combo)) await game.makeAll(recipePathTo(fx, ingredient));
  const found = await game.combineByTap(combo);
  expect(found.newForPlayer).toBe(true);
  expect(isSchoolSafe(found.result.name), `the mock answer "${found.result.name}" must pass the school name filter to show on the wall`).toBe(true);
  expect(emojiSafety(found.result.emoji).ok, `the mock answer's emoji ${found.result.emoji} must pass the school emoji filter to show on the wall`).toBe(true);
  await game.dismissCelebrations(found);

  // The chip arrives with bootstrap: this player has combined today, so the count is at least 1.
  const boot = await game.reload();
  expect(boot.school?.players ?? 0, "bootstrap sends `school` (the server must run with SCHOOL_MIN_FLEET=1, see E2E_ENV, and migration 0012)").toBeGreaterThanOrEqual(1);
  const chip = page.getByTestId("school-chip");
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAccessibleName(/^[\d,]+ at school today$/);
  await expect(chip).toHaveAttribute("title", /^[\d,]+ alchemists? (is|are) mixing at your school today$/);

  // It follows the top bar's size rules and pushes nothing off screen (layout.spec.ts).
  const minTarget = device.project === "desktop-chrome" ? 24 : 44;
  const viewport = page.viewportSize()!;
  // "at school" shows after the count from 768 px (desktop and iPad); the name holds it at any width.
  await expect(chip.getByText("at school", { exact: true })).toBeVisible({ visible: viewport.width >= 768 });
  for (const id of ["school-chip", "challenge-chip", "stats-chip", "menu-button"]) {
    const box = await page.getByTestId(id).first().boundingBox();
    expect(box, `${id} is rendered`).not.toBeNull();
    expect.soft(Math.min(box!.width, box!.height), `${id} is at least ${minTarget}px`).toBeGreaterThanOrEqual(minTarget);
    expect.soft(box!.x, `${id} starts inside the viewport`).toBeGreaterThanOrEqual(0);
    expect.soft(box!.x + box!.width, `${id} ends inside the viewport`).toBeLessThanOrEqual(viewport.width);
  }
  const width = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
  expect(width, "no horizontal scroll with the school chip showing").toBeLessThanOrEqual(viewport.width);
  await snap("chip");

  // The sheet: the count line, then the wall with this player's discovery marked as theirs.
  const wall = page.waitForResponse((r) => r.url().endsWith("/api/player") && r.request().postDataJSON()?.action === "school");
  await tap(chip, device.touch);
  const sheet = page.getByTestId("school-sheet");
  await expect(sheet).toBeVisible();
  const res = await wall;
  expect(res.status(), `the wall request failed: ${await res.text()}`).toBe(200);
  const body = (await res.json()) as { players: number; discoveries: number; firsts: number; elements: { name: string; owned: boolean }[] };
  expect(body.players).toBeGreaterThanOrEqual(1);
  expect(body.discoveries).toBeGreaterThanOrEqual(1);
  expect(body.firsts).toBeGreaterThanOrEqual(1);
  expect(body.elements.length).toBeLessThanOrEqual(36);

  await expect(sheet.getByTestId("school-summary")).toHaveText(
    /^[\d,]+ alchemists? (is|are) mixing at your school today\. [\d,]+ discover(y|ies), [\d,]+ world firsts?\.$/,
  );
  await expect(sheet.getByTestId("school-wall")).toHaveAttribute("data-state", "ready");
  const tile = sheet.locator(`[data-testid="school-tile"][data-name="${found.result.name}"]`);
  await expect(tile).toBeVisible();
  await expect(tile).toHaveAttribute("data-owned", "true");
  await expect(tile).toHaveAccessibleName(`${found.result.name}, in your library`);
  await snap("wall");

  // A tile opens the normal element details.
  await tile.scrollIntoViewIfNeeded();
  await tap(tile, device.touch);
  await expect(sheet).toBeHidden();
  const details = page.getByTestId("quick-actions");
  await expect(details).toBeVisible();
  await expect(details).toContainText(found.result.name);

  // A classmate: a fresh browser (no cookie, no storage) on the same address. The discovery is on
  // their wall as an element they do not have, and its details let them report it.
  const context = await browser.newContext({ ...contextOptions, viewport: deviceViewport, userAgent, isMobile, hasTouch, deviceScaleFactor, baseURL });
  try {
    const mate = await context.newPage();
    const errors: string[] = [];
    mate.on("pageerror", (e) => errors.push(e.stack ?? e.message));
    const mateGame = new Game(mate, device);
    const mateBoot = await mateGame.startFresh();
    expect(mateBoot.school?.players ?? 0, "the classmate has not combined, and still gets the chip").toBeGreaterThanOrEqual(1);
    const mateChip = mate.getByTestId("school-chip");
    await expect(mateChip).toBeVisible();
    await tap(mateChip, device.touch);
    const mateSheet = mate.getByTestId("school-sheet");
    await expect(mateSheet.getByTestId("school-wall")).toHaveAttribute("data-state", "ready");
    const theirs = mateSheet.locator(`[data-testid="school-tile"][data-name="${found.result.name}"]`);
    await expect(theirs).toHaveAttribute("data-owned", "false");
    await expect(theirs).toHaveAccessibleName(found.result.name);
    await theirs.scrollIntoViewIfNeeded();
    await tap(theirs, device.touch);
    await expect(mateSheet).toBeHidden();
    const mateDetails = mate.getByTestId("quick-actions");
    await expect(mateDetails).toContainText(found.result.name);
    await expect(mateDetails).toContainText("Discovered recently by another alchemist");
    const report = mateDetails.getByTestId("quick-action-report");
    await expect(report).toHaveText("Report this element");
    await snapshot(mate, testInfo, "classmate-details");

    // "Report this element", a reason, and the server takes it although they do not have the element.
    await tap(report, device.touch);
    const choices = mateDetails.getByTestId("report-choices");
    await expect(choices).toContainText("What's wrong with it?");
    const sent = mate.waitForResponse((r) => r.url().endsWith("/api/report"));
    await tap(choices.getByRole("button", { name: "Not appropriate" }), device.touch);
    const reported = await sent;
    expect(reported.status(), `the report was refused: ${await reported.text()}`).toBe(200);
    expect(reported.request().postDataJSON()).toMatchObject({ id: found.result.id, reason: "inappropriate" });
    await expect(mateGame.toast("info").filter({ hasText: "Thanks for the report." })).toBeVisible();
    expect(errors, "uncaught errors in the classmate's page").toEqual([]);
  } finally {
    await context.close();
  }
});
