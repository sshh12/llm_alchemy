// "Keep" (server/game/keep.ts, KEEP_DOOR in server/game/arm.ts): one offer of a standing door
// back to the game, for a player whose bootstrap response carried `keep` (the treatment arm,
// never a player created on a network-day flagged by "Not saved"). Which offer, by device:
//   Chromebook          the card: at the 15th discovery of the player's first day, a docked card
//                       for 20 seconds, "Press Ctrl + D to bookmark it". While it is open the
//                       address carries ?b=1, so a bookmark made then opens with it, and that
//                       load is recorded with the entry "kept" (state/game.ts classifyEntry).
//   Android, Windows,   the install toast: at 30 elements, when the browser has offered to
//   Mac                 install the game (beforeinstallprompt), "Put Infinite Alchemy on your
//                       home screen" ("on this computer" on Windows and Mac) with an Add
//                       button that opens the browser's own dialog.
//   iPad, iPhone,       nothing (Safari has no install dialog to open).
//   anything else
// Each offer comes once per player on this browser. The control arm gets nothing, and so does a
// browser that was told its computer forgets the player (lib/saveLab.ts), whatever the server said.
//   the dock       the card and the toast (features/shell/KeepDock.tsx, styles/keep.css)
//   the moments    state/keep.ts (called from features/workbench/actions.ts after a discovery)
// This file is the copy, the device, the address, the browser's install offer and the questions
// "is it due".
import { JAR_MIN_LIBRARY } from "../../shared/jar.ts";
import { classifyUserAgent } from "../../shared/ua.ts";
import { KEYS, readJSON, writeJSON } from "./storage.ts";

/** The child-facing words, exactly as they read. */
export const KEEP_COPY = {
  cardTitle: "Keep your lab one key away",
  cardText: "Press Ctrl + D to bookmark it. Next time, open the bookmark.",
  /** The toast on an Android phone or tablet. */
  offerText: "Put Infinite Alchemy on your home screen",
  /** The toast on a Windows or Mac computer, where an installed app goes on the desktop, Start menu or Dock. */
  offerTextComputer: "Put Infinite Alchemy on this computer",
  offerAction: "Add",
  close: "Close",
  /** The tab's title while the card is open: what a bookmark made then is called. */
  bookmarkTitle: "Infinite Alchemy",
} as const;

/** The card comes with this discovery of the player's first day (the jar's moment is the library's 25th element). */
export const KEEP_CARD_AT = 15;
/** The install toast comes once the library holds this many elements. */
export const KEEP_OFFER_AT = 30;
/** How long the card stays. */
export const KEEP_CARD_MS = 20_000;
/** How long the install toast stays. */
export const KEEP_OFFER_MS = 15_000;

/**
 * Which offer this device gets: "school" (a Chromebook: the Ctrl + D card), "home" (Android,
 * Windows, Mac: the install toast) or "none". The class is the one the server stores for every
 * player (src/shared/ua.ts). An iPad's Safari calls itself a Mac: its touch points give it away.
 */
export type KeepDevice = "school" | "home" | "none";

export function keepDevice(ua: string, maxTouchPoints: number): KeepDevice {
  const cls = classifyUserAgent(ua);
  if (cls === "chromeos") return "school";
  if (cls === "mac") return maxTouchPoints > 1 ? "none" : "home";
  return cls === "android" || cls === "windows" ? "home" : "none";
}

/** keepDevice for this browser. */
export function thisDevice(): KeepDevice {
  try {
    return keepDevice(navigator.userAgent, navigator.maxTouchPoints);
  } catch {
    return "none";
  }
}

/** The install toast's line for this browser: "home screen" on Android, "this computer" on Windows and Mac. */
export function keepOfferText(ua: string = typeof navigator !== "undefined" ? navigator.userAgent : ""): string {
  return classifyUserAgent(ua) === "android" ? KEEP_COPY.offerText : KEEP_COPY.offerTextComputer;
}

// ------------------------------------------------------------------ is it due

/** What both questions read. `keep`: the latest bootstrap response carried it. `forgets`: this browser was told its computer forgets (lib/saveLab.ts). */
export interface KeepContext {
  keep: boolean;
  forgets: boolean;
  device: KeepDevice;
  /** Running as an installed app: no bookmark or install to offer. */
  standalone: boolean;
  /** This offer was already made to this player on this browser. */
  shown: boolean;
}

/**
 * The card is due: a Chromebook of the treatment arm, on the player's first local day, and this
 * discovery is the KEEP_CARD_AT-th (the count of discoveries went from below it to it or past it
 * in one step), with the library still below the jar's moment (JAR_MIN_LIBRARY, 25 elements:
 * the card never shares it).
 */
export function keepCardDue(c: KeepContext & { firstDay: boolean; foundBefore: number; foundAfter: number; mine: number }): boolean {
  if (!c.keep || c.forgets || c.standalone || c.shown || c.device !== "school" || !c.firstDay) return false;
  return c.foundBefore < KEEP_CARD_AT && c.foundAfter >= KEEP_CARD_AT && c.mine < JAR_MIN_LIBRARY;
}

/** The install toast is due: a home device of the treatment arm, the browser offers to install, and the library holds KEEP_OFFER_AT elements or more. */
export function keepOfferDue(c: KeepContext & { canInstall: boolean; mine: number }): boolean {
  if (!c.keep || c.forgets || c.standalone || c.shown || c.device !== "home") return false;
  return c.canInstall && c.mine >= KEEP_OFFER_AT;
}

