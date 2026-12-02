// school.css ("Your school today") must stay reduced-motion friendly by construction: it adds
// no motion of its own, so the global reduced-motion rules in app.css (reducedMotion.test.ts)
// cover everything the chip and the sheet show. It also must keep the chip finger-sized.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./school.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");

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

  it("is loaded right after app.css, so its plain rules can use the tokens and win over them", () => {
    expect(main).toMatch(/import "\.\/styles\/app\.css";\s*import "\.\/styles\/school\.css";/);
  });
});
