// The dev fake's custom sort: POST /api/sort (whole library, ids, validation, the ?fake=errors
// rotation) and the combine piggyback, all scored by the shared mock scorer. And ?fake=forgets,
// the one mode whose bootstrap carries `saveLab` ("Not saved"), and the ?fake=jar modes, whose
// bootstrap carries `jar` and whose player endpoint answers the two Night Jar actions, and the
// ?fake=ask-… modes, whose bootstrap carries `ask` and whose player endpoint answers the Ask's three.
import { afterEach, describe, expect, it, vi } from "vitest";
import { SORT_RUBRIC, type BootstrapResponse, type CombineResponse, type PlayerResponse, type SortRequest, type SortResponse, type SortSpec } from "../../shared/api.ts";
import { addDays, localDay } from "../../shared/dates.ts";
import { mockSortScores } from "../../shared/mockSort.ts";
import type { Transport } from "../lib/api.ts";

let transport: Transport | null = null;
vi.mock("../lib/api.ts", () => ({ setTransport: (t: Transport) => (transport = t) }));

const WEATHER: SortSpec = { kind: "rank", prompt: "weather" };

async function load(mode: string) {
  vi.resetModules();
  transport = null;
  vi.stubGlobal("location", { search: `?fake=${mode}` });
  vi.stubGlobal("window", {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  // Only the fake's latency sleeps are faked; Response bodies keep their real scheduling.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { installFakeApi } = await import("./fakeApi.ts");
  installFakeApi();
}

async function call<T>(path: string, body: unknown): Promise<{ status: number; body: T }> {
  const p = transport!(path, { method: "POST", body: JSON.stringify(body) });
  await vi.advanceTimersByTimeAsync(3_000);
  const res = await p;
  return { status: res.status, body: (await res.json()) as T };
}

const library = async () => (await call<BootstrapResponse>("/api/bootstrap", { clientDate: "2026-11-07" })).body.library;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fake /api/sort", () => {
  it("scores the whole library with the shared mock scorer", async () => {
    await load("rich");
    const lib = await library();
    const { status, body } = await call<SortResponse>("/api/sort", { spec: WEATHER } satisfies SortRequest);
    expect(status).toBe(200);
    expect(body.engine).toBe(`fake/${SORT_RUBRIC}`); // the real rubric, so mirrors key it like a real response
    expect(new Set(body.ids)).toEqual(new Set(lib.map((e) => e.id)));
    expect(body.s).toHaveLength(body.ids.length);
    expect(body.g).toBeUndefined();
    expect(body.retry).toEqual([]);
    const name = new Map(lib.map((e) => [e.id, e.name]));
    expect(body.s).toEqual(mockSortScores(WEATHER, body.ids.map((id) => ({ id, name: name.get(id)! }))).map((x) => x.s));
    const top = body.ids.map((id, i) => [name.get(id)!, body.s[i]!] as const).sort((a, b) => b[1] - a[1]).slice(0, 4);
    expect(new Set(top.map((t) => t[0]))).toEqual(new Set(["Mist", "Cloud", "Lightning", "Rainbow"]));
  });

  it("groups get aligned g/n; ids are deduped and unowned ones dropped silently", async () => {
    await load("rich");
    const lib = await library();
    const [a, b] = [lib[0]!.id, lib[1]!.id];
    const { body } = await call<SortResponse>("/api/sort", {
      spec: { kind: "groups", groups: ["Weather", "Space"] },
      ids: [a, b, a, "1999999999999999999"],
    } satisfies SortRequest);
    expect(body.ids).toEqual([a, b]);
    expect(body.g).toHaveLength(2);
    expect(body.n).toHaveLength(2);
    expect(body.retry).toEqual([]);
  });

  it("rejects a spec the server would reject", async () => {
    await load("rich");
    const { status, body } = await call<{ error: string }>("/api/sort", { spec: { kind: "groups", groups: ["Weather", "Other"] } });
    expect(status).toBe(400);
    expect(body.error).toBe("bad_request");
  });

  it("?fake=errors rotates rate_limited, ai_unavailable, budget_exhausted, then succeeds", async () => {
    await load("errors");
    const seen = [];
    for (let i = 0; i < 4; i++) {
      const { status, body } = await call<{ error?: string; retryAfterMs?: number }>("/api/sort", { spec: WEATHER });
      seen.push([status, body.error ?? "ok", body.retryAfterMs]);
    }
    expect(seen).toEqual([
      [429, "rate_limited", 8_000],
      [503, "ai_unavailable", undefined],
      [503, "budget_exhausted", 60_000],
      [200, "ok", undefined],
    ]);
  });
});

