// jar.css (the Night Jar) must touch nothing but the jar, take its colours from the theme
// tokens, sit under the tile layer, keep one box size whatever its caption says, stay
// finger-sized, and hold still under reduced motion (the OS setting and the in-app switch).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./jar.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const app = readFileSync(new URL("./app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const main = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
const jar = readFileSync(new URL("../features/workbench/NightJar.tsx", import.meta.url), "utf8");
const workbench = readFileSync(new URL("../features/workbench/Workbench.tsx", import.meta.url), "utf8");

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

/** Flat `selectors { declarations }` rules, at any nesting depth. */
const rules = (src: string) =>
  [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1]!
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    decls: m[2]!.replace(/\s+/g, " ").trim(),
  }));

/** The declarations of the rule with exactly this selector list, outside any media query (the first one). */
const decls = (selector: string) => rules(css).find((r) => r.selectors.join(", ") === selector)?.decls ?? "";

describe("jar.css", () => {
  it("is loaded last, after app.css, school.css and save.css, so its plain rules can use the tokens", () => {
    expect(main).toMatch(/import "\.\/styles\/app\.css";\s*import "\.\/styles\/school\.css";\s*import "\.\/styles\/save\.css";\s*import "\.\/styles\/jar\.css";/);
  });

  it("styles nothing but the jar: every selector starts at the jar, its popover or the workbench that holds one", () => {
    // (Or at the phone's open library sheet, and then it ends at the jar or its popover.)
    const own = /^(?::root\[data-motion="reduce"\] )?(?:\.night-jar\b|\.nj-[a-z]+\b|\.canvas\[data-jar\] |\.main\[data-shelf="(?:half|full)"\] \.(?:night-jar|nj-pop)$)/;
    const selectors = rules(css)
      .flatMap((r) => r.selectors)
      .filter((s) => !s.startsWith("@") && !/^(from|to|\d+%)$/.test(s));
    expect(selectors.length).toBeGreaterThan(20);
    for (const s of selectors) expect(s, s).toMatch(own);
  });

  it("is on the page only where the components put it", () => {
    expect(jar).toMatch(/className="night-jar"/);
    expect(workbench).toMatch(/\{jar && <NightJar \/>\}/);
    expect(workbench).toMatch(/data-jar=\{jar \? "" : undefined\}/);
    // Nothing in app.css knows the jar.
    expect(app).not.toMatch(/night-jar|nj-|data-jar/);
  });

  it("takes every colour from the theme tokens", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(|oklch\(/i);
  });

  it("sits under the tile layer, so a tile is never covered by the jar; its popover sits above", () => {
    expect(decls(".night-jar")).toMatch(/position: absolute;.*z-index: 0;/);
    expect(app).toMatch(/\.tile-layer\s*\{[^}]*z-index:\s*1;/);
    expect(decls(".nj-pop")).toMatch(/z-index: 15;/);
  });

  it("is finger-sized at every width: 56px on phones, 64px from 640px, 72px from 1024px", () => {
    expect(decls(".night-jar, .nj-pop")).toMatch(/--nj-size: 56px;/);
    const rail = blockAt(css, css.indexOf("@media (min-width: 640px)"));
    expect(rail).toMatch(/--nj-size: 64px;/);
    expect(blockAt(css, css.indexOf("@media (min-width: 1024px)"))).toMatch(/--nj-size: 72px;/);
    expect(decls(".nj-orb")).toMatch(/width: var\(--nj-size\); height: var\(--nj-size\);/);
  });

  it("keeps one box size whatever the caption says (the workbench measures it once)", () => {
    expect(decls(".night-jar")).toMatch(/width: var\(--nj-wide\); height: var\(--nj-tall\);/);
    const rail = blockAt(css, css.indexOf("@media (min-width: 640px)"));
    expect(rail).toMatch(/--nj-wide: 124px;/);
    expect(rail).toMatch(/--nj-tall: calc\(var\(--nj-size\) \+ 4px \+ 36px\);/);
    const caption = blockAt(css, css.indexOf("@media (min-width: 640px)", css.indexOf(".nj-caption")));
    expect(caption).toMatch(/\.nj-caption\s*\{[^}]*height: 36px;[^}]*white-space: nowrap;/);
  });

  it("shows the caption from 640px only: a phone has the jar alone", () => {
    expect(decls(".nj-caption")).toBe("display: none;");
    expect(css).toMatch(/@media \(min-width: 640px\)\s*\{\s*\.nj-caption\s*\{\s*display: flex;/);
  });

  it("steps aside while the phone's library sheet is open, as the empty-workbench hint does", () => {
    const hidden = rules(css).find((r) => r.selectors.includes('.main[data-shelf="half"] .night-jar'))!;
    expect(hidden.selectors.sort()).toEqual(
      ['.main[data-shelf="half"] .night-jar', '.main[data-shelf="full"] .night-jar', '.main[data-shelf="half"] .nj-pop', '.main[data-shelf="full"] .nj-pop'].sort(),
    );
    expect(hidden.decls).toBe("visibility: hidden; opacity: 0;");
    expect(app).toMatch(/\.main\[data-shelf="half"\] \.empty-hint,\s*\.main\[data-shelf="full"\] \.empty-hint\s*\{\s*opacity: 0;/);
  });

  it("sits below the top toasts on a phone and never above the 12px margin", () => {
    expect(decls(".night-jar, .nj-pop")).toMatch(/--nj-top: clamp\(12px, calc\(100% - 68px\), 80px\);/);
  });

  it("holds still under reduced motion: every animation it starts is stopped or not drawn", () => {
    const base = css.slice(0, css.indexOf("@media (prefers-reduced-motion: reduce)"));
    const animated = rules(base)
      .filter((r) => /(?:^| )animation:/.test(r.decls))
      .flatMap((r) => r.selectors);
    expect(animated.sort()).toEqual(['.night-jar[data-busy] .nj-orb', '.night-jar[data-state="ready"] .nj-orb::after', ".nj-pop"].sort());
    const media = rules(blockAt(css, css.indexOf("@media (prefers-reduced-motion: reduce)")));
    const override = rules(css)
      .filter((r) => r.selectors.every((s) => s.startsWith(':root[data-motion="reduce"] ')))
      .map((r) => ({ ...r, selectors: r.selectors.map((s) => s.slice(':root[data-motion="reduce"] '.length)) }));
    for (const [name, rs] of [
      ["prefers-reduced-motion", media],
      ['data-motion="reduce"', override],
    ] as const) {
      for (const selector of animated) {
        const stopped = rs.some((r) => r.selectors.includes(selector) && /animation: none !important|display: none/.test(r.decls));
        expect(stopped, `${name}: ${selector}`).toBe(true);
      }
      for (const selector of [".night-jar", ".night-jar .nj-orb"]) {
        expect(rs.some((r) => r.selectors.includes(selector) && /transition: none/.test(r.decls)), `${name}: ${selector} transitions`).toBe(true);
      }
    }
  });

  it("a ready jar glows without its animation: the gold is in the still rule", () => {
    expect(decls('.night-jar[data-state="ready"] .nj-orb')).toMatch(/border-color: var\(--gold-2\);.*box-shadow:.*var\(--gold-1\)/);
  });
});
