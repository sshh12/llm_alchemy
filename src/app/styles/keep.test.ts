// keep.css ("Keep": the dock of the Chromebook card and the install toast) must touch nothing but
// the dock, take its colours from the theme tokens, add no motion of its own (so the global
// reduced-motion rules cover it), and sit over a corner below the top toasts, never as a backdrop.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./keep.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
const dock = readFileSync(new URL("../features/shell/KeepDock.tsx", import.meta.url), "utf8");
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

describe("keep.css", () => {
  it("is loaded after the other feature sheets, and the dock is on every page of the app", () => {
    expect(main).toMatch(/import "\.\/styles\/jar\.css";\s*import "\.\/styles\/keep\.css";/);
    expect(app).toMatch(/<KeepDock \/>/);
  });

  it("styles nothing but the dock", () => {
    const selectors = rules(css)
      .flatMap((r) => r.selectors)
      .filter((s) => !s.startsWith("@"));
    expect(selectors.length).toBeGreaterThan(5);
    for (const s of selectors) expect(s, s).toMatch(/^\.keep-dock\b/);
  });

  it("adds no animation or transition, and no colour of its own", () => {
    expect(css).not.toMatch(/@keyframes|animation|transition/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
  });

  it("sits in the bottom corner under the top toasts (z-index 70), never over the whole page", () => {
    const own = rules(css).find((r) => r.selectors.join(", ") === ".keep-dock")!.decls;
    expect(own).toMatch(/position: fixed;/);
    expect(own).toMatch(/z-index: 65;/);
    expect(own).toMatch(/bottom: calc\(env\(safe-area-inset-bottom\) \+ 12px\);/);
    expect(own).not.toMatch(/(?<![-\w])(inset|top|left):/);
  });

  it("is a status, not a dialog: it takes no focus and has a Close button with a name", () => {
    expect(dock).toMatch(/role="status"/);
    expect(dock).not.toMatch(/autoFocus|role="dialog"|aria-modal/);
    expect(dock).toMatch(/aria-label=\{KEEP_COPY\.close\}/);
  });
});