describe("fake /api/combine with a custom sort", () => {
  it("scores a discovery that is new for the player, and only then", async () => {
    await load("");
    const lib = await library();
    const id = (n: string) => lib.find((e) => e.name === n)!.id;
    const ids = [id("Water"), id("Fire")];
    const first = await call<CombineResponse>("/api/combine", { ids, clientDate: "2026-11-07", sort: WEATHER });
    expect(first.body.result.name).toBe("Steam");
    expect(first.body.newForPlayer).toBe(true);
    expect(first.body.sortScore).toEqual(mockSortScores(WEATHER, [{ id: first.body.result.id, name: "Steam" }])[0]);
    const again = await call<CombineResponse>("/api/combine", { ids, clientDate: "2026-11-07", sort: WEATHER });
    expect(again.body.newForPlayer).toBe(false);
    expect(again.body.sortScore).toBeUndefined();
    const plain = await call<CombineResponse>("/api/combine", { ids: [id("Earth"), id("Water")], clientDate: "2026-11-07" });
    expect(plain.body.newForPlayer).toBe(true);
    expect(plain.body.sortScore).toBeUndefined();
  });
});

describe("fake /api/bootstrap and saveLab", () => {
  const boot = async () => (await call<BootstrapResponse>("/api/bootstrap", { clientDate: "2026-12-14" })).body;

  it("?fake=forgets is a new player on a computer that forgets it, in the treatment arm", async () => {
    await load("forgets");
    const res = await boot();
    expect(res.saveLab).toEqual({ arm: "treatment", forgets: true });
    expect(res.library).toHaveLength(5);
  });

  it("every other mode sends none, like a server from before the experiment", async () => {
    for (const mode of ["", "rich"]) {
      await load(mode);
      expect(await boot()).not.toHaveProperty("saveLab");
    }
  });
});

