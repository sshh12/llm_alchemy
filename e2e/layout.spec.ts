// (11) Layout sanity on every device: no sideways page scroll, finger-sized key controls,
// canvas tiles that stay inside the canvas when the viewport rotates or resizes, and a top bar
// that still fits a 360px phone at its fullest (the school chip, a streak, a big library).
import type { Page } from "@playwright/test";
import type { BootstrapResponse } from "../src/shared/api.ts";
import type { Game } from "./support/game.ts";
import { expect, test } from "./support/test.ts";

/** Finger-sized on phones/tablets (Apple HIG 44 pt); WCAG 2.5.8's 24 px for a mouse. */
const minTarget = (project: string) => (project === "desktop-chrome" ? 24 : 44);

async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const m = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    vw: document.documentElement.clientWidth,
  }));
  expect(Math.max(m.doc, m.body), `page is ${Math.max(m.doc, m.body)}px wide in a ${m.vw}px viewport`).toBeLessThanOrEqual(m.vw);
}

/**
 * Every canvas tile lies inside the canvas and the viewport, and its center is reachable
 * (the topmost element there is the tile itself, not the toolbar, the shelf or another tile).
 */
async function expectTilesInBounds(game: Game, label: string): Promise<void> {
  // Let the re-layout springs settle before measuring.
  await expect
    .poll(
      async () => {
        const r = await game.page.evaluate(() => {
          const canvas = document.querySelector('[data-testid="canvas"]')!.getBoundingClientRect();
          return [...document.querySelectorAll('[data-testid="canvas-tile"]')].map((t) => {
            const b = t.getBoundingClientRect();
            const inside =
              b.left >= canvas.left - 1 &&
              b.top >= canvas.top - 1 &&
              b.right <= canvas.right + 1 &&
              b.bottom <= canvas.bottom + 1 &&
              b.right <= window.innerWidth + 1 &&
              b.bottom <= window.innerHeight + 1;
            const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
            const reachable = !!hit && hit.closest('[data-testid="canvas-tile"]') === t;
            return { name: t.getAttribute("data-name"), problem: !inside ? "outside" : !reachable ? "covered" : null };
          });
        });
        return r.filter((t) => t.problem).map((t) => `${t.name} ${t.problem}`);
      },
      { message: `canvas tiles out of bounds or covered (${label})`, timeout: 5_000 },
    )
    .toEqual([]);
}

test("layout: no horizontal scroll, finger-sized targets, tiles stay in bounds on rotate @layout", async ({ page, game, device, snap }) => {
  await game.startFresh();
  await expectNoHorizontalScroll(page);

  const MIN_TARGET = minTarget(device.project);
  // Soft checks: report every undersized control, then still exercise rotation.
  const controls = ["challenge-chip", "stats-chip", "menu-button", "canvas-undo", "canvas-tidy", "canvas-clear"];
  for (const id of controls) {
    const box = await page.getByTestId(id).first().boundingBox();
    expect(box, `${id} is rendered`).not.toBeNull();
    expect.soft(Math.min(box!.width, box!.height), `${id} is at least ${MIN_TARGET}px`).toBeGreaterThanOrEqual(MIN_TARGET);
  }
  // "Your school today" shows once any e2e player has combined today (SCHOOL_MIN_FLEET=1; see
  // school-today.spec.ts): the same size rule, and it must push nothing off the bar.
  const schoolChip = page.getByTestId("school-chip");
  if (await schoolChip.isVisible()) {
    const box = (await schoolChip.boundingBox())!;
    expect.soft(Math.min(box.width, box.height), `school-chip is at least ${MIN_TARGET}px`).toBeGreaterThanOrEqual(MIN_TARGET);
    const menu = (await page.getByTestId("menu-button").boundingBox())!;
    expect.soft(menu.x + menu.width, "settings stays on screen beside the school chip").toBeLessThanOrEqual(page.viewportSize()!.width);
  }
  for (const tile of await game.libraryTiles().all()) {
    const box = await tile.boundingBox();
    if (box) expect.soft(Math.min(box.width, box.height), "library tile size").toBeGreaterThanOrEqual(MIN_TARGET);
  }
  const search = await game.search.boundingBox();
  expect.soft(search!.height, "search field height").toBeGreaterThanOrEqual(MIN_TARGET - 4); // text fields: 40px+ is fine
  // iOS zooms into inputs under 16px.
  expect.soft(await game.search.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)), "search font size").toBeGreaterThanOrEqual(16);

  for (const name of ["Earth", "Water", "Air", "Fire", "Time", "Water", "Fire"]) await game.spawnByTap(name);
  await expectTilesInBounds(game, "initial");
  await snap("portrait");

  const vp = page.viewportSize()!;
  // Phones/tablets rotate; desktop shrinks to a small window.
  const rotated = device.project === "desktop-chrome" ? { width: 1024, height: 640 } : { width: vp.height, height: vp.width };
  await page.setViewportSize(rotated);
  await expectTilesInBounds(game, `${rotated.width}x${rotated.height}`);
  await expectNoHorizontalScroll(page);
  await expect(game.canvasTiles()).toHaveCount(7);
  await snap("rotated");

  await page.setViewportSize(vp);
  await expectTilesInBounds(game, "rotated back");
  await expectNoHorizontalScroll(page);
  await expect(game.canvasTiles()).toHaveCount(7);
  await snap("rotated-back");
});

