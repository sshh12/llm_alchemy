// jar.css (the Night Jar) must touch nothing but the jar, take its colours from the theme
// tokens, sit under the tile layer, keep one box size whatever its caption says, show that
// caption at every width (phones too), stay finger-sized, and hold still under reduced motion (the OS setting and the in-app switch).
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
    // One box at every width: the jar, 4px and the caption's 36px, 124px wide.
    const box = decls(".night-jar, .nj-pop");
    expect(box).toMatch(/--nj-wide: 124px;/);
    expect(box).toMatch(/--nj-tall: calc\(var\(--nj-size\) \+ 4px \+ 36px\);/);
    expect(decls(".nj-caption")).toMatch(/width: 100%; height: 36px;.*white-space: nowrap;/);
    // The wider layouts change the jar's size and place, never the box's rule.
    for (const query of ["@media (min-width: 640px)", "@media (min-width: 1024px)"]) {
      expect(blockAt(css, css.indexOf(query))).not.toMatch(/--nj-wide|--nj-tall/);
    }
  });

  it("shows the caption at every width: a phone has the same two lines as a computer", () => {
    expect(decls(".nj-caption")).toMatch(/^display: flex;/);
    expect(decls(".nj-title")).toMatch(/font-size: 12\.5px;/);
    expect(decls(".nj-status")).toMatch(/font-size: 11\.5px;/);
    // No rule hides it at any width (only the whole jar goes, on a phone on its side).
    const hidden = rules(css).filter((r) => r.selectors.some((s) => /\.nj-(caption|title|status)/.test(s)) && /display: none|visibility: hidden/.test(r.decls));
    expect(hidden).toEqual([]);
  });

  it("is a comfortable tap on a phone: the whole box is the button, well over 44px each way", () => {
    // 124px wide and 56 + 4 + 36 = 96px tall on a phone (the box rules are pinned above), and a
    // tap anywhere in it, the caption included, is the jar's own tap.
    expect(decls(".night-jar, .nj-pop")).toMatch(/--nj-size: 56px; --nj-wide: 124px; --nj-tall: calc\(var\(--nj-size\) \+ 4px \+ 36px\);/);
    expect(jar).toMatch(/<button[\s\S]*className="night-jar"[\s\S]*onClick=\{tapJar\}[\s\S]*className="nj-caption"[\s\S]*<\/button>/);
  });

  it("on a phone standing up, keeps the empty-workbench hint below the jar's box", () => {
    const at = css.indexOf("@media (max-width: 639px) and (min-height: 420px)");
    expect(at).toBeGreaterThan(-1);
    const phone = blockAt(css, at);
    // The jar's own top (its --nj-top with the 96px box and the 12px margin), then the box and 8px of air.
    expect(decls(".night-jar, .nj-pop")).toMatch(/--nj-top: clamp\(12px, calc\(100% - var\(--nj-tall\) - 12px\), 80px\);/);
    expect(phone).toMatch(/\.canvas\[data-jar\] \.empty-hint\s*\{\s*top: calc\(clamp\(12px, calc\(100% - 108px\), 80px\) \+ 104px\);/);
    expect(96 + 12).toBe(108);
    expect(96 + 8).toBe(104);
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
    expect(decls(".night-jar, .nj-pop")).toMatch(/--nj-top: clamp\(12px, calc\(100% - var\(--nj-tall\) - 12px\), 80px\);/);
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
