// "Not saved": when the save surfaces show, what the browser remembers for them, and what a
// bootstrap response changes. Each test runs over fresh memory Web Storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BootstrapResponse } from "../../shared/api.ts";
import {
  isLabSaved,
  markLabSaved,
  NO_SAVE_LAB,
  noteForgets,
  noteKeyEntry,
  readForgets,
  SAVE_COPY,
  saveArm,
  saveLabActive,
  saveLabAtBoot,
  saveLabAtRefresh,
  takeKeyEntry,
  welcomeBackText,
} from "./saveLab.ts";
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

let local: Storage;
let session: Storage;

beforeEach(() => {
  local = memoryStorage();
  session = memoryStorage();
  vi.stubGlobal("window", { localStorage: local, sessionStorage: session });
});
afterEach(() => vi.unstubAllGlobals());

const PLAYER = { id: "0b3e5a1c-7d2f-4c8e-9a6b-1f2e3d4c5a01", createdAt: "2026-12-14T00:00:00.000Z", legacy: false };
const res = (saveLab?: BootstrapResponse["saveLab"], id = PLAYER.id): Pick<BootstrapResponse, "player" | "saveLab"> => ({
  player: { ...PLAYER, id },
  ...(saveLab ? { saveLab } : {}),
});

describe("is the feature active", () => {
  it("needs both the stored flag and the treatment arm", () => {
    expect(saveLabActive({ forgets: true, arm: "treatment" })).toBe(true);
    expect(saveLabActive({ forgets: true, arm: "control" })).toBe(false);
    expect(saveLabActive({ forgets: false, arm: "treatment" })).toBe(false);
    expect(saveLabActive({ forgets: false, arm: "control" })).toBe(false);
  });

  it("is today's game without an arm, whatever the browser remembers", () => {
    expect(saveLabActive({ forgets: true, arm: null })).toBe(false);
    expect(saveLabActive({ forgets: false, arm: null })).toBe(false);
    expect(saveLabActive(NO_SAVE_LAB)).toBe(false);
  });

  it("reads the arm from a response, and none from an older server or an unknown value", () => {
    expect(saveArm(res({ arm: "treatment" }))).toBe("treatment");
    expect(saveArm(res({ arm: "control", forgets: true }))).toBe("control");
    expect(saveArm(res())).toBeNull();
    expect(saveArm({ saveLab: { arm: "holdout" } } as unknown as BootstrapResponse)).toBeNull();
  });
});

describe("what the browser remembers", () => {
  it("keeps `forgets` in localStorage, and nothing takes it back", () => {
    expect(readForgets()).toBe(false);
    noteForgets();
    expect(readForgets()).toBe(true);
    expect(local.getItem(KEYS.saveForgets)).toBe("1");
    expect(session.length).toBe(0);
    // A later response without it (every load after the one that created the player) changes nothing.
    expect(saveLabAtBoot(res({ arm: "treatment" })).forgets).toBe(true);
    expect(readForgets()).toBe(true);
  });

  it("remembers saved labs by player id", () => {
    expect(isLabSaved(PLAYER.id)).toBe(false);
    markLabSaved(PLAYER.id);
    markLabSaved(PLAYER.id);
    markLabSaved("another-player");
    expect(isLabSaved(PLAYER.id)).toBe(true);
    expect(isLabSaved("another-player")).toBe(true);
    expect(isLabSaved("a-third")).toBe(false);
    expect(JSON.parse(local.getItem(KEYS.saveLabs)!)).toEqual([PLAYER.id, "another-player"]);
  });

  it("keeps the newest 20 labs and survives garbage in storage", () => {
    for (let i = 0; i < 25; i++) markLabSaved(`p${i}`);
    expect(JSON.parse(local.getItem(KEYS.saveLabs)!)).toHaveLength(20);
    expect(isLabSaved("p4")).toBe(false);
    expect(isLabSaved("p24")).toBe(true);
    for (const junk of ["{not json", '"a string"', '{"p1":true}', '[1,null,"p9"]']) {
      local.setItem(KEYS.saveLabs, junk);
      expect(isLabSaved("p1")).toBe(false);
    }
    expect(isLabSaved("p9")).toBe(true); // the one string in the last list
    markLabSaved("p1");
    expect(JSON.parse(local.getItem(KEYS.saveLabs)!)).toEqual(["p9", "p1"]);
  });

  it("carries a lab key entry across the reload, once, in sessionStorage", () => {
    expect(takeKeyEntry()).toBe(false);
    noteKeyEntry();
    expect(session.getItem(KEYS.saveEntry)).toBe("1");
    expect(local.length).toBe(0);
    expect(takeKeyEntry()).toBe(true);
    expect(takeKeyEntry()).toBe(false);
    expect(session.length).toBe(0);
  });

  it("stores ids and flags only", () => {
    noteForgets();
    noteKeyEntry();
    markLabSaved(PLAYER.id);
    expect([...Array(local.length)].map((_, i) => local.key(i)).sort()).toEqual([KEYS.saveForgets, KEYS.saveLabs].sort());
    expect(local.getItem(KEYS.saveLabs)).toBe(JSON.stringify([PLAYER.id]));
    expect(session.getItem(KEYS.saveEntry)).toBe("1");
  });
});

