// "Not saved" (server/game/forgetful.ts, SAVE_LAB in server/game/arm.ts). On a few school
// networks the computers forget the player when the child signs out, so every sitting starts a
// new lab. There the treatment arm is told so and offered the lab key as the way to save the lab:
//   the door       the welcome sheet's notice and its two buttons (features/sheets/AboutSheet.tsx)
//   the pill       "Not saved" / "Saved" in the top bar, from 1024 px (features/shell/TopBar.tsx)
//   the goal tip   one line and "Save my lab" on the 25 and 50 goal toasts (features/workbench/actions.ts)
//   the Save card  show the four words, write them down, type them back (features/sheets/SaveLab.tsx)
//   welcome back   one toast after a lab key opened a lab here (features/shell/Overlays.tsx)
// This file is what the browser remembers for them and the two questions they all ask: is the
// feature active on this page, and is the lab on screen saved. The lab key itself is never
// stored, logged or sent anywhere from here: a saved lab is remembered by its player id.
// The Night Jar reads the same two facts, in either arm (lib/nightJar.ts jarKept): a browser
// that was told its computer forgets has no jar while the lab on screen is not saved there.
import type { BootstrapResponse } from "../../shared/api.ts";
import { formatCount } from "./format.ts";
import { KEYS, readJSON, readString, removeKey, writeJSON, writeString } from "./storage.ts";

export type SaveArm = NonNullable<BootstrapResponse["saveLab"]>["arm"];

/** What the game keeps of it (state/game.ts `saveLab`). */
export interface SaveLabState {
  /** This player's arm, from the latest bootstrap response. null: the server sent none (an older server, or the experiment is off). */
  arm: SaveArm | null;
  /** This browser was told that its computer forgets the player (kept in storage for the sitting). */
  forgets: boolean;
  /** The lab on screen is saved on this browser: its key was typed back here, or opened it here. */
  saved: boolean;
  /** This page load followed a lab key opening the lab here, and the welcome-back toast has not shown yet. */
  entered: boolean;
}

/** Today's game: no arm, nothing remembered. */
export const NO_SAVE_LAB: SaveLabState = { arm: null, forgets: false, saved: false, entered: false };

/** The child-facing sentences that more than one surface or test needs, exactly as they read. */
export const SAVE_COPY = {
  notice: "This computer may forget your lab when you sign out. A lab key brings it back.",
  tip: "This computer may forget your lab when you sign out.",
  tipAction: "Save my lab",
} as const;

/**
 * Whether the save surfaces show on this page: the browser was told its computer forgets AND the
 * latest bootstrap response puts this player in the treatment arm. Anything else (the control
 * arm, a computer that was never flagged, a response without `saveLab`) is today's game.
 */
export function saveLabActive(s: Pick<SaveLabState, "arm" | "forgets">): boolean {
  return s.forgets && s.arm === "treatment";
}

/** The arm a bootstrap response names, or null (none sent, or a value this build does not know). */
export function saveArm(res: Pick<BootstrapResponse, "saveLab">): SaveArm | null {
  const arm = res.saveLab?.arm;
  return arm === "treatment" || arm === "control" ? arm : null;
}

export const readForgets = (): boolean => readString(KEYS.saveForgets) === "1";

/** Keep "this computer forgets" for the browser. Nothing in the game takes it back. */
export const noteForgets = (): void => writeString(KEYS.saveForgets, "1");

/** A browser that plays many labs keeps the newest of them. */
const MAX_SAVED = 20;

function savedLabs(): string[] {
  const raw = readJSON<unknown>(KEYS.saveLabs, []);
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
}

/** Whether this browser has `playerId`'s lab as saved. */
export const isLabSaved = (playerId: string): boolean => savedLabs().includes(playerId);

/** Remember `playerId`'s lab as saved on this browser. */
export function markLabSaved(playerId: string): void {
  writeJSON(KEYS.saveLabs, [...savedLabs().filter((id) => id !== playerId), playerId].slice(-MAX_SAVED));
}

/**
 * A lab key has just opened a lab on this browser and the page is about to reload as its player
 * (features/sheets/transfer.ts). The response does not name that player, so the next load picks
 * this up (takeKeyEntry) and marks the lab it gets as saved. Its caller notes it only on a
 * browser that was told its computer forgets (readForgets), so no other browser's storage
 * changes.
 */
export const noteKeyEntry = (): void => writeString(KEYS.saveEntry, "1", "session");

/** Whether this page load follows a lab key entry. Read once: the mark goes with the read. */
export function takeKeyEntry(): boolean {
  const entered = readString(KEYS.saveEntry, "session") === "1";
  if (entered) removeKey(KEYS.saveEntry, "session");
  return entered;
}

/**
 * What a page load's bootstrap response means here: keeps "forgets" for the browser when the
 * response carries it, and counts the lab as saved when a lab key has just opened it.
 */
export function saveLabAtBoot(res: Pick<BootstrapResponse, "player" | "saveLab">): SaveLabState {
  const told = res.saveLab?.forgets === true;
  if (told) noteForgets();
  const entered = takeKeyEntry();
  if (entered) markLabSaved(res.player.id);
  // `told` and `entered` also count on a browser whose storage cannot be written, for this page.
  return { arm: saveArm(res), forgets: told || readForgets(), saved: entered || isLabSaved(res.player.id), entered };
}

/**
 * A later bootstrap response for the same player (a tab resumed on a new day): the arm follows
 * the latest response, so the surfaces go when the server stops sending one. The rest stays.
 */
export function saveLabAtRefresh(prev: SaveLabState, res: Pick<BootstrapResponse, "saveLab">): SaveLabState {
  const told = res.saveLab?.forgets === true;
  if (told) noteForgets();
  return { ...prev, arm: saveArm(res), forgets: prev.forgets || told };
}

/** The toast after a lab key opened a lab here: how much is in it, never the words. */
export const welcomeBackText = (elements: number): string => `Welcome back! Your lab is here: ${formatCount(elements)} elements.`;