// ------------------------------------------------------------------ once per player

export type KeepOffer = "card" | "offer";

/** A browser that plays many labs remembers the newest of them. */
const MAX_PLAYERS = 20;

function shownTo(offer: KeepOffer): string[] {
  const raw = readJSON<Record<string, unknown>>(KEYS.keep, {});
  const list = raw && typeof raw === "object" ? raw[offer] : null;
  return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
}

/** Whether `offer` was made to `playerId` on this browser. */
export const keepShown = (offer: KeepOffer, playerId: string): boolean => shownTo(offer).includes(playerId);

/** Remember that `offer` was made to `playerId` on this browser (public ids only). */
export function markKeepShown(offer: KeepOffer, playerId: string): void {
  const raw = readJSON<Record<string, unknown>>(KEYS.keep, {});
  const next = { card: shownTo("card"), offer: shownTo("offer") };
  next[offer] = [...next[offer].filter((id) => id !== playerId), playerId].slice(-MAX_PLAYERS);
  writeJSON(KEYS.keep, { ...(raw && typeof raw === "object" ? raw : {}), ...next });
}

// ------------------------------------------------------------------ the address (?b=1)

/** The query parameter a bookmark made from the card carries. */
export const KEEP_PARAM = "b";

/** `href` with ?b=1 (the rest of its query and its fragment kept). */
export function withKeepParam(href: string): string {
  const url = new URL(href);
  url.searchParams.set(KEEP_PARAM, "1");
  return url.pathname + url.search + url.hash;
}

/** `href` without its b parameter, or null when it has none. */
export function withoutKeepParam(href: string): string | null {
  const url = new URL(href);
  if (!url.searchParams.has(KEEP_PARAM)) return null;
  url.searchParams.delete(KEEP_PARAM);
  return url.pathname + url.search + url.hash;
}

/** Whether a page's query string says it was opened from a bookmark made from the card. */
export const isKeptSearch = (search: string): boolean => new URLSearchParams(search).get(KEEP_PARAM) === "1";

/**
 * Whether a page load counts as opened from the card's bookmark: its query has b=1 and it is
 * not a reload. While the card is open the address itself carries ?b=1, so a reload then (F5,
 * or Ctrl + R pressed for Ctrl + D) would otherwise count. `navType` is the type of the
 * page's navigation entry ("navigate", "reload", "back_forward"), undefined when unknown.
 * A link copied from the address bar while the card was open still counts, so `kept` is an
 * upper bound on bookmark returns.
 */
export const isKeptLoad = (search: string, navType: string | undefined): boolean => navType !== "reload" && isKeptSearch(search);

/** The type of this page's navigation ("navigate", "reload", ...), when the browser says. */
function navigationType(): string | undefined {
  try {
    return (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type;
  } catch {
    return undefined;
  }
}

let kept = false;

/**
 * At startup (main.tsx, before anything renders): note whether this page was opened with ?b=1
 * (and is not a reload: isKeptLoad), and take the parameter out of the address bar, so a
 * bookmark or link made later is plain.
 */
export function captureKeptEntry(): void {
  try {
    kept = isKeptLoad(location.search, navigationType());
    const plain = withoutKeepParam(location.href);
    if (plain !== null) history.replaceState(history.state, "", plain);
  } catch {
    // No location or history: nothing to note.
  }
}

/** Whether this page load came from a bookmark made from the card (captureKeptEntry). */
export const keptEntry = (): boolean => kept;

// ------------------------------------------------------------------ the browser's install offer

/** Chromium's event (not in lib.dom). `prompt()` works once per event and needs a user gesture. */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
}

/** What the browser's dialog came to: the player's answer, or "failed" when the browser refused to show it. */
export type InstallOutcome = "accepted" | "dismissed" | "failed";

/**
 * The browser's offer, kept for the toast. It is never held back (no preventDefault): a browser
 * that shows its own install bar shows it as it always has, in both arms, and the toast is the
 * one thing the treatment arm has in addition.
 */
let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
let watching = false;

/** The browser has offered to install the game, and the offer has not been used. */
export const canInstall = (): boolean => deferred !== null && !installed;

/** Listen from app start (idempotent): Chrome can offer long before the toast is due. */
export function watchInstall(target: Pick<Window, "addEventListener"> | undefined = typeof window !== "undefined" ? window : undefined): void {
  if (watching || !target) return;
  watching = true;
  target.addEventListener("beforeinstallprompt", (e) => {
    deferred = e as BeforeInstallPromptEvent;
  });
  target.addEventListener("appinstalled", () => {
    installed = true;
    deferred = null;
  });
}

/**
 * Open the browser's install dialog. Call it straight from a click (the browser needs the
 * gesture). The offer works once, so it is used up whatever the answer.
 */
export async function promptInstall(): Promise<InstallOutcome> {
  const e = deferred;
  if (!e) return "failed";
  deferred = null;
  try {
    await e.prompt();
    return (await e.userChoice).outcome === "accepted" ? "accepted" : "dismissed";
  } catch {
    return "failed";
  }
}

/** Tests only: forget the browser's offer and the captured entry. */
export function resetKeepForTests(): void {
  deferred = null;
  installed = false;
  watching = false;
  kept = false;
}
