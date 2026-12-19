// The Night Jar's copy, exactly as the child reads it, and its pure decisions: whether the jar
// shows (never on a computer that forgets a lab that is not saved), its state on a given local
// day, what a tap, a dropped tile and a press on the popover do, what a failed request says, and
// its GA events by device.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ElementDTO, JarState } from "../../shared/api.ts";
import { JAR_GROWS, JAR_MIN_LIBRARY } from "../../shared/jar.ts";
import { ApiFailure } from "./api.ts";
import { JAR_COPY, jarCaption, jarDrop, jarFailure, jarFrom, jarKept, jarLabel, jarPopover, jarShows, jarTap, jarView, pressClosesPopover, type JarView } from "./nightJar.ts";
import { NO_SAVE_LAB, type SaveLabState } from "./saveLab.ts";

const STEAM: ElementDTO = { id: "10", name: "Steam", emoji: "♨️", img: "/img/steam.webp", art: "ready", description: null, notable: false, depth: 1, rarity: "common", starter: false };
const EMPTY: JarState = { planted: null, setDay: null };
const PLANTED: JarState = { planted: STEAM, setDay: "2026-12-16" };

describe("the Night Jar's words", () => {
  it("reads exactly as written", () => {
    expect(JAR_COPY.goalLine).toBe("New in your lab: the Night Jar.");
    expect(JAR_COPY.title).toBe("Night Jar");
    expect(JAR_COPY.empty).toBe("Drop an element in");
    expect(JAR_COPY.about).toBe("Night Jar. Drop one of your elements in. It grows new elements while you are away, ready tomorrow.");
    expect(JAR_COPY.planted("Steam")).toBe("Steam is growing in the Night Jar. 3 more new elements tomorrow.");
    expect(JAR_COPY.growing).toBe("Ready tomorrow");
    expect(JAR_COPY.refused("Steam")).toBe("Steam will not grow. Try another element.");
    expect(JAR_COPY.waiting("Steam")).toBe("Steam is growing. Open the jar tomorrow for 3 new elements. It waits for you as long as you need.");
    expect(JAR_COPY.ready).toBe("Ready: tap to open");
    expect(JAR_COPY.readyToast).toBe("Your Night Jar is ready.");
    expect(JAR_COPY.open).toBe("Open");
    expect(JAR_COPY.nothing).toBe("The jar was empty this time. Try another element.");
  });

  it("names the number the jar grows, which is three", () => {
    expect(JAR_GROWS).toBe(3);
    expect(JAR_COPY.planted("Mud")).toContain(`${JAR_GROWS} more new elements`);
    expect(JAR_COPY.waiting("Mud")).toContain(`for ${JAR_GROWS} new elements`);
  });

  it("has no em dash, arrow or countdown in any line", () => {
    const lines = Object.values(JAR_COPY).map((v) => (typeof v === "function" ? v("Steam") : v));
    for (const line of lines) expect(line).not.toMatch(/[—→←]|\d+\s*(s|sec|min|h)\b/);
  });
});

describe("the jar a bootstrap response carries", () => {
  it("is absent when the server sends none, or something that is not a jar", () => {
    for (const sent of [undefined, null, "yes", 1, true]) expect(jarFrom(sent)).toBeNull();
  });

  it("is the empty jar or the growing one, as sent", () => {
    expect(jarFrom(EMPTY)).toEqual(EMPTY);
    expect(jarFrom(PLANTED)).toEqual(PLANTED);
  });

  it("is empty without a planted element, and growing without a day when the day is missing", () => {
    expect(jarFrom({})).toEqual(EMPTY);
    expect(jarFrom({ planted: null, setDay: "2026-12-16" })).toEqual(EMPTY);
    expect(jarFrom({ planted: "Steam", setDay: "2026-12-16" })).toEqual(EMPTY);
    expect(jarFrom({ planted: STEAM })).toEqual({ planted: STEAM, setDay: null });
    expect(jarFrom({ planted: STEAM, setDay: 20261216 })).toEqual({ planted: STEAM, setDay: null });
  });
});

