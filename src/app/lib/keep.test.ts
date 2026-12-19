// "Keep": which device gets which offer, when each is due, that each comes once per player on a
// browser, the ?b=1 address, and the browser's install offer. Storage is fresh memory each test.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canInstall,
  isKeptLoad,
  isKeptSearch,
  KEEP_CARD_AT,
  KEEP_COPY,
  KEEP_OFFER_AT,
  keepCardDue,
  keepDevice,
  keepOfferDue,
  keepOfferText,
  keepShown,
  markKeepShown,
  promptInstall,
  resetKeepForTests,
  watchInstall,
  withKeepParam,
  withoutKeepParam,
  type BeforeInstallPromptEvent,
  type KeepContext,
} from "./keep.ts";
import { KEYS } from "./storage.ts";

const UA = {
  chromebook: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  ipadSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  ipad: "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  bot: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
};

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

let local: Storage;
beforeEach(() => {
  local = memoryStorage();
  vi.stubGlobal("window", { localStorage: local, sessionStorage: memoryStorage() });
  resetKeepForTests();
});
afterEach(() => vi.unstubAllGlobals());

describe("the device", () => {
  it("a Chromebook gets the card; Android, Windows and a Mac the install toast", () => {
    expect(keepDevice(UA.chromebook, 10)).toBe("school"); // a touch Chromebook too
    expect(keepDevice(UA.chromebook, 0)).toBe("school");
    expect(keepDevice(UA.android, 5)).toBe("home");
    expect(keepDevice(UA.windows, 0)).toBe("home");
    expect(keepDevice(UA.windows, 10)).toBe("home"); // a touch laptop
    expect(keepDevice(UA.mac, 0)).toBe("home");
  });

  it("an iPad (Safari calls itself a Mac, with touch) and an iPhone get nothing, and so does anything else", () => {
    expect(keepDevice(UA.ipadSafari, 5)).toBe("none");
    expect(keepDevice(UA.ipad, 5)).toBe("none");
    expect(keepDevice(UA.iphone, 5)).toBe("none");
    expect(keepDevice(UA.linux, 0)).toBe("none");
    expect(keepDevice(UA.bot, 0)).toBe("none");
    expect(keepDevice("", 0)).toBe("none");
  });
});

describe("the card is due", () => {
  const due = (over: Partial<Parameters<typeof keepCardDue>[0]> = {}) =>
    keepCardDue({ keep: true, forgets: false, device: "school", standalone: false, shown: false, firstDay: true, foundBefore: 14, foundAfter: 15, mine: 20, ...over });

  it("at the 15th discovery of the first day, on a Chromebook of the treatment arm", () => {
    expect(KEEP_CARD_AT).toBe(15);
    expect(due()).toBe(true);
    expect(due({ foundBefore: 13, foundAfter: 14 })).toBe(false);
    expect(due({ foundBefore: 15, foundAfter: 16 })).toBe(false); // past it: once is at the 15th
    expect(due({ foundBefore: 14, foundAfter: 16 })).toBe(true); // two at once still cross it
  });

  it("never at or after the jar's moment (the library's 25th element)", () => {
    expect(due({ mine: 24 })).toBe(true);
    expect(due({ mine: 25 })).toBe(false);
  });

  it("not for the control arm, a computer that forgets, another day, an installed app, a second time or another device", () => {
    expect(due({ keep: false })).toBe(false);
    expect(due({ forgets: true })).toBe(false);
    expect(due({ firstDay: false })).toBe(false);
    expect(due({ standalone: true })).toBe(false);
    expect(due({ shown: true })).toBe(false);
    expect(due({ device: "home" })).toBe(false);
    expect(due({ device: "none" })).toBe(false);
  });
});

describe("the install toast is due", () => {
  const due = (over: Partial<KeepContext & { canInstall: boolean; mine: number }> = {}) =>
    keepOfferDue({ keep: true, forgets: false, device: "home", standalone: false, shown: false, canInstall: true, mine: 30, ...over });

  it("from 30 elements, on a home device of the treatment arm whose browser offers to install", () => {
    expect(KEEP_OFFER_AT).toBe(30);
    expect(due()).toBe(true);
    expect(due({ mine: 29 })).toBe(false);
    expect(due({ mine: 140 })).toBe(true); // the browser offered later: the next discovery
    expect(due({ canInstall: false })).toBe(false);
  });

  it("not for the control arm, a computer that forgets, an installed app, a second time, a Chromebook or an iPad", () => {
    expect(due({ keep: false })).toBe(false);
    expect(due({ forgets: true })).toBe(false);
    expect(due({ standalone: true })).toBe(false);
    expect(due({ shown: true })).toBe(false);
    expect(due({ device: "school" })).toBe(false);
    expect(due({ device: "none" })).toBe(false);
  });
});

