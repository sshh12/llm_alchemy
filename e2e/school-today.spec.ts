// "Your school today": the top-bar chip and the wall of what the school discovered.
// The e2e env sets SCHOOL_MIN_FLEET=1 (e2e/support/env.ts): every e2e player shares one address,
// so that address counts as a school as soon as one player has combined today, whatever the
// device or the weekday, and the server does not cache the answer.
import { isSchoolSafe } from "../src/shared/schoolSafety.ts";
import { recipePathTo, type Fixtures } from "./support/fixtures.ts";
import { tap } from "./support/gestures.ts";
import { expect, test } from "./support/test.ts";

/**
 * A combination nobody has made, distinct per project. Taken from the END of the list:
 * `unknownCombo` hands out entries from the start (two per project) to the first-discovery specs.
 */
function schoolCombo(fx: Fixtures, projectIdx: number): string[] {
  const combo = fx.unknownCombos[fx.unknownCombos.length - 1 - projectIdx];
  if (!combo || fx.unknownCombos.length < 14) throw new Error(`fixtures.json needs at least 14 unknownCombos (has ${fx.unknownCombos.length})`);
  return combo;
}

test("a discovery shows on the school chip and the school wall", async ({ page, game, fx, device, snap }) => {
  await game.startFresh();

  // A world-first, so it is new to the "school" (every e2e player today) and tops the wall.
  const combo = schoolCombo(fx, device.index);
  for (const ingredient of new Set(combo)) await game.makeAll(recipePathTo(fx, ingredient));
  const found = await game.combineByTap(combo);
  expect(found.newForPlayer).toBe(true);
  expect(isSchoolSafe(found.result.name), `the mock answer "${found.result.name}" must pass the school name filter to show on the wall`).toBe(true);
  await game.dismissCelebrations(found);

  // The chip arrives with bootstrap: this player has combined today, so the count is at least 1.
  const boot = await game.reload();
  expect(boot.school?.players ?? 0, "bootstrap sends `school` (the server must run with SCHOOL_MIN_FLEET=1, see E2E_ENV, and migration 0012)").toBeGreaterThanOrEqual(1);
  const chip = page.getByTestId("school-chip");
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAccessibleName(/^Your school today: [\d,]+ alchemists?$/);

  // It follows the top bar's size rules and pushes nothing off screen (layout.spec.ts).
  const minTarget = device.project === "desktop-chrome" ? 24 : 44;
  const viewport = page.viewportSize()!;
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
});