describe("whether the jar shows", () => {
  /** What the browser knows about this computer and this lab ("Not saved", lib/saveLab.ts). */
  const lab = (forgets: boolean, saved: boolean, arm: SaveLabState["arm"] = null): SaveLabState => ({ arm, forgets, saved, entered: false });
  const ARMS: SaveLabState["arm"][] = ["treatment", "control", null];

  it("needs a jar from the server and a library of 25", () => {
    expect(JAR_MIN_LIBRARY).toBe(25);
    expect(jarShows(null, 500, NO_SAVE_LAB)).toBe(false);
    expect(jarShows(EMPTY, 24, NO_SAVE_LAB)).toBe(false);
    expect(jarShows(EMPTY, 25, NO_SAVE_LAB)).toBe(true);
    expect(jarShows(PLANTED, 26, NO_SAVE_LAB)).toBe(true);
    // A growing jar of a lab that went back under 25 (a reset) waits unseen.
    expect(jarShows(PLANTED, 5, NO_SAVE_LAB)).toBe(false);
  });

  it("does not show on a computer that forgets its lab while the lab is not saved: tomorrow's elements would never come", () => {
    // The four combinations of "this computer forgets" and "this lab is saved here".
    expect(jarKept(lab(false, false))).toBe(true); // a computer that was never flagged
    expect(jarKept(lab(false, true))).toBe(true);
    expect(jarKept(lab(true, false))).toBe(false); // the lab is gone at sign-out
    expect(jarKept(lab(true, true))).toBe(true); // its key brings it back: the jar as anywhere
    for (const jar of [EMPTY, PLANTED]) {
      expect(jarShows(jar, 30, lab(false, false))).toBe(true);
      expect(jarShows(jar, 30, lab(false, true))).toBe(true);
      expect(jarShows(jar, 30, lab(true, false))).toBe(false);
      expect(jarShows(jar, 30, lab(true, true))).toBe(true);
    }
  });

  it("holds in either Not saved arm, and with none: the browser keeps the flag for all of them", () => {
    for (const arm of ARMS) {
      expect(jarShows(EMPTY, 30, lab(true, false, arm)), String(arm)).toBe(false);
      expect(jarShows(EMPTY, 30, lab(true, true, arm)), String(arm)).toBe(true);
      expect(jarShows(EMPTY, 30, lab(false, false, arm)), String(arm)).toBe(true);
      expect(jarShows(EMPTY, 30, lab(false, true, arm)), String(arm)).toBe(true);
    }
  });

  it("a saved lab still needs the jar and the 25 elements", () => {
    expect(jarShows(null, 500, lab(true, true))).toBe(false);
    expect(jarShows(EMPTY, 24, lab(true, true))).toBe(false);
  });
});

describe("the jar's state on a local day", () => {
  it("is empty, growing on the day it was planted, and ready on any later day", () => {
    expect(jarView(EMPTY, "2026-12-16")).toBe("empty");
    expect(jarView(PLANTED, "2026-12-16")).toBe("growing");
    expect(jarView(PLANTED, "2026-12-17")).toBe("ready");
    expect(jarView(PLANTED, "2027-03-01")).toBe("ready"); // it waits as long as it takes
  });

  it("is never ready before its day, or without one", () => {
    expect(jarView(PLANTED, "2026-12-15")).toBe("growing"); // a clock set back
    expect(jarView({ planted: STEAM, setDay: null }, "2026-12-17")).toBe("growing");
  });

  it("captions each state", () => {
    expect((["empty", "growing", "ready"] as JarView[]).map(jarCaption)).toEqual(["Drop an element in", "Ready tomorrow", "Ready: tap to open"]);
  });

  it("gives the button a spoken name that holds its visible caption", () => {
    expect(jarLabel("empty", null)).toBe("Night Jar. Drop an element in.");
    expect(jarLabel("growing", "Steam")).toBe("Night Jar. Steam is growing. Ready tomorrow.");
    expect(jarLabel("ready", "Steam")).toBe("Night Jar. Ready: tap to open.");
    for (const view of ["empty", "growing", "ready"] as JarView[]) {
      expect(jarLabel(view, "Steam")).toContain(JAR_COPY.title);
      expect(jarLabel(view, "Steam")).toContain(jarCaption(view));
    }
  });

  it("has a popover for the empty and the growing jar, and none for a ready one", () => {
    expect(jarPopover("empty", null)).toBe(JAR_COPY.about);
    expect(jarPopover("growing", "Steam")).toBe(JAR_COPY.waiting("Steam"));
    expect(jarPopover("ready", "Steam")).toBeNull();
  });
});

describe("a press while the popover is open", () => {
  it("closes it anywhere, the popover itself included", () => {
    expect(pressClosesPopover(false)).toBe(true);
  });

  it("leaves a press on the jar to the jar's own tap, which closes it", () => {
    expect(pressClosesPopover(true)).toBe(false);
    // That tap is the one jarTap calls `tell`: it turns the open popover off.
    expect(jarTap("empty", false, 0)).toBe("tell");
    expect(jarTap("growing", false, 0)).toBe("tell");
  });
});

describe("a tap on the jar", () => {
  it("does nothing while a request is on its way", () => {
    for (const view of ["empty", "growing", "ready"] as JarView[]) for (const n of [0, 1, 3]) expect(jarTap(view, true, n)).toBe("wait");
  });

  it("opens a ready jar, whatever is selected", () => {
    for (const n of [0, 1, 2]) expect(jarTap("ready", false, n)).toBe("open");
  });

  it("plants the one selected tile in an empty jar", () => {
    expect(jarTap("empty", false, 1)).toBe("plant");
  });

  it("tells about an empty jar with nothing selected, and about a growing one whatever is selected", () => {
    expect(jarTap("empty", false, 0)).toBe("tell");
    for (const n of [0, 1, 4]) expect(jarTap("growing", false, n)).toBe("tell");
  });

  it("takes one element at a time", () => {
    for (const n of [2, 3, 4]) expect(jarTap("empty", false, n)).toBe("one");
  });
});

