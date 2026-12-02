// How a world-first is celebrated. Kept out of actions.ts so it can be tested without the DOM.
//
// The full-screen "First discovery" card is the game's best reward moment, but it interrupts
// play, and a busy player makes many world-firsts in one sitting. So the card is kept for the
// moments that matter most and every other world-first gets an inline gold toast.
import type { Rarity } from "../../../shared/api.ts";
import { localDay } from "../../../shared/dates.ts";
import { KEYS, readString, writeString } from "../../lib/storage.ts";

/**
 * The full card for the tab's first world-first of each local day, for notable names and for
 * epic and legendary finds; the inline toast for every other world-first.
 */
export function chooseCelebration(first: { dayFirst: boolean; notable: boolean; rarity: Rarity }): "card" | "toast" {
  return first.dayFirst || first.notable || first.rarity === "epic" || first.rarity === "legendary" ? "card" : "toast";
}

/** In memory too, so a browser that can't store anything still gets the toast after its first card. */
let dayFirstSeen = "";

/**
 * True for this tab's first world-first of each local day. sessionStorage survives reloads and
 * tab restore, so one tab can live for days: KEYS.wfSeen holds the day, not a flag (the "1"
 * older builds stored matches no day).
 */
export function takeDayFirst(): boolean {
  const today = localDay();
  if (dayFirstSeen === today || readString(KEYS.wfSeen, "session") === today) return false;
  dayFirstSeen = today;
  writeString(KEYS.wfSeen, today, "session");
  return true;
}
