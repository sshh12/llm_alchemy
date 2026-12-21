// Lab secrets (lib/secrets.ts, styles/secrets.css): the one rule, the list, and what the effects may touch.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DailyChallengeDTO } from "../../shared/api.ts";
import { nameKey } from "../../shared/names.ts";
import { listedSecrets, noteSecret, SECRET_EFFECTS, SECRET_MS, secretOf, secretsFound, secretText } from "./secrets.ts";

const css = readFileSync(new URL("../styles/secrets.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const source = readFileSync(new URL("./secrets.ts", import.meta.url), "utf8");

const elements = {
  v: { name: "Volcano", emoji: "🌋" },
  w: { name: "Wall", emoji: "🧱" },
  a: { name: "Aqueduct Repair", emoji: "🚰" },
};
const challenge = (id: string) => ({ targets: [{ element: { id } }] }) as unknown as Pick<DailyChallengeDTO, "targets">;

beforeEach(() => {
  const s = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: { getItem: (k: string) => s.get(k) ?? null, setItem: (k: string, v: string) => void s.set(k, v), removeItem: (k: string) => void s.delete(k) } });
});

describe("the rule", () => {
  it("an element with itself, twice or more; never a mix of two, never one alone", () => {
    expect(secretOf(["v", "v"], elements, null)).toEqual({ effect: "quake", emoji: "🌋", key: "volcano" });
    expect(secretOf(["v", "v", "v"], elements, null)?.effect).toBe("quake");
    expect(secretOf(["v", "w"], elements, null)).toBeNull();
    expect(secretOf(["v"], elements, null)).toBeNull();
    expect(secretOf(["gone", "gone"], elements, null)).toBeNull();
  });

  it("today's challenge targets always have one: their own emoji rains", () => {
    expect(secretOf(["a", "a"], elements, null)).toBeNull();
    expect(secretOf(["a", "a"], elements, challenge("a"))).toEqual({ effect: "rain", emoji: "🚰", key: "aqueduct repair" });
    expect(secretOf(["v", "v"], elements, challenge("v"))?.effect).toBe("quake"); // the list wins
  });
});

describe("the list", () => {
  it("names each element once, with lots of them, spread over every effect", () => {
    const names = [...source.slice(source.indexOf("const LIST"), source.indexOf("const BY_NAME")).matchAll(/"([^"]+)"/g)].flatMap((m) => m[1]!.split(",").map((n) => n.trim()).filter(Boolean));
    expect(names.length).toBeGreaterThan(300);
    const keys = names.map(nameKey);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    expect(listedSecrets().size).toBe(names.length);
    expect(new Set(listedSecrets().values()).size).toBe(SECRET_EFFECTS.length);
  });

  it("leaves out the starters and the doubles kept as the yardstick", () => {
    for (const n of ["earth", "water", "air", "fire", "time", "wall", "bricks", "merger", "metropolis", "collision", "intersection", "partition", "history", "distance", "warehouse", "range", "pile"])
      expect(listedSecrets().has(n), n).toBe(false);
  });
});

describe("found on this browser", () => {
  it("counts each once, and reads garbage as none", () => {
    expect(noteSecret("volcano")).toBe(1);
    expect(noteSecret("ghost")).toBe(2);
    expect(noteSecret("volcano")).toBeNull();
    expect(secretsFound()).toEqual(["volcano", "ghost"]);
    window.localStorage.setItem("ia:secrets", '{"x":1}');
    expect(secretsFound()).toEqual([]);
    expect(secretText(1)).toMatch(/^You found a lab secret!/);
    expect(secretText(4)).toContain("4");
  });
});

describe("secrets.css", () => {
  it("every effect has a rule, and its animations end within its time", () => {
    for (const e of SECRET_EFFECTS) {
      const mine = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.includes(`="${e}"]`));
      expect(mine.length, e).toBeGreaterThan(0);
      for (const m of mine) {
        const a = /animation: secret-\w+ ([\d.]+)s [\w-]+(?: (\d+)| var\(--d\))? both/.exec(m[2]!);
        if (!a) continue;
        const ms = Number(a[1]) * 1000 * Number(a[2] ?? 1) + (m[2]!.includes("var(--d)") ? 1_800 : 0);
        expect(ms, `${e} ${m[1]!.trim()}`).toBeLessThanOrEqual(SECRET_MS[e]);
      }
    }
  });

  it("never touches `transform` (the springs' and hover's), leaves busy tiles alone, takes no press, and stops with reduced motion", () => {
    expect(css).not.toMatch(/\btransform\b/);
    for (const m of css.matchAll(/^\.canvas\[data-secret[^{]*/gm)) expect(m[0]).toContain(":not([data-dragging], [data-pending], [data-leaving])");
    expect(css).toMatch(/\.secret-layer \{[^}]*pointer-events: none/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.canvas\[data-secret\] \.ct \.tile\.tile \{\s*animation: none !important/);
    expect(css).toMatch(/:root\[data-motion="reduce"\] \.canvas\[data-secret\] \.ct \.tile\.tile \{\s*animation: none !important/);
  });
});