describe("a tile released over the jar", () => {
  it("is planted in an empty jar, and only there", () => {
    expect(jarDrop("empty", false)).toBe("plant");
    expect(jarDrop("growing", false)).toBe("tell");
    expect(jarDrop("ready", false)).toBe("ready");
  });

  it("does nothing while a request is on its way", () => {
    for (const view of ["empty", "growing", "ready"] as JarView[]) expect(jarDrop(view, true)).toBe("wait");
  });
});

describe("a jar request that failed", () => {
  const fail = (code: ConstructorParameters<typeof ApiFailure>[0], status = 0) => new ApiFailure(code, "x", status);
  const QUIET = { hide: false, resync: false, reload: false };

  it("hides the jar on 404 (switched off, or no jar for this player)", () => {
    expect(jarFailure(fail("not_found", 404), true)).toEqual({ ...QUIET, text: "The Night Jar is closed for now.", hide: true });
  });

  it("asks for the jar's state again on 400 (the server's jar is not the one on screen)", () => {
    expect(jarFailure(fail("bad_request", 400), true)).toEqual({ ...QUIET, text: "The Night Jar changed. Take another look.", resync: true });
  });

  it("says so when the browser is offline", () => {
    for (const code of ["network", "timeout"] as const) {
      expect(jarFailure(fail(code), false)).toEqual({ ...QUIET, text: "You're offline. The Night Jar needs a connection." });
    }
  });

  it("is one plain sentence for a rate limit, a lost session and everything else", () => {
    expect(jarFailure(fail("rate_limited", 429), true)).toEqual({ ...QUIET, text: "The Night Jar needs a rest. Try again later." });
    expect(jarFailure(fail("unauthorized", 401), true)).toEqual({ ...QUIET, text: "Your session expired. Reload to keep playing.", reload: true });
    for (const e of [fail("network"), fail("timeout"), fail("server_error", 500), fail("forbidden", 403), new Error("boom"), "x"]) {
      expect(jarFailure(e, true)).toEqual({ ...QUIET, text: "The Night Jar did not answer. Try again." });
      expect(jarFailure(e, undefined)).toEqual({ ...QUIET, text: "The Night Jar did not answer. Try again." });
    }
    // Offline is only said for a request that got no answer.
    expect(jarFailure(fail("server_error", 500), false).text).toBe("The Night Jar did not answer. Try again.");
  });

  it("never hides the jar for anything but 404", () => {
    for (const e of [fail("bad_request", 400), fail("rate_limited", 429), fail("network"), fail("server_error", 503), fail("unauthorized", 401)]) {
      expect(jarFailure(e, true).hide).toBe(false);
    }
  });
});

describe("the GA events by device", () => {
  const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15";
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1";
  let gtag: ReturnType<typeof vi.fn>;
  /** A fresh copy of the module: a new page load. */
  const load = async () => {
    vi.resetModules();
    return import("./nightJar.ts");
  };
  const sent = () => gtag.mock.calls.filter((c) => c[0] === "event").map((c) => [c[1], c[2]]);

  beforeEach(() => {
    gtag = vi.fn();
    vi.stubGlobal("window", { gtag });
    vi.stubGlobal("navigator", { userAgent: IPAD, maxTouchPoints: 5 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("jar_shown goes once per page load, with the device, and only once the jar is drawn", async () => {
    const jar = await load();
    jar.jarShown(false); // on the page, not drawn (a phone on its side, the library sheet open)
    expect(sent()).toEqual([]);
    jar.jarShown(true);
    jar.jarShown(true);
    jar.jarShown(false);
    expect(sent()).toEqual([["jar_shown", { device: "ipad" }]]);
    // The next page load sends it again.
    vi.stubGlobal("navigator", { userAgent: IPHONE, maxTouchPoints: 5 });
    (await load()).jarShown(true);
    expect(sent()).toEqual([
      ["jar_shown", { device: "ipad" }],
      ["jar_shown", { device: "ios" }],
    ]);
  });

  it("jar_planted goes for each planting, with the device and nothing else", async () => {
    const jar = await load();
    jar.jarPlanted();
    jar.jarPlanted();
    expect(sent()).toEqual([
      ["jar_planted", { device: "ipad" }],
      ["jar_planted", { device: "ipad" }],
    ]);
  });

  it("never affects the game: without GA nothing is sent and nothing throws", async () => {
    vi.stubGlobal("window", {});
    const jar = await load();
    expect(() => {
      jar.jarShown(true);
      jar.jarPlanted();
    }).not.toThrow();
  });
});