describe("once per player", () => {
  it("remembers each offer for each player apart", () => {
    expect(keepShown("card", "p1")).toBe(false);
    markKeepShown("card", "p1");
    expect(keepShown("card", "p1")).toBe(true);
    expect(keepShown("offer", "p1")).toBe(false);
    expect(keepShown("card", "p2")).toBe(false);
    markKeepShown("offer", "p2");
    expect(JSON.parse(local.getItem(KEYS.keep)!)).toEqual({ card: ["p1"], offer: ["p2"] });
  });

  it("keeps the newest 20 players, and reads garbage as nothing shown", () => {
    for (let i = 0; i < 25; i++) markKeepShown("card", `p${i}`);
    expect(keepShown("card", "p4")).toBe(false);
    expect(keepShown("card", "p5")).toBe(true);
    expect(keepShown("card", "p24")).toBe(true);
    local.setItem(KEYS.keep, "not json");
    expect(keepShown("card", "p24")).toBe(false);
    local.setItem(KEYS.keep, JSON.stringify({ card: "p1", offer: [3, "p1"] }));
    expect(keepShown("card", "p1")).toBe(false);
    expect(keepShown("offer", "p1")).toBe(true);
  });
});

describe("the address", () => {
  it("adds ?b=1 and takes it away again, keeping the rest", () => {
    expect(withKeepParam("https://alchemy.test/")).toBe("/?b=1");
    expect(withKeepParam("https://alchemy.test/?utm_source=x#top")).toBe("/?utm_source=x&b=1#top");
    expect(withoutKeepParam("https://alchemy.test/?utm_source=x&b=1#top")).toBe("/?utm_source=x#top");
    expect(withoutKeepParam("https://alchemy.test/?b=1")).toBe("/");
    expect(withoutKeepParam("https://alchemy.test/?utm_source=x")).toBeNull();
  });

  it("only b=1 is the mark", () => {
    expect(isKeptSearch("?b=1")).toBe(true);
    expect(isKeptSearch("?x=2&b=1")).toBe(true);
    expect(isKeptSearch("?b=0")).toBe(false);
    expect(isKeptSearch("?bb=1")).toBe(false);
    expect(isKeptSearch("")).toBe(false);
  });

  it("a reload is never a bookmark return, though the card's address carries b=1", () => {
    expect(isKeptLoad("?b=1", "navigate")).toBe(true);
    expect(isKeptLoad("?b=1", undefined)).toBe(true);
    expect(isKeptLoad("?b=1", "back_forward")).toBe(true);
    expect(isKeptLoad("?b=1", "reload")).toBe(false);
    expect(isKeptLoad("", "navigate")).toBe(false);
  });

  it("the toast says home screen on Android and this computer on Windows and Mac", () => {
    expect(keepOfferText(UA.android)).toBe("Put Infinite Alchemy on your home screen");
    expect(keepOfferText(UA.windows)).toBe("Put Infinite Alchemy on this computer");
    expect(keepOfferText(UA.mac)).toBe("Put Infinite Alchemy on this computer");
  });

  it("the copy is the card's and the toast's, as a child reads it", () => {
    expect(KEEP_COPY.cardTitle).toBe("Keep your lab one key away");
    expect(KEEP_COPY.cardText).toBe("Press Ctrl + D to bookmark it. Next time, open the bookmark.");
    expect(KEEP_COPY.offerText).toBe("Put Infinite Alchemy on your home screen");
    expect(KEEP_COPY.offerTextComputer).toBe("Put Infinite Alchemy on this computer");
    expect(KEEP_COPY.offerAction).toBe("Add");
  });
});

describe("the browser's install offer", () => {
  /** A stand-in for Chromium's event; `answer` is what the player picks in the dialog. */
  function fakePrompt(answer: "accepted" | "dismissed" | "throws" = "dismissed") {
    const e = new Event("beforeinstallprompt", { cancelable: true }) as BeforeInstallPromptEvent;
    const prompt = vi.fn(async () => {
      if (answer === "throws") throw new DOMException("not allowed", "NotAllowedError");
    });
    Object.assign(e, { prompt, userChoice: Promise.resolve({ outcome: answer === "throws" ? "dismissed" : answer }) });
    return { e, prompt };
  }

  it("is kept but never held back: the browser's own bar shows as it always has", async () => {
    const target = new EventTarget();
    watchInstall(target as unknown as Window);
    watchInstall(target as unknown as Window); // idempotent
    expect(canInstall()).toBe(false);
    const { e, prompt } = fakePrompt("accepted");
    target.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(canInstall()).toBe(true);
    expect(await promptInstall()).toBe("accepted");
    expect(prompt).toHaveBeenCalledOnce();
    expect(canInstall()).toBe(false); // an offer prompts once
    expect(await promptInstall()).toBe("failed");
  });

  it("reports a dismissed or refused dialog, and an install ends the offer", async () => {
    const target = new EventTarget();
    watchInstall(target as unknown as Window);
    target.dispatchEvent(fakePrompt("dismissed").e);
    expect(await promptInstall()).toBe("dismissed");
    target.dispatchEvent(fakePrompt("throws").e);
    expect(await promptInstall()).toBe("failed");
    target.dispatchEvent(fakePrompt().e);
    target.dispatchEvent(new Event("appinstalled"));
    expect(canInstall()).toBe(false);
  });
});
