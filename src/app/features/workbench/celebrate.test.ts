import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseCelebration } from "./celebrate.ts";

describe("chooseCelebration", () => {
  it("shows the card for the day's first, notable, epic and legendary firsts", () => {
    expect(chooseCelebration({ dayFirst: true, notable: false, rarity: "common" })).toBe("card");
    expect(chooseCelebration({ dayFirst: false, notable: true, rarity: "common" })).toBe("card");
    expect(chooseCelebration({ dayFirst: false, notable: false, rarity: "epic" })).toBe("card");
    expect(chooseCelebration({ dayFirst: false, notable: false, rarity: "legendary" })).toBe("card");
  });

  it("shows the toast for every other first", () => {
    for (const rarity of ["common", "uncommon", "rare"] as const) {
      expect(chooseCelebration({ dayFirst: false, notable: false, rarity })).toBe("toast");
    }
  });
});

describe("takeDayFirst", () => {
  const session = new Map<string, string>();
  /** A fresh copy of the module, as after a reload or a tab restore: sessionStorage is kept, memory is not. */
  const load = async () => {
    vi.resetModules();
    return (await import("./celebrate.ts")).takeDayFirst;
  };

  beforeEach(() => {
    session.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 1, 9)); // local time, like localDay
    vi.stubGlobal("window", {
      sessionStorage: { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v) },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is true once per local day, across reloads of the tab", async () => {
    let take = await load();
    expect(take()).toBe(true);
    expect(take()).toBe(false);
    take = await load();
    expect(take()).toBe(false);
    vi.setSystemTime(new Date(2026, 11, 1, 23, 59));
    expect(take()).toBe(false);
    vi.setSystemTime(new Date(2026, 11, 2, 0, 1)); // the tab is still open the next day
    expect(take()).toBe(true);
    expect(take()).toBe(false);
    expect(session.get("ia:wfSeen")).toBe("2026-12-02");
  });

  it('does not count the "1" an older build stored', async () => {
    session.set("ia:wfSeen", "1");
    const take = await load();
    expect(take()).toBe(true);
    expect(take()).toBe(false);
  });

  it("still gives one card a day when nothing can be stored", async () => {
    vi.stubGlobal("window", {});
    const take = await load();
    expect(take()).toBe(true);
    expect(take()).toBe(false);
    vi.setSystemTime(new Date(2026, 11, 2, 9));
    expect(take()).toBe(true);
  });
});