describe("the fake's Night Jar", () => {
  type JarAnswer = Extract<PlayerResponse, { action: "jar-set" | "jar-open" }>;
  const TODAY = localDay();
  const TOMORROW = addDays(TODAY, 1);
  const boot = async () => (await call<BootstrapResponse>("/api/bootstrap", { clientDate: TODAY })).body;
  const idOf = (res: BootstrapResponse, name: string) => res.library.find((e) => e.name === name)!.id;

  it("?fake=jar is a player with more than 25 elements and an empty jar; no other mode has a jar", async () => {
    await load("jar");
    const res = await boot();
    expect(res.jar).toEqual({ planted: null, setDay: null });
    expect(res.library.length).toBeGreaterThanOrEqual(25);
    expect(res).not.toHaveProperty("school");
    for (const mode of ["", "rich", "forgets"]) {
      await load(mode);
      expect(await boot()).not.toHaveProperty("jar");
      const { status, body } = await call<{ error: string }>("/api/player", { action: "jar-open", clientDate: TODAY });
      expect([status, body.error]).toEqual([404, "not_found"]);
    }
  });

  it("planting gives one new element at once and the growing jar, which opens on a later day with three more", async () => {
    await load("jar");
    const before = await boot();
    const steam = idOf(before, "Steam");
    const set = await call<JarAnswer>("/api/player", { action: "jar-set", id: steam, clientDate: TODAY });
    expect(set.status).toBe(200);
    expect(set.body.jar).toMatchObject({ planted: { id: steam, name: "Steam" }, setDay: TODAY });
    expect(set.body.granted).toHaveLength(1);
    expect(before.library.some((e) => e.id === set.body.granted[0]!.id)).toBe(false);
    // A second planting is refused, and so is opening on the day it was planted.
    expect((await call("/api/player", { action: "jar-set", id: steam, clientDate: TODAY })).status).toBe(400);
    expect((await call("/api/player", { action: "jar-open", clientDate: TODAY })).status).toBe(400);
    expect((await boot()).jar).toMatchObject({ planted: { id: steam }, setDay: TODAY });
    const open = await call<JarAnswer>("/api/player", { action: "jar-open", clientDate: TOMORROW });
    expect(open.status).toBe(200);
    expect(open.body.jar).toEqual({ planted: null, setDay: null });
    expect(open.body.granted).toHaveLength(3);
    const after = await boot();
    expect(after.library).toHaveLength(before.library.length + 4);
    expect(after.jar).toEqual({ planted: null, setDay: null });
    // Nothing is growing now.
    expect((await call("/api/player", { action: "jar-open", clientDate: TOMORROW })).status).toBe(400);
  });

  it("nothing grows from Air: the jar stays empty and gives nothing", async () => {
    await load("jar");
    const res = await boot();
    const set = await call<JarAnswer>("/api/player", { action: "jar-set", id: idOf(res, "Air"), clientDate: TODAY });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ jar: { planted: null, setDay: null }, granted: [] });
    expect((await boot()).library).toHaveLength(res.library.length);
  });

  it("refuses an element the player does not have", async () => {
    await load("jar");
    await boot();
    expect((await call("/api/player", { action: "jar-set", id: "1999999999999999999", clientDate: TODAY })).status).toBe(400);
  });

  it("?fake=jar-ready starts with Steam planted yesterday, ready to open", async () => {
    await load("jar-ready");
    const res = await boot();
    expect(res.jar).toMatchObject({ planted: { name: "Steam" }, setDay: addDays(TODAY, -1) });
    const open = await call<JarAnswer>("/api/player", { action: "jar-open", clientDate: TODAY });
    expect(open.body.granted).toHaveLength(3);
  });

  it("?fake=jar-24 is one element short of the jar, and too small to plant", async () => {
    await load("jar-24");
    const res = await boot();
    expect(res.library).toHaveLength(24);
    expect(res.jar).toEqual({ planted: null, setDay: null });
    expect((await call("/api/player", { action: "jar-set", id: idOf(res, "Steam"), clientDate: TODAY })).status).toBe(400);
  });
});

describe("the fake's Ask", () => {
  const boot = async () => (await call<BootstrapResponse>("/api/bootstrap", { clientDate: localDay() })).body;

  it("?fake=ask-a … ask-d is a returning player with 60 discoveries, asked in that arm; no other mode is asked", async () => {
    for (const arm of ["a", "b", "c", "d"] as const) {
      await load(`ask-${arm}`);
      const res = await boot();
      expect(res.ask).toEqual({ arm });
      expect(res.library.filter((e) => !e.starter)).toHaveLength(60);
      const days = (Date.now() - Date.parse(res.player.createdAt)) / 86_400_000;
      expect(days).toBeGreaterThan(4.9);
      expect(days).toBeLessThan(5.1);
    }
    for (const mode of ["", "rich", "keep", "ask-e"]) {
      await load(mode);
      expect(await boot()).not.toHaveProperty("ask");
      const { status } = await call<{ error: string }>("/api/player", { action: "ask-shown", clientDate: localDay() });
      expect(status).toBe(404);
    }
  });

  it("answers ask-shown first: true once, then false, takes one answer, and stops offering", async () => {
    await load("ask-b");
    const shown = async () => (await call<PlayerResponse>("/api/player", { action: "ask-shown", clientDate: localDay() })).body;
    expect(await shown()).toEqual({ ok: true, action: "ask-shown", first: true });
    expect(await shown()).toEqual({ ok: true, action: "ask-shown", first: false });
    expect(await boot()).not.toHaveProperty("ask");
    expect((await call("/api/player", { action: "ask-sent", clientDate: localDay() })).status).toBe(400);
    expect((await call("/api/player", { action: "ask-sent", clientDate: localDay(), chip: "show" })).status).toBe(200);
    expect((await call("/api/player", { action: "ask-dismiss", how: "close" })).status).toBe(404);
  });
});
