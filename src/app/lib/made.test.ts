// "Others made yours" (lib/made.ts): what is told, and at most once a local day.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { madeLine, madeNews, madeSince, markMadeTold } from "./made.ts";

beforeEach(() => {
  const s = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: { getItem: (k: string) => s.get(k) ?? null, setItem: (k: string, v: string) => void s.set(k, v), removeItem: (k: string) => void s.delete(k) } });
});

describe("madeNews", () => {
  it("first the most made; then, another day, the one that gained most; nothing new says nothing", () => {
    expect(madeNews("p", {}, "2026-12-22")).toBeNull();
    const day1 = { "1": 14, "2": 361 };
    expect(madeNews("p", day1, "2026-12-22")).toEqual({ id: "2", n: 361 });
    markMadeTold("p", day1, "2026-12-22");
    expect(madeNews("p", { "1": 20, "2": 361 }, "2026-12-22")).toBeNull(); // told today
    expect(madeNews("p", day1, "2026-12-23")).toBeNull(); // nothing new
    expect(madeNews("p", { "1": 20, "2": 362 }, "2026-12-23")).toEqual({ id: "1", n: 20 });
    expect(madeNews("p", { ...day1, "3": 9 }, "2026-12-23")).toEqual({ id: "3", n: 9 });
  });

  it("is kept per player, and garbage reads as never told", () => {
    markMadeTold("p", { "1": 5 }, "2026-12-22");
    expect(madeNews("other", { "1": 5 }, "2026-12-22")).toEqual({ id: "1", n: 5 });
    window.localStorage.setItem("ia:made", "[]");
    expect(madeNews("p", { "1": 5 }, "2026-12-22")).toEqual({ id: "1", n: 5 });
  });
});

it("says how many, never who", () => {
  expect(madeSince(1)).toBe("1 other has made it since");
  expect(madeSince(361)).toBe("361 others have made it since");
  expect(madeLine("Treasure Hunt", 14)).toBe("You were first to make Treasure Hunt. 14 others have made it since.");
});
