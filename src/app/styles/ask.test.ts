// ask.css (the Ask: its card in the corner and its writing sheet's box) must touch nothing but
// those two, take its colours from the theme tokens, add no motion of its own (so the global
// reduced-motion rules cover it), and sit below the top toasts, never as a backdrop and never
// over the workbench: where Keep's dock sits (keep.css).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./ask.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const keepCss = readFileSync(new URL("./keep.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
const dock = readFileSync(new URL("../features/shell/AskDock.tsx", import.meta.url), "utf8");
const sheet = readFileSync(new URL("../features/sheets/AskSheet.tsx", import.meta.url), "utf8");
const app = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");

/** Flat `selectors { declarations }` rules, at any nesting depth. */
const rules = (src: string) =>
  [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1]!
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    decls: m[2]!.replace(/\s+/g, " ").trim(),
  }));

/** The declarations of `selector` inside `@media (min-width: <min>px)`, or "" without one. */
const at = (src: string, selector: string, min: number) => {
  const m = new RegExp(`@media \\(min-width: ${min}px\\) \\{\\s*${selector.replace(".", "\\.")} \\{([^}]*)\\}`).exec(src);
  return m ? m[1]!.replace(/\s+/g, " ").trim() : "";
};

describe("ask.css", () => {
  it("is loaded right after keep.css, and the card is on every page of the app, after Keep's", () => {
    expect(main).toMatch(/import "\.\/styles\/keep\.css";\s*import "\.\/styles\/ask\.css";/);
    expect(app).toMatch(/<KeepDock \/>\s*<AskDock \/>/);
  });

  it("styles nothing but the card and the box", () => {
    const selectors = rules(css)
      .flatMap((r) => r.selectors)
      .filter((s) => !s.startsWith("@"));
    expect(selectors.length).toBeGreaterThan(8);
    for (const s of selectors) expect(s, s).toMatch(/^\.ask-(dock|box)\b/);
  });

  it("adds no animation or transition, and no colour of its own", () => {
    expect(css).not.toMatch(/@keyframes|animation|transition/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
  });

  it("sits in the bottom corner under the top toasts (z-index 70), never over the whole page", () => {
    const own = rules(css).find((r) => r.selectors.join(", ") === ".ask-dock")!.decls;
    expect(own).toMatch(/position: fixed;/);
    expect(own).toMatch(/z-index: 65;/);
    expect(own).toMatch(/bottom: calc\(env\(safe-area-inset-bottom\) \+ 12px\);/);
    expect(own).not.toMatch(/(?<![-\w])(inset|top|left):/);
  });

  it("stays off the workbench, in the same place as Keep's dock at every width", () => {
    for (const min of [640, 1024, 1280]) {
      expect(at(css, ".ask-dock", min), String(min)).not.toBe("");
      expect(at(css, ".ask-dock", min), String(min)).toBe(at(keepCss, ".keep-dock", min));
    }
    expect(at(css, ".ask-dock", 640)).toMatch(/left: max\(16px, env\(safe-area-inset-left\)\);/);
    expect(at(css, ".ask-dock", 1280)).toMatch(/left: auto;/);
  });

  it("the chips wrap", () => {
    const chips = rules(css).find((r) => r.selectors.join(", ") === ".ask-dock .ask-chips")!.decls;
    expect(chips).toMatch(/flex-wrap: wrap;/);
  });

  it("the card is a status, not a dialog: it takes no focus and has a Close button with a name", () => {
    expect(dock).toMatch(/role="status"/);
    expect(dock).not.toMatch(/autoFocus|role="dialog"|aria-modal/);
    expect(dock).toMatch(/aria-label=\{ASK_CLOSE\}/);
    expect(dock).toMatch(/data-testid="ask-close"/);
  });

  it("the sheet's box is capped at 1,000 characters, with the hint always on screen and the keyboard pin", () => {
    expect(sheet).toMatch(/maxLength=\{ASK_MAX_LEN\}/);
    expect(sheet).toMatch(/data-testid="ask-hint"/);
    expect(sheet).toMatch(/\btyping\b/);
    expect(sheet).not.toMatch(/setTimeout/); // it never closes by itself
  });
});
