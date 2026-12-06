// school.css ("Your school today") must stay reduced-motion friendly by construction: it adds
// no motion of its own, so the global reduced-motion rules in app.css (reducedMotion.test.ts)
// cover everything the chip and the sheet show. It also must keep the chip finger-sized.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./school.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
const topBar = readFileSync(new URL("../features/shell/TopBar.tsx", import.meta.url), "utf8");

describe("school.css", () => {
  it("adds no animation or transition of its own", () => {
    expect(css).not.toMatch(/@keyframes|animation|transition/);
  });

  it("keeps the chip at least 44px wide (the pill-hit box gives the height)", () => {
    expect(css).toMatch(/\.school-chip\s*\{[^}]*min-width:\s*44px/);
  });

  it("frees the bar on phones: the wordmark gives way while the chip shows", () => {
    expect(css).toMatch(/@media \(max-width: 599px\)\s*\{\s*\.topbar\[data-school\] \.topbar-wordmark\s*\{\s*display:\s*none/);
  });

  // At 360px the icon, a two-digit count, a two-digit streak and a four-figure library are a few
  // pixels too many, and settings shrinks under 44px (measured in e2e/layout.spec.ts).
  it("shows the chip as its icon alone on narrow phones, and the count stays in its accessible name", () => {
    expect(css).toMatch(/@media \(max-width: 399px\)\s*\{[^@]*\.school-chip \.pill > :not\(svg\)\s*\{\s*display:\s*none/);
    expect(topBar).toMatch(/className="pill-hit school-chip"\s+aria-label=\{schoolChipLabel\(players\)\}/);
  });

  // The bar is full below 768px (the wordmark is back from 600px).
  it("shows the word after the count only from 768px", () => {
    expect(css).toMatch(/@media \(max-width: 767px\)\s*\{\s*\.school-chip-word\s*\{\s*display:\s*none/);
    expect(topBar).toMatch(/<Rolling value=\{formatCount\(players\)\} \/>\s*<span className="school-chip-word">at school<\/span>/);
  });

  it("is loaded right after app.css, so its plain rules can use the tokens and win over them", () => {
    expect(main).toMatch(/import "\.\/styles\/app\.css";\s*import "\.\/styles\/school\.css";/);
  });
});
