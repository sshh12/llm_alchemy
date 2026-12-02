// How a world-first is celebrated. Pure logic, kept out of actions.ts so it can be tested
// without the DOM.
//
// The full-screen "First discovery" card is the game's best reward moment, but it interrupts
// play, and a busy player makes many world-firsts in one sitting. So the card is kept for the
// moments that matter most and every other world-first gets an inline gold toast.
import type { Rarity } from "../../../shared/api.ts";

/**
 * The full card for the tab session's first world-first, for notable names and for epic and
 * legendary finds; the inline toast for every other world-first.
 */
export function chooseCelebration(first: { sessionFirst: boolean; notable: boolean; rarity: Rarity }): "card" | "toast" {
  return first.sessionFirst || first.notable || first.rarity === "epic" || first.rarity === "legendary" ? "card" : "toast";
}
