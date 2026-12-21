// Server-backed game state: the element catalog this client knows about, the player's
// library, stats, today's challenge, history, the "fresh from the lab" feed, where "Not
// saved" stands for this player and browser (lib/saveLab.ts), the Night Jar when the
// server sends one (lib/nightJar.ts), whether "Keep" may make its offer (lib/keep.ts), and
// whether the Ask may ask this load (lib/ask.ts).
// Elements are normalized by id so art updates touch exactly one record.
import { create } from "zustand";
import { identify, track } from "../lib/analytics.ts";
import {
  ACQ_MAX,
  latencyBand,
  type Acquisition,
  type AskArm,
  type BootEntry,
  type BootstrapHint,
  type BootstrapRequest,
  type BootstrapResponse,
  type ChallengeHistoryDay,
  type CombineResponse,
  type DailyChallengeDTO,
  type ElementDTO,
  type ElementId,
  type JarState,
  type LibraryEntry,
  type SchoolWall,
  type Stats,
  type Tier,
} from "../../shared/api.ts";
import { localDay } from "../../shared/dates.ts";
import { ApiFailure, bootstrap, newBootTrace, refreshBootstrap, type FailureCode } from "../lib/api.ts";
import { markLegacyImported, readLegacy, type LegacyState } from "../lib/legacy.ts";
import { WIDE_QUERY } from "../lib/hooks.ts";
import { keptEntry } from "../lib/keep.ts";
import { jarFrom, jarShows } from "../lib/nightJar.ts";
import { markLabSaved, NO_SAVE_LAB, saveLabActive, saveLabAtBoot, saveLabAtRefresh, type SaveLabState } from "../lib/saveLab.ts";
import { KEYS, readJSON } from "../lib/storage.ts";

export interface Owned {
  discoveredAt: string;
  first: boolean;
}

export interface GameState {
  status: "booting" | "ready" | "error";
  /** The server asked for proof-of-work; the worker is solving it. */
  powSolving: boolean;
  bootError: FailureCode | null;
  /** `player.id` is the public id (players.public_id), also the GA user_id. */
  player: BootstrapResponse["player"] | null;
  elements: Record<ElementId, ElementDTO>;
  owned: Record<ElementId, Owned>;
  stats: Stats;
  challenge: DailyChallengeDTO | null;
  history: ChallengeHistoryDay[];
  recent: ElementId[];
  /** Local day the loaded challenge belongs to. */
  day: string;
  /**
   * Set when this load adopted/imported 2023 progress (drives the one-time welcome-back notice).
   * `claimedElsewhere`: the legacy player is bound to another browser; this one got a copy of the elements.
   */
  legacyWelcome: { restored: number; claimedElsewhere?: boolean } | null;
  /**
   * "Your school today": set while this network counts as a school on the player's local day
   * (from bootstrap, then from each wall the sheet loads). `players` = alchemists mixing there.
   */
  school: { players: number } | null;
  /**
   * "Not saved" (lib/saveLab.ts): this player's arm from the latest bootstrap response, whether
   * this browser was told its computer forgets the player, whether the lab on screen is saved
   * here, and whether a lab key has just opened it. The save surfaces show only while saveActive.
   */
  saveLab: SaveLabState;
  /**
   * The Night Jar (lib/nightJar.ts), as the server last said it is: empty, or holding the
   * player's element since local day `setDay`. null: this page has no jar (the latest bootstrap
   * response carried none: the control arm, the jar switched off, an older server; or a jar
   * request answered 404). The jar is on the workbench only while jarActive, which also asks
   * `saveLab` whether this computer will still have the lab tomorrow.
   */
  jar: JarState | null;
  /**
   * "Keep" (lib/keep.ts): the latest bootstrap response carried `keep` (the treatment arm, not
   * created on a flagged network-day), so this page may make the offer its device gets.
   */
  keep: boolean;
  /**
   * The Ask (lib/ask.ts, state/ask.ts): this page load's bootstrap response carried `ask`, so the
   * player may be asked once, in this arm's wording, at a calm moment. null: not this load. A
   * refresh carries no `ask` and leaves it as it is.
   */
  ask: AskArm | null;
  /** "Others made yours" (lib/made.ts): how many others have made each of the player's world firsts. */
  made: Readonly<Record<ElementId, number>>;
  /** The lab secrets (lib/secrets.ts) are on: unless the server says they are switched off. */
  secrets: boolean;
}

const EMPTY_STATS: Stats = { known: 0, mine: 0, firsts: 0, challengesCompleted: 0, streak: { current: 0, best: 0 } };

