// save.css ("Not saved": the pill and the door's notice) must leave every bar under 1024px alone,
// take its colours from the theme tokens, and add no motion of its own (so the global
// reduced-motion rules in app.css, reducedMotion.test.ts, cover what it styles).
// The Save card's one rule lives in app.css, beside the key entry card's: on a touch screen its
// "Now type them" step sits at the top, clear of the keyboard, and a mouse sees no change.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./save.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
const topBar = readFileSync(new URL("../features/shell/TopBar.tsx", import.meta.url), "utf8");
const app = readFileSync(new URL("./app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const sheet = readFileSync(new URL("../features/sheets/Sheet.tsx", import.meta.url), "utf8");
const saveCard = readFileSync(new URL("../features/sheets/SaveLab.tsx", import.meta.url), "utf8");

/** The inside of the block whose `{` is the first one at or after `from`. */
function blockAt(src: string, from: number): string {
  const open = src.indexOf("{", from);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  throw new Error("unbalanced braces");
}

describe("save.css", () => {
  it("adds no animation or transition of its own", () => {
    expect(css).not.toMatch(/@keyframes|animation|transition/);
  });

  it("shows the pill only from 1024px, in the style sheet and in the component", () => {
    expect(css).toMatch(/\.save-pill\s*\{\s*display:\s*none;\s*\}\s*@media \(min-width: 1024px\)\s*\{\s*\.save-pill\s*\{\s*display:\s*inline-flex/);
    expect(topBar).toMatch(/useMediaQuery\("\(min-width: 1024px\)"\)/);
    expect(topBar).toMatch(/if \(!active \|\| !roomy\) return null;/);
  });

  it("is amber while not saved and green once saved, from the theme tokens", () => {
    expect(css).toMatch(/\.save-pill \.pill\s*\{[^}]*color:\s*var\(--hard\)/);
    expect(css).toMatch(/\.save-pill\[data-saved\] \.pill\s*\{[^}]*color:\s*var\(--success\)/);
    expect(css).toMatch(/\.save-notice\s*\{[^}]*color:\s*var\(--ink\)/);
    // No colour of its own: every colour is a token (or a mix of tokens).
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
  });

  it("lets the notice grow with its text (200% zoom, a narrow sheet)", () => {
    const notice = /\.save-notice\s*\{([^}]*)\}/.exec(css)![1]!;
    expect(notice).not.toMatch(/(?<![-\w])height:|white-space|overflow/);
  });

  it("is loaded after app.css and school.css, so its plain rules can use the tokens and win over the pill's", () => {
    expect(main).toMatch(/import "\.\/styles\/app\.css";\s*import "\.\/styles\/school\.css";\s*import "\.\/styles\/save\.css";/);
  });
});

describe("the Save card while its word boxes are up (app.css)", () => {
  const at = app.indexOf("@media (pointer: coarse)");
  const coarse = blockAt(app, at);
  const TOP = /top:\s*max\(12px, env\(safe-area-inset-top\)\);/.source;

  it("sits at the top on a touch screen, where the key entry card sits", () => {
    expect(coarse).toMatch(new RegExp(`\\.lab-key-dialog\\s*\\{[^}]*${TOP}`));
    const rule = /\.sheet\[data-typing\]\s*\{([^}]*)\}/.exec(coarse)![1]!;
    expect(rule).toMatch(new RegExp(TOP));
    // Not the bottom sheet of a phone, and not the centred one of a tablet.
    expect(rule).toMatch(/bottom:\s*auto;/);
    expect(rule).toMatch(/transform:\s*none;/);
    expect(rule).toMatch(/max-height:\s*calc\(100dvh - max\(12px, env\(safe-area-inset-top\)\) - 12px\);/);
  });

  it("fades in and out there: the sheet's own animations slide and scale from the place it left", () => {
    expect(coarse).toMatch(/\.sheet\[data-typing\]\[data-state="open"\]\s*\{\s*animation:\s*fade-in /);
    expect(coarse).toMatch(/\.sheet\[data-typing\]\[data-state="closed"\]\s*\{\s*animation:\s*fade-out /);
  });

  it("changes nothing for a mouse: no rule outside (pointer: coarse) names it", () => {
    expect(app.indexOf("@media (pointer: coarse)", at + 1)).toBe(-1);
    expect(app.replace(coarse, "")).not.toContain("data-typing");
  });

  it("is asked for by the 'Now type them' step alone", () => {
    expect(sheet).toMatch(/data-typing=\{typing \? "" : undefined\}/);
    expect(saveCard.match(/typing=/g)).toHaveLength(1);
    expect(saveCard).toMatch(/typing=\{step === "type"\}/);
  });
});
