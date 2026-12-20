// "Keep" (lib/keep.ts): its moments. After every discovery (features/workbench/actions.ts) the
// game asks whether this device's one offer is due, and opens it in the dock
// (features/shell/KeepDock.tsx): the Chromebook card, with ?b=1 in the address, a short tab
// title and a Ctrl + D listener while it is open, or the install toast with its Add button.
// Each moment goes to GA and to the server's daily totals (the "keep" action), never anything
// about the child beyond the public id GA already has.
import { create } from "zustand";
import type { KeepEvent } from "../../shared/api.ts";
import { localDay } from "../../shared/dates.ts";
import { track } from "../lib/analytics.ts";
import { playerAction } from "../lib/api.ts";
import {
  canInstall,
  KEEP_CARD_MS,
  KEEP_COPY,
  KEEP_OFFER_MS,
  keepCardDue,
  keepOfferDue,
  keepShown,
  markKeepShown,
  promptInstall,
  thisDevice,
  withKeepParam,
  withoutKeepParam,
  type KeepDevice,
  type KeepOffer,
} from "../lib/keep.ts";
import { isStandalone, useGame, type GameState } from "./game.ts";

/**
 * What the dock shows: nothing, the card or the install toast. `pressed`: Ctrl + D was pressed
 * while this card was open. `shownThisLoad`: the dock has opened on this page load (the Ask then
 * asks nothing on it, state/ask.ts).
 */
export const useKeep = create<{ open: KeepOffer | null; pressed: boolean; shownThisLoad: boolean }>(() => ({ open: null, pressed: false, shownThisLoad: false }));

let timer: ReturnType<typeof setTimeout> | null = null;
/** The tab title the card replaced, put back when it closes. */
let titleBefore: string | null = null;

/** The player's discoveries: the library without its starters (also the Ask's count, state/ask.ts). */
export const discoveries = (s: Pick<GameState, "owned" | "elements">): number => Object.keys(s.owned).filter((id) => !s.elements[id]?.starter).length;

/** Count a moment on the server (best-effort: a lost count never shows). */
function note(event: KeepEvent): void {
  void playerAction({ action: "keep", event }).catch(() => {});
}

/**
 * A discovery has just joined the library (`mineBefore`: the library count before it). Opens the
 * offer this device gets when it is due (lib/keep.ts keepCardDue, keepOfferDue). `device`: for
 * tests. Nothing for a page without `keep`, and nothing while an offer is open.
 */
export function keepAfterDiscovery(mineBefore: number, device: KeepDevice = thisDevice()): void {
  const s = useGame.getState();
  if (!s.keep || !s.player || s.status !== "ready" || useKeep.getState().open || device === "none") return;
  const mine = s.stats.mine;
  const base = { keep: s.keep, forgets: s.saveLab.forgets, device, standalone: isStandalone() };
  if (device === "school") {
    const found = discoveries(s);
    const due = keepCardDue({
      ...base,
      shown: keepShown("card", s.player.id),
      firstDay: localDay(new Date(s.player.createdAt)) === s.day,
      foundBefore: found - Math.max(0, mine - mineBefore),
      foundAfter: found,
      mine,
    });
    if (due) openCard(s.player.id);
  } else if (keepOfferDue({ ...base, shown: keepShown("offer", s.player.id), canInstall: canInstall(), mine })) {
    openOffer(s.player.id);
  }
}

/** Ctrl + D (Cmd + D on a Mac keyboard) while the card is open: counted once per card. Never stops the browser's own bookmark dialog. */
export function onKeepKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey">): void {
  const k = useKeep.getState();
  if (k.open !== "card" || k.pressed || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "d") return;
  useKeep.setState({ pressed: true });
  track("keep_card_ctrl_d");
  note("ctrl_d");
}

function setAddress(href: string | null): void {
  try {
    if (href !== null) history.replaceState(history.state, "", href);
  } catch {
    // No history: the bookmark is plain, and only the count of presses tells.
  }
}

function openCard(playerId: string): void {
  markKeepShown("card", playerId);
  useKeep.setState({ open: "card", pressed: false, shownThisLoad: true });
  try {
    setAddress(withKeepParam(location.href));
    titleBefore = document.title;
    document.title = KEEP_COPY.bookmarkTitle;
    window.addEventListener("keydown", onKeepKey);
  } catch {
    // No page around it (tests): the card itself still shows.
  }
  timer = setTimeout(closeKeep, KEEP_CARD_MS);
  track("keep_card_shown");
  note("card");
}

function openOffer(playerId: string): void {
  markKeepShown("offer", playerId);
  useKeep.setState({ open: "offer", pressed: false, shownThisLoad: true });
  timer = setTimeout(closeKeep, KEEP_OFFER_MS);
  track("install_offer_shown");
  note("offer");
}

/** Close the dock (its timer, its Close button, the Add button). The card takes ?b=1 and its tab title with it. */
export function closeKeep(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const was = useKeep.getState().open;
  if (!was) return;
  useKeep.setState({ open: null });
  if (was !== "card") return;
  try {
    window.removeEventListener("keydown", onKeepKey);
    setAddress(withoutKeepParam(location.href));
    if (titleBefore !== null) document.title = titleBefore;
  } catch {
    // No page around it (tests).
  }
  titleBefore = null;
}

/**
 * The install toast's Add button: the browser's own dialog, opened straight from the click (the
 * browser needs the gesture), and what it came to.
 */
export async function acceptOffer(): Promise<void> {
  const asked = promptInstall();
  closeKeep();
  const outcome = await asked;
  track("install_offer_accepted", { outcome });
  if (outcome === "accepted") note("installed");
}