export const useGame = create<GameState>(() => ({
  status: "booting",
  powSolving: false,
  bootError: null,
  player: null,
  elements: {},
  owned: {},
  stats: EMPTY_STATS,
  challenge: null,
  history: [],
  recent: [],
  day: localDay(),
  legacyWelcome: null,
  school: null,
  saveLab: NO_SAVE_LAB,
  jar: null,
  keep: false,
  ask: null,
  made: {},
  secrets: true,
}));

const ART_RANK: Record<ElementDTO["art"], number> = { missing: 0, blocked: 1, ready: 2 };

/** Merge a server copy of an element with what we have, never regressing art we already fetched. */
function mergeElement(prev: ElementDTO | undefined, next: ElementDTO): ElementDTO {
  if (!prev) return next;
  if (ART_RANK[prev.art] > ART_RANK[next.art]) return { ...next, art: prev.art, img: prev.img };
  return next;
}

function withElements(map: Record<ElementId, ElementDTO>, list: readonly ElementDTO[]): Record<ElementId, ElementDTO> {
  const out = { ...map };
  for (const el of list) out[el.id] = mergeElement(out[el.id], el);
  return out;
}

function matches(query: string): boolean {
  try {
    return window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

/** Running as an installed app (iOS home-screen apps also set navigator.standalone). */
export function isStandalone(): boolean {
  try {
    return matches("(display-mode: standalone)") || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
}

/** First-touch acquisition recorded by the page head, cleaned to the server's caps (or undefined). */
function readAcquisition(): Acquisition | undefined {
  const raw = readJSON<Record<string, unknown> | null>(KEYS.acq, null);
  if (!raw || typeof raw !== "object" || typeof raw.path !== "string") return undefined;
  const str = (v: unknown, max: number) => (typeof v === "string" && v ? v.slice(0, max) : null);
  return {
    ref: str(raw.ref, ACQ_MAX.ref) ?? "",
    path: raw.path.slice(0, ACQ_MAX.path),
    src: str(raw.src, ACQ_MAX.utm),
    med: str(raw.med, ACQ_MAX.utm),
    cmp: str(raw.cmp, ACQ_MAX.utm),
  };
}

// ------------------------------------------------------------------ page-load signals

/** document.referrer as this page load began (classified, never sent). */
const PAGE_REFERRER = (() => {
  try {
    return document.referrer;
  } catch {
    return "";
  }
})();

/**
 * Search engines by referrer host. Google only as its search hosts: docs.google.com or
 * classroom.google.com links are "other". The Android Google app refers as an android-app:// URL.
 */
const SEARCH_HOST =
  /^(?:www\.)?google\.[a-z.]{2,7}$|^com\.google\.android\.googlequicksearchbox$|(?:^|\.)bing\.com$|(?:^|\.)duckduckgo\.com$|(?:^|\.)search\.yahoo\.[a-z.]{2,7}$|^(?:www\.)?ecosia\.org$|(?:^|\.)yandex\.[a-z.]{2,7}$|^(?:www\.|m\.)?baidu\.com$|^search\.brave\.com$|^(?:www\.)?startpage\.com$|^(?:www\.)?qwant\.com$|^(?:search\.|m\.search\.)?naver\.com$|^(?:www\.)?kagi\.com$/i;

/**
 * How this page load was reached (BootEntry), from its referrer; never the URL itself. `kept`:
 * the address carried ?b=1, the mark of a bookmark made while the "Keep" card was open
 * (lib/keep.ts keptEntry); it wins over everything, as a bookmark opens with no referrer.
 */
export function classifyEntry(referrer: string, standalone: boolean, kept = false): BootEntry {
  if (kept) return "kept";
  if (standalone) return "standalone";
  if (!referrer) return "direct";
  let host: string;
  try {
    host = new URL(referrer).hostname;
  } catch {
    return "other";
  }
  return SEARCH_HOST.test(host) ? "search" : "other";
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const now = () => (typeof performance !== "undefined" ? performance.now() : 0);

function online(): boolean | undefined {
  return typeof navigator !== "undefined" ? navigator.onLine : undefined;
}

/** The client hints of this page load's bootstrap. Exported for tests. */
export function bootHint(): BootstrapHint {
  const standalone = isStandalone();
  let touch = false;
  try {
    touch = navigator.maxTouchPoints > 1;
  } catch {
    // no navigator
  }
  return { touch, standalone, entry: classifyEntry(PAGE_REFERRER, standalone, keptEntry()) };
}

// ------------------------------------------------------------------ boot

/** Failures worth one automatic retry: the network or the server, never a 4xx, a limit or PoW. */
const RETRYABLE: ReadonlySet<FailureCode> = new Set<FailureCode>(["network", "timeout", "server_error"]);

/**
 * Whether a failed boot attempt gets the one automatic retry: a transient failure (network,
 * timeout, 5xx) while the browser does not say it is offline. Exported for tests.
 */
export function shouldRetryBoot(e: unknown, isOnline: boolean | undefined): boolean {
  if (isOnline === false || !(e instanceof ApiFailure) || !RETRYABLE.has(e.code)) return false;
  return !(e.status >= 400 && e.status < 500);
}

/** The automatic retry waits 1.5-3 s, jittered so a classroom that failed together retries apart. */
export const retryDelayMs = (random = Math.random()): number => 1_500 + Math.round(random * 1_500);

let booting: Promise<void> | null = null;

/**
 * Start (or join) a boot: bootstrap, one automatic retry on a transient failure, then the game
 * is ready or shows the error screen. Calls while one is running share it (StrictMode mounts twice).
 */
export function bootGame(): Promise<void> {
  booting ??= runBoot().finally(() => {
    booting = null;
  });
  return booting;
}

async function runBoot(): Promise<void> {
  watchPage();
  const legacy = readLegacy();
  const acq = readAcquisition();
  const day = localDay();
  const hint = bootHint();
  let pow = false;
  useGame.setState({ status: "booting", bootError: null });
  const req: BootstrapRequest = {
    clientDate: day,
    ...(legacy ? { legacy: legacy.payload } : {}),
    ...(acq ? { acq } : {}),
    hint,
  };
  const onPow = () => {
    pow = true;
    useGame.setState({ powSolving: true });
  };
  for (let retried = false; ; ) {
    const trace = newBootTrace();
    try {
      const res = await bootstrap(req, onPow, trace);
      trace.phase = "render";
      const legacyWelcome = applyBootstrap(res, legacy, day);
      // pow: this load created the player (only creation asks for proof-of-work), so it marks a
      // brand-new player. boot_ms: navigation start to playable, PoW, the retry and any time on
      // the error screen included; boot_band is the same as a GA dimension (boot_ms is only an
      // average there). wide: the right panel (today's challenge card) is on screen.
      // standalone: installed app.
      const bootMs = Math.round(now());
      track("app_ready", {
        returning_legacy: !!legacyWelcome,
        elements: res.library.length,
        pow,
        boot_ms: bootMs,
        boot_band: latencyBand(bootMs),
        wide: matches(WIDE_QUERY),
        standalone: hint.standalone ?? false,
      });
      return;
    } catch (e) {
      if (!retried && shouldRetryBoot(e, online())) {
        // Keep the boot pill up ("Setting up your lab" for a new player) instead of the error card.
        retried = true;
        await sleep(retryDelayMs());
        continue;
      }
      const code = e instanceof ApiFailure ? e.code : "network";
      useGame.setState({ status: "error", powSolving: false, bootError: code });
      // phase: where the attempt failed; status: HTTP status (0 = no response); online: navigator.onLine.
      track("load_failed", {
        code,
        phase: trace.phase,
        status: e instanceof ApiFailure ? e.status : 0,
        online: online() !== false,
      });
      return;
    }
  }
}

/** Fold a successful bootstrap into state; returns the legacy welcome it set (if any). */
function applyBootstrap(res: BootstrapResponse, legacy: LegacyState | null, day: string): GameState["legacyWelcome"] {
  let legacyWelcome: GameState["legacyWelcome"] = null;
  if (legacy && res.legacyImport) {
    markLegacyImported(legacy.marker);
    const { adopted, imported, claimed } = res.legacyImport;
    if (claimed) {
      legacyWelcome = { restored: imported, claimedElsewhere: true };
    } else if (adopted || imported > 0) {
      legacyWelcome = { restored: adopted ? res.library.filter((e) => !e.starter).length : imported };
    }
  }
  const owned: Record<ElementId, Owned> = {};
  for (const e of res.library) owned[e.id] = { discoveredAt: e.discoveredAt, first: e.first };
  const jar = jarFrom(res.jar);
  const elements = withElements({}, [
    ...res.library,
    ...(res.challenge?.targets.map((t) => t.element) ?? []),
    ...res.recent,
    ...(jar?.planted ? [jar.planted] : []),
  ]);
  jarSeq++;
  useGame.setState({
    status: "ready",
    powSolving: false,
    player: res.player,
    elements,
    owned,
    stats: res.stats,
    challenge: res.challenge,
    history: res.history,
    recent: res.recent.map((e) => e.id),
    day,
    legacyWelcome,
    school: res.school ?? null,
    saveLab: saveLabAtBoot(res),
    jar,
    keep: res.keep === true,
    ask: res.ask?.arm ?? null,
    made: res.made ?? {},
    secrets: res.noSecrets !== true,
  });
  identify(res.player.id, { legacy: res.player.legacy });
  return legacyWelcome;
}

// ------------------------------------------------------------------ resumed tab

let watching = false;

/** A tab shown again checks for a new local day (once per page load). */
function watchPage(): void {
  if (watching || typeof document === "undefined") return;
  watching = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshIfNewDay();
  });
}

let refreshing = false;

/**
 * Counts every change this page makes to `jar` (a boot, a jar answer, a hidden jar), so a
 * refresh that was asked before one of them never puts an older jar back (refreshGame).
 */
let jarSeq = 0;

/**
 * A tab left open overnight comes back on a new local day: fetch the new day's challenge (and
 * stats, history) silently, with no boot overlay (refreshGame). On the same day it does nothing.
 */
export async function refreshIfNewDay(): Promise<void> {
  if (localDay() !== useGame.getState().day) await refreshGame();
}

/**
 * Ask the server for this player's state again and fold it in silently, with no boot overlay:
 * the day's challenge, stats, history, what another device found, and the Night Jar. For a new
 * local day (refreshIfNewDay), and after the server refused a jar request because its jar is
 * not the one on screen (refreshForJar). Uses a fresh bootstrap that never solves PoW, so it
 * can't create a player; any failure keeps what is on screen (the next combine still offers a
 * reload). Resolves true when the answer was folded in.
 */
export async function refreshGame(): Promise<boolean> {
  return (await foldRefresh()) !== null;
}

/** What a refresh added to this screen's library, and the library count it found there. */
export interface RefreshAdded {
  /** The library entries that were new on this screen, now part of it. */
  added: LibraryEntry[];
  /** `stats.mine` just before the answer was folded in. */
  mineBefore: number;
}

/**
 * refreshGame for a jar whose request the server refused because its jar is not the one on
 * screen (400). When the reply to an earlier jar request was lost, what that request gave is in
 * the server's library and not on this screen, and this answer brings it. Resolves with those
 * entries so the caller can show them as the jar's (features/workbench/actions.ts): each comes
 * back once, because from here on the screen has it. Their library tiles arrive with the pop of
 * a fresh discovery. Nothing was added when the refresh could not be folded in.
 */
export async function refreshForJar(): Promise<RefreshAdded> {
  const got = await foldRefresh();
  if (!got) return { added: [], mineBefore: useGame.getState().stats.mine };
  const until = Date.now() + FRESH_MS;
  for (const e of got.added) freshUntil.set(e.id, until);
  return got;
}

/** The refresh itself (refreshGame). Resolves null when nothing was folded in. */
async function foldRefresh(): Promise<RefreshAdded | null> {
  const s = useGame.getState();
  const day = localDay();
  if (s.status !== "ready" || !s.player || refreshing) return null;
  refreshing = true;
  const jarAsked = jarSeq;
  try {
    const res = await refreshBootstrap({ clientDate: day });
    let folded: RefreshAdded | null = null;
    useGame.setState((cur) => {
      if (cur.status !== "ready" || res.player.id !== cur.player?.id) return cur;
      // Keep the library as it is (combines keep it current); add what another device found.
      const added = res.library.filter((e) => !cur.owned[e.id]);
      folded = { added, mineBefore: cur.stats.mine };
      const owned = added.length > 0 ? { ...cur.owned } : cur.owned;
      for (const e of added) owned[e.id] = { discoveredAt: e.discoveredAt, first: e.first };
      // A jar answer landed while this request was out: the jar on screen is newer than the one
      // this answer carries, and so is the library count if the jar gave elements meanwhile.
      const stale = jarSeq !== jarAsked;
      const jar = stale ? cur.jar : jarFrom(res.jar);
      const stats = stale ? { ...res.stats, mine: Math.max(res.stats.mine, cur.stats.mine) } : res.stats;
      return {
        elements: withElements(cur.elements, [
          ...res.library,
          ...(res.challenge?.targets.map((t) => t.element) ?? []),
          ...res.recent,
          ...(jar?.planted ? [jar.planted] : []),
        ]),
        owned,
        stats,
        challenge: res.challenge,
        history: res.history,
        recent: res.recent.map((e) => e.id),
        day,
        school: res.school ?? null,
        saveLab: saveLabAtRefresh(cur.saveLab, res),
        jar,
        keep: res.keep === true,
        made: res.made ?? {},
        secrets: res.noSecrets !== true,
      };
    });
    return folded;
  } catch {
    // Silent: yesterday's challenge stays until a reload.
    return null;
  } finally {
    refreshing = false;
  }
}

export function setElementArt(id: ElementId, art: ElementDTO["art"], img: string | null): void {
  useGame.setState((s) => {
    const prev = s.elements[id];
    if (!prev || (prev.art === art && prev.img === img)) return s;
    return { elements: { ...s.elements, [id]: { ...prev, art, img } } };
  });
}

/** Elements discovered moments ago in this session: their library tile arrives with a pop. */
const freshUntil = new Map<ElementId, number>();
const FRESH_MS = 3_000;

export function isFresh(id: ElementId): boolean {
  return (freshUntil.get(id) ?? 0) > Date.now();
}

/**
 * Whether the player is the first discoverer of a combine's result (the gold seal). The library
 * entry says so when the answer carries one. An answer without one (the reply that added the
 * element was lost, so the server calls this one "not new") says so in `first`. A server from
 * before `first` sends only firstEver.
 */
export function isFirstDiscoverer(res: CombineResponse): boolean {
  return res.entry?.first ?? res.first ?? res.firstEver;
}

/**
 * The challenge tiers a combine answer completes on this screen: the tiers the server calls done
 * (`done`; a server from before it sends only `completed`, the ones this request completed) whose
 * target the loaded challenge still shows open. So a tier already ticked here is never ticked,
 * celebrated or counted again, and a tier completed by a request whose reply was lost (the server
 * calls it newly completed only that once) is still ticked, celebrated and counted, once.
 */
export function tiersDoneHere(res: CombineResponse, challenge: DailyChallengeDTO | null): Tier[] {
  const done = res.done ?? res.completed;
  // The target must be this result, so a screen still showing another day's challenge ticks nothing.
  return challenge?.targets.filter((t) => !t.completed && t.element.id === res.result.id && done.includes(t.tier)).map((t) => t.tier) ?? [];
}

/**
 * Fold a combine response into local state (library, stats, challenge, history). Returns the
 * challenge tiers it ticked (tiersDoneHere), for the caller to celebrate and count.
 */
export function applyCombine(res: CombineResponse): Tier[] {
  if (res.newForPlayer) freshUntil.set(res.result.id, Date.now() + FRESH_MS);
  let ticked: Tier[] = [];
  useGame.setState((s) => {
    const id = res.result.id;
    const elements = withElements(s.elements, [res.entry ?? res.result]);
    let { owned, stats, challenge, history } = s;
    if (res.newForPlayer && !owned[id]) {
      owned = { ...owned, [id]: { discoveredAt: res.entry?.discoveredAt ?? new Date().toISOString(), first: isFirstDiscoverer(res) } };
      // firsts and known move only when this request created the element (firstEver). The seal is
      // wider: an element found first before a library reset comes back with it, already counted.
      stats = {
        ...stats,
        mine: stats.mine + 1,
        firsts: stats.firsts + (res.firstEver ? 1 : 0),
        known: stats.known + (res.firstEver ? 1 : 0),
      };
    }
    ticked = tiersDoneHere(res, challenge);
    if (ticked.length > 0 && challenge) {
      const hadAny = challenge.targets.some((t) => t.completed);
      challenge = {
        ...challenge,
        targets: challenge.targets.map((t) => (ticked.includes(t.tier) ? { ...t, completed: true } : t)),
      };
      const current = hadAny ? stats.streak.current : stats.streak.current + 1;
      stats = {
        ...stats,
        challengesCompleted: stats.challengesCompleted + ticked.length,
        streak: { current, best: Math.max(stats.streak.best, current) },
      };
      const completed = challenge.targets.filter((t) => t.completed).map((t) => t.tier);
      const names = Object.fromEntries(challenge.targets.map((t) => [t.tier, t.element.name])) as Record<Tier, string>;
      const today: ChallengeHistoryDay = { day: challenge.day, completed, names };
      history = [today, ...history.filter((h) => h.day !== challenge!.day)];
    }
    return { elements, owned, stats, challenge, history };
  });
  return ticked;
}

/** After a successful server reset: the library goes back to the starters. */
export function resetLibraryLocal(): void {
  useGame.setState((s) => {
    const owned: Record<ElementId, Owned> = {};
    for (const [id, o] of Object.entries(s.owned)) if (s.elements[id]?.starter) owned[id] = o;
    return { owned, stats: { ...s.stats, mine: Object.keys(owned).length } };
  });
}

/** Open (not yet completed) challenge targets by element id. */
export function openTargetIds(s: GameState = useGame.getState()): Set<ElementId> {
  return new Set(s.challenge?.targets.filter((t) => !t.completed).map((t) => t.element.id) ?? []);
}

/**
 * Fold a "Your school today" wall into state: its elements join the catalog (so their details
 * can open) and the chip follows its count. `null`: this network is not a school right now, so
 * the chip goes.
 */
export function applySchoolWall(wall: SchoolWall | null): void {
  if (!wall) return useGame.setState({ school: null });
  const list = wall.elements.map(({ owned: _owned, ...el }) => el); // the mark is not part of the catalog
  useGame.setState((s) => ({ elements: withElements(s.elements, list), school: { players: wall.players } }));
}

// ------------------------------------------------------------------ "Not saved" (lib/saveLab.ts)

/** Whether the save surfaces (door, pill, goal tip, Save card, welcome back) show on this page. */
export const saveActive = (s: GameState): boolean => saveLabActive(s.saveLab);

/** The type-back check passed (features/sheets/SaveLab.tsx): the lab on screen is saved on this browser. */
export function labSavedHere(): void {
  const s = useGame.getState();
  if (!s.player) return;
  markLabSaved(s.player.id);
  useGame.setState({ saveLab: { ...s.saveLab, saved: true } });
}

/**
 * The welcome-back toast after a lab key opened this lab here: the library size to name, or null
 * when there is none to show (no key entry on this load, or the feature is not active). Once:
 * the first call takes it.
 */
export function takeKeyWelcome(): number | null {
  const s = useGame.getState();
  if (!s.saveLab.entered) return null;
  useGame.setState({ saveLab: { ...s.saveLab, entered: false } });
  return saveActive(s) ? s.stats.mine : null;
}

// ------------------------------------------------------------------ the Night Jar (lib/nightJar.ts)

/**
 * Whether the jar is on the workbench: the game is ready, the server sent a jar, the library
 * holds 25 or more, and this is not a computer that forgets a lab which is not saved on it
 * (lib/nightJar.ts jarShows, jarKept). Every part of the jar asks this one question: the button,
 * a tap and a dropped tile, the ready toast and the goal toast's line.
 */
export const jarActive = (s: GameState): boolean => s.status === "ready" && jarShows(s.jar, s.stats.mine, s.saveLab);

/**
 * Fold a Night Jar answer into state: the jar as the server now has it, and the elements it
 * gave, which join the library the way a combine's new element does (catalog, library, the
 * library count, the pop of a fresh library tile), so goals and sorting follow as for any
 * discovery. They are not world-firsts and no combine: the firsts and known counts, the challenge
 * ticks, the streak and the history stay as they are, and an open challenge target among them is
 * simply owned (the server completes no tier from the jar). The gold seal is the server's word
 * (`first`: an element this player found first before a reset comes back with it).
 * Returns the entries that were new on this screen.
 */
export function applyJar(jar: JarState, granted: readonly LibraryEntry[]): LibraryEntry[] {
  let added: LibraryEntry[] = [];
  jarSeq++;
  useGame.setState((s) => {
    added = granted.filter((e, i) => !s.owned[e.id] && granted.findIndex((x) => x.id === e.id) === i);
    const next = jarFrom(jar) ?? { planted: null, setDay: null };
    const elements = withElements(s.elements, [...granted, ...(next.planted ? [next.planted] : [])]);
    if (added.length === 0) return { jar: next, elements };
    const owned = { ...s.owned };
    for (const e of added) owned[e.id] = { discoveredAt: e.discoveredAt, first: e.first };
    return { jar: next, elements, owned, stats: { ...s.stats, mine: s.stats.mine + added.length } };
  });
  const until = Date.now() + FRESH_MS;
  for (const e of added) freshUntil.set(e.id, until);
  return added;
}

/** A jar request answered 404: the jar was switched off (or this player has none), so it leaves the workbench. */
export function hideJar(): void {
  jarSeq++;
  useGame.setState({ jar: null });
}
