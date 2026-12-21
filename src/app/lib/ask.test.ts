// The Ask's copy, its rules of time and its once-per-browser list (lib/ask.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASK_ARMS, ASK_CHIPS, ASK_MAX_LEN } from "../../shared/api.ts";
import {
  ASK_C_MIN,
  ASK_BREAK_MS,
  ASK_CARD_MS,
  ASK_CHIP_COPY,
  ASK_CHIP_ORDER,
  ASK_COPY,
  ASK_COUNT_FROM,
  ASK_HINT,
  ASK_IDLE_MS,
  ASK_REASSURE,
  ASK_SESSION_FINDS,
  ASK_SESSION_MIN_MS,
  ASK_THANKS,
  askShownHere,
  askWords,
  chipPrefill,
  lenBand,
  markAskShown,
  ownText,
} from "./ask.ts";
import { KEYS } from "./storage.ts";

function memoryStorage(): Storage {
  const s = new Map<string, string>();
  return {
    get length() {
      return s.size;
    },
    clear: () => s.clear(),
    getItem: (k) => s.get(k) ?? null,
    key: (i) => [...s.keys()][i] ?? null,
    removeItem: (k) => void s.delete(k),
    setItem: (k, v) => void s.set(k, String(v)),
  };
}

beforeEach(() => vi.stubGlobal("window", { localStorage: memoryStorage(), sessionStorage: memoryStorage() }));
afterEach(() => vi.unstubAllGlobals());

describe("the Ask's copy", () => {
  it("every arm has a headline, a subline and a placeholder, and the four differ", () => {
    for (const arm of ASK_ARMS) {
      const w = ASK_COPY[arm];
      expect(w.headline.length, arm).toBeGreaterThan(10);
      expect(w.subline.length, arm).toBeGreaterThan(5);
      expect(w.placeholder, arm).toMatch(/…$/);
    }
    expect(new Set(ASK_ARMS.map((a) => ASK_COPY[a].headline)).size).toBe(4);
    expect(ASK_COPY.a.headline).toBe("What would make this game better?");
    expect(ASK_COPY.b.headline).toMatch(/magic wand/);
    expect(ASK_COPY.d.headline).toMatch(/show this game to a friend/);
    // No arm asks who: the sharing arm finishes a sentence about the game.
    for (const arm of ASK_ARMS) expect(`${ASK_COPY[arm].headline} ${ASK_COPY[arm].placeholder}`).not.toMatch(/\bwho\b|\bname\b/i);
  });

  it("the hint, the reassurance and the thanks are exact and the same for every arm", () => {
    expect(ASK_HINT).toBe("Don't write your name, email or where you live.");
    expect(ASK_REASSURE).toBe("Only the people who make the game read this.");
    expect(ASK_THANKS).toBe("Got it, thank you! We read every idea.");
  });

  it("arm c names the player's count, and falls back to arm a's words below 40", () => {
    expect(ASK_C_MIN).toBe(40);
    expect(askWords("c", 212)).toEqual({ ...ASK_COPY.c, headline: "You've found 212 things!" });
    expect(askWords("c", 40).headline).toBe("You've found 40 things!");
    expect(askWords("c", 1234).headline).toBe(`You've found ${(1234).toLocaleString()} things!`);
    expect(askWords("c", 39)).toEqual(ASK_COPY.a);
    expect(askWords("c", Number.NaN)).toEqual(ASK_COPY.a);
    for (const arm of ["a", "b", "d"] as const) expect(askWords(arm, 5)).toEqual(ASK_COPY[arm]);
  });

  it("the chips are the shared four in order, each starting the box with its words", () => {
    expect(ASK_CHIP_ORDER).toEqual([...ASK_CHIPS]);
    expect(ASK_CHIP_COPY).toEqual({ make: "More things to make", harder: "Harder challenges", friends: "Play with friends", show: "Show off my finds" });
    expect(chipPrefill("friends")).toBe("Play with friends: ");
    expect(chipPrefill(null)).toBe("");
  });

  it("the player's own words are the box without the chip's start", () => {
    expect(ownText("Play with friends: ", "friends")).toBe("");
    expect(ownText("Play with friends: races", "friends")).toBe("races");
    expect(ownText("  pets  ", null)).toBe("pets");
    expect(ownText("Play with friends: races", "make")).toBe("Play with friends: races");
  });

  it("pins the times and the counter", () => {
    expect([ASK_SESSION_MIN_MS, ASK_SESSION_FINDS, ASK_IDLE_MS, ASK_BREAK_MS, ASK_CARD_MS]).toEqual([180_000, 2, 20_000, 1_500, 45_000]);
    expect([ASK_COUNT_FROM, ASK_MAX_LEN]).toEqual([900, 1000]);
  });
});

describe("lenBand", () => {
  it("puts a length in its band, edges included", () => {
    const at = (n: number) => lenBand(n);
    expect([0, 1, 20, 21, 100, 101, 300, 301, 1000, 1500].map(at)).toEqual(["0", "1-20", "1-20", "21-100", "21-100", "101-300", "101-300", "301-1000", "301-1000", "301-1000"]);
    expect(lenBand(-1)).toBe("0");
    expect(lenBand(Number.NaN)).toBe("0");
  });
});

describe("once per browser", () => {
  it("remembers the players shown the Ask here, the newest 20", () => {
    expect(askShownHere("p0")).toBe(false);
    for (let i = 0; i < 25; i++) markAskShown(`p${i}`);
    const list = JSON.parse(window.localStorage.getItem(KEYS.ask)!) as string[];
    expect(list).toHaveLength(20);
    expect(askShownHere("p4")).toBe(false);
    expect(askShownHere("p5")).toBe(true);
    expect(askShownHere("p24")).toBe(true);
    markAskShown("p5"); // shown again moves it to the newest end, once
    expect((JSON.parse(window.localStorage.getItem(KEYS.ask)!) as string[]).slice(-1)).toEqual(["p5"]);
    expect(KEYS.ask).toBe("ia:ask");
  });

  it("reads garbage as nobody", () => {
    window.localStorage.setItem(KEYS.ask, '{"x":1}');
    expect(askShownHere("x")).toBe(false);
    markAskShown("x");
    expect(askShownHere("x")).toBe(true);
  });
});
