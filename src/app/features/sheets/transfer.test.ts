// The two lab key requests behind the Stats card, the welcome sheet's boxes and the Save card:
// asking for the player's own key, and opening a lab with a typed one (which the next page load
// counts as saved on a browser that was told its computer forgets, lib/saveLab.ts; any other
// browser's storage is left as it was before "Not saved").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerAction } from "../../../shared/api.ts";

type Mods = { transfer: typeof import("./transfer.ts"); saveLab: typeof import("../../lib/saveLab.ts") };

let m: Mods;
let local: Map<string, string>;
let session: Map<string, string>;
let reload: ReturnType<typeof vi.fn>;
let gtag: ReturnType<typeof vi.fn>;
/** What the server answers the next /api/player call with: a body and status, or an Error for a dropped connection. */
let answer: { status: number; body: unknown } | Error;
let sent: PlayerAction[];

const storage = (s: Map<string, string>) => ({
  getItem: (k: string) => s.get(k) ?? null,
  setItem: (k: string, v: string) => void s.set(k, v),
  removeItem: (k: string) => void s.delete(k),
});

beforeEach(async () => {
  vi.resetModules();
  local = new Map([["ia:canvas", "[]"]]);
  session = new Map([["ia:undo", "[]"]]);
  reload = vi.fn();
  gtag = vi.fn();
  sent = [];
  vi.stubGlobal("window", { localStorage: storage(local), sessionStorage: storage(session), gtag });
  vi.stubGlobal("location", { reload });
  const api = await import("../../lib/api.ts");
  m = { transfer: await import("./transfer.ts"), saveLab: await import("../../lib/saveLab.ts") };
  api.setTransport(async (_path, init) => {
    sent.push(JSON.parse(String(init.body)) as PlayerAction);
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => vi.unstubAllGlobals());

const KEY = ["COMET", "OTTER", "LAVA", "MOON"];
const stored = () => JSON.stringify([...local, ...session]);

describe("asking for the lab key", () => {
  it("resolves with the four words, and keeps them out of storage and analytics", async () => {
    answer = { status: 200, body: { ok: true, action: "lab-key", words: KEY } };
    expect(await m.transfer.requestLabKey()).toEqual({ words: KEY });
    expect(sent).toEqual([{ action: "lab-key" }]);
    for (const word of KEY) expect(stored()).not.toContain(word);
    expect(gtag).not.toHaveBeenCalled();
  });

  it("resolves with a sentence to show when the server cannot be reached", async () => {
    answer = new TypeError("Failed to fetch");
    expect(await m.transfer.requestLabKey()).toEqual({ error: "Couldn't reach the server. Check your connection." });
    answer = { status: 429, body: { error: "rate_limited", message: "Easy there." } };
    expect(await m.transfer.requestLabKey()).toEqual({ error: "Too many tries. Wait a minute and try again." });
  });

  it("resolves with the plain sentence for any other failure", async () => {
    for (const status of [500, 403, 404]) {
      answer = { status, body: { error: status === 500 ? "server_error" : status === 403 ? "forbidden" : "not_found", message: "no" } };
      expect(await m.transfer.requestLabKey()).toEqual({ error: "Couldn't get your lab key. Try again." });
    }
  });
});

describe("opening a lab with a typed key", () => {
  it("on a computer that forgets: marks the entry for the next load, then reloads from a clean workbench", async () => {
    m.saveLab.noteForgets();
    answer = { status: 200, body: { ok: true, action: "redeem-key" } };
    await m.transfer.switchWithLabKey(KEY);
    expect(sent).toEqual([{ action: "redeem-key", words: KEY }]);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(local.get("ia:onboarded")).toBe("1");
    expect(local.has("ia:canvas")).toBe(false);
    expect(session.has("ia:undo")).toBe(false);
    // The mark holds no word; the next page load reads it once (state/game.ts).
    for (const word of KEY) expect(stored()).not.toContain(word);
    expect(gtag.mock.calls).toEqual([["event", "lab_key", { action: "redeem" }]]);
    expect(session.get("ia:saveEntry")).toBe("1");
    expect(m.saveLab.takeKeyEntry()).toBe(true);
    expect(m.saveLab.takeKeyEntry()).toBe(false);
  });

  it("on any other computer: the same redeem and reload, and nothing more is written", async () => {
    answer = { status: 200, body: { ok: true, action: "redeem-key" } };
    await m.transfer.switchWithLabKey(KEY);
    expect(sent).toEqual([{ action: "redeem-key", words: KEY }]);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(gtag.mock.calls).toEqual([["event", "lab_key", { action: "redeem" }]]);
    // Storage is what a key entry left before "Not saved": the workbench cleared, onboarding done.
    expect([...local]).toEqual([["ia:onboarded", "1"]]);
    expect([...session]).toEqual([]);
    expect(m.saveLab.takeKeyEntry()).toBe(false);
  });

  it("a wrong key throws, marks nothing and does not reload", async () => {
    m.saveLab.noteForgets();
    answer = { status: 400, body: { error: "bad_request", message: "no" } };
    await expect(m.transfer.switchWithLabKey(["ZEBRA", "ZEBRA", "ZEBRA", "ZEBRA"])).rejects.toMatchObject({ code: "bad_request" });
    expect(reload).not.toHaveBeenCalled();
    expect(m.saveLab.takeKeyEntry()).toBe(false);
    expect(m.transfer.labKeyFailureText(await m.transfer.switchWithLabKey(KEY).catch((e: unknown) => e))).toBe(m.transfer.LAB_KEY_WRONG_TEXT);
  });

  it("a transfer code is not a lab key: it marks nothing", async () => {
    m.saveLab.noteForgets();
    answer = { status: 200, body: { ok: true, action: "redeem" } };
    await m.transfer.switchToPlayer("1.1.abc");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(m.saveLab.takeKeyEntry()).toBe(false);
  });
});