// The bar at its fullest: the school chip (a two-digit count), a two-digit streak and a
// four-figure library. Bootstrap is patched on the way in, so the chip shows whoever else has
// played today. At 360px the chip is its icon alone (styles/school.css); before that, these
// contents were a few pixels too wide and settings shrank under 44px.
test("layout: the top bar fits a 360px phone with the school chip showing @layout", async ({ page, game, snap }) => {
  await page.route("**/api/bootstrap", async (route) => {
    const response = await route.fetch();
    if (response.status() !== 200) return route.fulfill({ response }); // the proof-of-work round trip
    const body = (await response.json()) as BootstrapResponse;
    body.school = { players: 14 };
    body.stats = { ...body.stats, mine: 1234, streak: { current: 12, best: 12 } };
    await route.fulfill({ response, json: body });
  });
  const WIDTH = 360;
  await page.setViewportSize({ width: WIDTH, height: 740 });
  await game.startFresh();

  // The numbers are in: the count stays in the chip's accessible name, the streak and the library show.
  const chip = page.getByTestId("school-chip");
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAccessibleName("Your school today: 14 alchemists");
  await expect(page.getByTestId("challenge-chip")).toContainText("12"); // the streak, beside the three pips
  await expect(page.getByTestId("library-count")).toHaveAttribute("data-count", "1234");
  await expect(page.getByTestId("library-count")).toHaveText("1,234");

  // Left to right: each control is finger-sized (44px on any device at this width), on screen,
  // and clear of its neighbour. Measured in the game's own font, not a fallback.
  await page.evaluate(async () => void (await document.fonts.ready));
  const bar = [
    { name: "brand", box: await page.getByRole("button", { name: "Infinite Alchemy: about and how to play" }).boundingBox() },
    { name: "school-chip", box: await chip.boundingBox() },
    { name: "challenge-chip", box: await page.getByTestId("challenge-chip").boundingBox() },
    { name: "stats-chip", box: await page.getByTestId("stats-chip").boundingBox() },
    { name: "menu-button", box: await page.getByTestId("menu-button").boundingBox() },
  ];
  let edge = 0;
  for (const { name, box } of bar) {
    expect(box, `${name} is rendered`).not.toBeNull();
    expect.soft(Math.min(box!.width, box!.height), `${name} is at least 44px`).toBeGreaterThanOrEqual(44);
    expect.soft(box!.x, `${name} starts after the control before it`).toBeGreaterThanOrEqual(edge - 0.5);
    edge = box!.x + box!.width;
  }
  expect.soft(edge, "settings ends inside the viewport").toBeLessThanOrEqual(WIDTH);
  await expectNoHorizontalScroll(page);
  await snap("narrow");
});