describe("a page load's bootstrap response", () => {
  it("without saveLab is today's game and writes nothing", () => {
    expect(saveLabAtBoot(res())).toEqual(NO_SAVE_LAB);
    expect(local.length).toBe(0);
  });

  it("stores `forgets` when the response carries it, in either arm", () => {
    const treatment = saveLabAtBoot(res({ arm: "treatment", forgets: true }));
    expect(treatment).toEqual({ arm: "treatment", forgets: true, saved: false, entered: false });
    expect(saveLabActive(treatment)).toBe(true);
    expect(local.getItem(KEYS.saveForgets)).toBe("1");

    local.clear();
    const control = saveLabAtBoot(res({ arm: "control", forgets: true }));
    expect(control).toEqual({ arm: "control", forgets: true, saved: false, entered: false });
    expect(saveLabActive(control)).toBe(false);
    expect(local.getItem(KEYS.saveForgets)).toBe("1");
  });

  it("an arm alone (a computer that was never flagged) activates nothing", () => {
    const s = saveLabAtBoot(res({ arm: "treatment" }));
    expect(s).toEqual({ arm: "treatment", forgets: false, saved: false, entered: false });
    expect(saveLabActive(s)).toBe(false);
    expect(local.length).toBe(0);
  });

  it("the flag outlives the load that set it; the arm is the latest response's", () => {
    saveLabAtBoot(res({ arm: "treatment", forgets: true }));
    expect(saveLabActive(saveLabAtBoot(res({ arm: "treatment" })))).toBe(true);
    // A lab key can open a lab of the other arm, and an older server sends none.
    expect(saveLabActive(saveLabAtBoot(res({ arm: "control" }, "other")))).toBe(false);
    expect(saveLabActive(saveLabAtBoot(res(undefined)))).toBe(false);
    expect(readForgets()).toBe(true);
  });

  it("counts the lab as saved when a lab key has just opened it, and says so once", () => {
    noteKeyEntry();
    const first = saveLabAtBoot(res({ arm: "treatment" }, "opened-by-key"));
    expect(first).toMatchObject({ saved: true, entered: true });
    expect(isLabSaved("opened-by-key")).toBe(true);
    // The next load of the same lab: still saved, no second welcome.
    expect(saveLabAtBoot(res({ arm: "treatment" }, "opened-by-key"))).toMatchObject({ saved: true, entered: false });
    // Another player on this browser is not.
    expect(saveLabAtBoot(res({ arm: "treatment" }))).toMatchObject({ saved: false, entered: false });
  });

  it("is saved from the stored id on a later load", () => {
    markLabSaved(PLAYER.id);
    expect(saveLabAtBoot(res({ arm: "treatment" }))).toMatchObject({ saved: true, entered: false });
  });

  it("still applies to this page when storage cannot be written", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("denied");
      },
      get sessionStorage(): Storage {
        throw new Error("denied");
      },
    });
    const s = saveLabAtBoot(res({ arm: "treatment", forgets: true }));
    expect(s).toEqual({ arm: "treatment", forgets: true, saved: false, entered: false });
    expect(readForgets()).toBe(false);
  });
});

describe("a refresh on a new day", () => {
  const shown = { arm: "treatment", forgets: true, saved: true, entered: false } as const;

  it("follows the latest arm and keeps the rest", () => {
    expect(saveLabAtRefresh(shown, res({ arm: "treatment" }))).toEqual(shown);
    expect(saveLabAtRefresh(shown, res({ arm: "control" }))).toEqual({ ...shown, arm: "control" });
    // The experiment was switched off while the tab was open: back to today's game.
    const off = saveLabAtRefresh(shown, res());
    expect(off).toEqual({ ...shown, arm: null });
    expect(saveLabActive(off)).toBe(false);
  });

  it("keeps `forgets` if a response ever carries it", () => {
    const s = saveLabAtRefresh({ ...NO_SAVE_LAB, arm: "treatment" }, res({ arm: "treatment", forgets: true }));
    expect(s.forgets).toBe(true);
    expect(readForgets()).toBe(true);
  });
});

describe("copy", () => {
  it("reads exactly as written", () => {
    expect(SAVE_COPY.notice).toBe("This computer may forget your lab when you sign out. A lab key brings it back.");
    expect(SAVE_COPY.tip).toBe("This computer may forget your lab when you sign out.");
    expect(SAVE_COPY.tipAction).toBe("Save my lab");
  });

  it("the welcome back names the library size", () => {
    expect(welcomeBackText(6)).toBe("Welcome back! Your lab is here: 6 elements.");
    expect(welcomeBackText(1234)).toBe("Welcome back! Your lab is here: 1,234 elements.");
  });
});
