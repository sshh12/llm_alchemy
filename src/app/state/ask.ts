// The Ask (lib/ask.ts; server/game/feedback.ts): when to ask, and the question's two steps.
//
//   1. ARMING. After each new discovery (features/workbench/actions.ts succeedMerge) the Ask
//      counts it, and becomes `due` once this load may ask: bootstrap carried `ask`, it is not
//      the player's first local day, the page has been open ASK_SESSION_MIN_MS, this load made
//      ASK_SESSION_FINDS new discoveries, this browser has not shown it to the player, and Keep's
//      dock has not opened on this load. Arming never opens anything.
//   2. THE CALM MOMENT. The watcher (startAskWatch, from features/shell/AskDock.tsx) waits for
//      ASK_IDLE_MS (ASK_BREAK_MS at a natural break: a card or sheet just closed, or the board
//      cleared) with no combine, press, key, drag, toast, celebration, sheet, quick actions,
//      welcome sheet, Keep dock or jar popover, with the page in view. Anything busy restarts the
//      wait. `due` lives only in memory: a reload starts over.
//   3. THE ROW FIRST. "ask-shown" writes the player's one row on the server before anything is
//      shown. Only `first: true` shows the card. An answer from the server (`first: false`, or
//      404: no longer asked) marks this browser and shows nothing, so nobody is asked twice, on
//      any browser. A network error, 429 or 5xx shows nothing on this load and marks nothing:
//      the server may have no row, so a later load may try again (its UNIQUE row still keeps it
//      to once).
//   4. THE CARD (AskDock): the headline, the subline, the chips, "Tell us" and Close. It closes
//      itself after ASK_CARD_MS on screen untouched ("ask-dismiss" timeout): the time starts when
//      the card is first seen with the page visible, and starts over when a hidden page comes
//      back. Close: dismiss.
//   5. THE SHEET (features/sheets/AskSheet.tsx): the box, the hint, Send and "No thanks". It never
//      closes by itself. A chip that opened it is an answer already, sent at the tap; Send adds
//      the words ("ask-sent" again). Closing it with nothing stored is a dismiss (how: write).
// GA gets the moments (`feedback`), the arm, the chip's index and the answer's length band:
// never the text.
import { create, type StoreApi } from "zustand";
import type { AskArm, AskChip, AskDismiss } from "../../shared/api.ts";
import { localDay } from "../../shared/dates.ts";
import { deviceClass, track, type EventParams } from "../lib/analytics.ts";
import { ApiFailure, playerAction } from "../lib/api.ts";
import {
  ASK_BREAK_MS,
  ASK_CARD_MS,
  ASK_CHIP_ORDER,
  ASK_IDLE_MS,
  ASK_MAX_LEN,
  ASK_SEND_FAILED,
  ASK_SESSION_FINDS,
  ASK_SESSION_MIN_MS,
  ASK_THANKS,
  askShownHere,
  lenBand,
  markAskShown,
  ownText,
} from "../lib/ask.ts";
import { useCanvas } from "./canvas.ts";
import { useGame } from "./game.ts";
import { discoveries, useKeep } from "./keep.ts";
import { openSheet, showToast, useUi } from "./ui.ts";

export interface AskState {
  /** This load may ask, at the next calm moment. */
  due: boolean;
  /** What is on screen: nothing, the card (step 1) or the writing sheet (step 2). */
  open: null | "card" | "write";
  /** The arm being shown (from bootstrap; the server stores its own). */
  arm: AskArm | null;
  /** The player's discoveries when the card opened (arm c's count). */
  found: number;
  /** The chip the sheet was opened with, if any. */
  chip: AskChip | null;
  /** The tapped chip as an answer: on its way, stored, or (null) no chip or its sending failed. */
  vote: "sending" | "stored" | null;
  /** An answer is on its way. */
  sending: boolean;
  /** The last Send failed: the sheet says so and keeps the text. */
  failed: string | null;
}

const CLOSED = { open: null, chip: null, vote: null, sending: false, failed: null } as const;

export const useAsk = create<AskState>(() => ({ due: false, arm: null, found: 0, ...CLOSED }));

/** This load's new discoveries. */
let finds = 0;
/** The server said yes ("ask-shown" first: true): the card shows at the next calm moment. */
let granted = false;
/** This load is done with the Ask: it was shown, refused, or failed. Nothing arms again. */
let done = false;
/** An "ask-shown" request is out. */
let asking = false;
/** GA's `shown` went for this card (it was on screen, the page visible). */
let seen = false;
/** A press or focus inside the card: it no longer closes by itself. */
let touched = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let cardTimer: ReturnType<typeof setTimeout> | null = null;

/** The params every `feedback` event carries. */
const base = (): EventParams => ({ arm: useAsk.getState().arm ?? "", device: deviceClass() });
const chipIndex = (chip: AskChip): number => ASK_CHIP_ORDER.indexOf(chip);

/**
 * A discovery has just joined the library. Counts it, and arms the Ask when this load may ask
 * (see the top). `now`: ms since the page started (performance.now()).
 */
export function askAfterDiscovery(now: number = performance.now()): void {
  finds++;
  const s = useGame.getState();
  if (done || useAsk.getState().due || useAsk.getState().open || !s.ask || !s.player) return;
  if (localDay(new Date(s.player.createdAt)) === s.day) return; // the player's first local day
  if (now < ASK_SESSION_MIN_MS || finds < ASK_SESSION_FINDS) return;
  if (useKeep.getState().shownThisLoad || askShownHere(s.player.id)) return;
  useAsk.setState({ due: true, arm: s.ask });
  poke();
}

/** The drag store's one field the Ask reads (features/workbench/drag.ts useDrag), passed in to keep the import graph flat. */
export type DragStore = Pick<StoreApi<{ source: unknown }>, "getState" | "subscribe">;

let drag: DragStore | null = null;

/** Whether nothing else is going on: see the top. */
export function askCalm(): boolean {
  const ui = useUi.getState();
  const keep = useKeep.getState();
  return (
    useGame.getState().status === "ready" &&
    useAsk.getState().open === null &&
    ui.celebrations.length === 0 &&
    ui.sheet === null &&
    !ui.onboarding &&
    ui.details === null &&
    ui.toasts.length === 0 &&
    !ui.jarPop &&
    (drag?.getState().source ?? null) === null &&
    !useCanvas.getState().tiles.some((t) => t.pending) &&
    !keep.open &&
    !keep.shownThisLoad &&
    (typeof document === "undefined" || document.visibilityState === "visible")
  );
}

/** A natural break: the player just finished something and has not started the next thing. */
let atBreak = false;

/** Something happened: the calm spell starts again (only while there is something to wait for). */
export function poke(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if ((useAsk.getState().due || granted) && !asking) idleTimer = setTimeout(onIdle, atBreak ? ASK_BREAK_MS : ASK_IDLE_MS);
}

/** A press or key: whatever break there was is over. */
function pressed(): void {
  atBreak = false;
  poke();
}

function onIdle(): void {
  idleTimer = null;
  if (!askCalm()) return poke();
  if (granted) return showCard();
  if (useAsk.getState().due) void askServer();
}

/** Step 3: the row first. Only `first: true` lets the card show. */
async function askServer(): Promise<void> {
  const s = useGame.getState();
  const id = s.player?.id;
  useAsk.setState({ due: false });
  if (!id || !s.ask || done) return;
  done = true;
  asking = true;
  let first = false;
  /** The server answered: it has the row, or this player is not asked any more. */
  let answered = false;
  try {
    const res = await playerAction({ action: "ask-shown", clientDate: localDay() });
    first = res.action === "ask-shown" && res.first;
    answered = true;
  } catch (e) {
    // 404: not asked any more (switched off, or no longer qualified). Anything else (offline,
    // 429, 5xx) may have written no row: this load is done, but a later one may try again.
    answered = e instanceof ApiFailure && e.status === 404;
  } finally {
    asking = false;
  }
  if (answered) markAskShown(id);
  if (!first) return;
  granted = true;
  // Usually still calm: show at once. If the player started something meanwhile, at the next calm moment.
  if (askCalm()) showCard();
  else poke();
}

function showCard(): void {
  granted = false;
  seen = false;
  touched = false;
  answered = false;
  useAsk.setState({ ...CLOSED, open: "card", arm: useGame.getState().ask ?? useAsk.getState().arm, found: discoveries(useGame.getState()) });
}

const pageVisible = (): boolean => typeof document === "undefined" || document.visibilityState === "visible";

function stopCardTimer(): void {
  if (cardTimer) clearTimeout(cardTimer);
  cardTimer = null;
}

/** The card's own timeout, from now: only for a card seen, untouched, with the page visible. */
function startCardTimer(): void {
  stopCardTimer();
  if (!seen || touched || useAsk.getState().open !== "card" || !pageVisible()) return;
  cardTimer = setTimeout(() => dismissAsk("timeout"), ASK_CARD_MS);
}

/** The page was hidden or shown: a hidden page stops the card's time, a visible one starts it over. */
function cardVisibility(): void {
  if (useAsk.getState().open !== "card") return;
  if (pageVisible()) startCardTimer();
  else stopCardTimer();
}

/**
 * The card is on screen (AskDock: in view, page visible): GA's `shown`, once per card, and the
 * card's ASK_CARD_MS start.
 */
export function askCardSeen(): void {
  if (seen || useAsk.getState().open !== "card" || !pageVisible()) return;
  seen = true;
  track("feedback", { action: "shown", ...base() });
  startCardTimer();
}

/** A press or focus inside the card: it no longer closes by itself. */
export function touchAsk(): void {
  touched = true;
  stopCardTimer();
}

/** "Tell us" or a chip: the card gives way to the writing sheet. */
export function openAskWrite(chip?: AskChip): void {
  if (useAsk.getState().open !== "card") return;
  touchAsk();
  useAsk.setState({ open: "write", chip: chip ?? null, failed: null });
  openSheet("ask");
  if (chip) void sendVote(chip);
  track("feedback", { action: chip ? "chip" : "open", ...base(), ...(chip ? { chip: chipIndex(chip) } : {}) });
}

/** "ask-sent" requests on their way for this card (the tapped chip's and the words'). */
let sendingNow = 0;
/** The server has an answer for this card, or takes none any more (404): closing is no dismiss. */
let answered = false;

/** An "ask-sent" came back. The sheet was closed meanwhile and nothing was stored: that close is a dismiss. */
function sentBack(stored: boolean): void {
  sendingNow--;
  if (stored) answered = true;
  if (sendingNow === 0 && !answered && useAsk.getState().open !== "write") dismissed("write");
}

/** The tapped chip is stored as the answer, whatever happens in the sheet. */
async function sendVote(chip: AskChip): Promise<void> {
  useAsk.setState({ vote: "sending" });
  sendingNow++;
  let stored = true;
  try {
    await playerAction({ action: "ask-sent", clientDate: localDay(), chip });
  } catch (e) {
    // 404: the words got there first, or nothing is asked any more. Either way nothing to retry.
    stored = e instanceof ApiFailure && e.status === 404;
  }
  if (useAsk.getState().open === "write") useAsk.setState({ vote: stored ? "stored" : null });
  sentBack(stored);
}

/**
 * Send: the answer goes to the server (the text as typed, at most ASK_MAX_LEN characters; the
 * server scrubs it), then the sheet closes with the thanks. A failure keeps the sheet and the
 * text and says so; an answer the server will not take any more (404) closes it quietly.
 * Resolves whether it was stored.
 */
export async function sendAsk(text: string): Promise<boolean> {
  const st = useAsk.getState();
  if (st.open !== "write" || st.sending) return false;
  const typed = text.slice(0, ASK_MAX_LEN);
  if ((!st.chip || st.vote !== null) && !typed.trim()) return false;
  useAsk.setState({ sending: true, failed: null });
  sendingNow++;
  try {
    await playerAction({
      action: "ask-sent",
      clientDate: localDay(),
      ...(typed.trim() ? { text: typed } : {}),
      ...(st.chip ? { chip: st.chip } : {}),
    });
  } catch (e) {
    sentBack(e instanceof ApiFailure && e.status === 404);
    if (e instanceof ApiFailure && e.status === 404) {
      closeWrite();
      return false;
    }
    if (useAsk.getState().open !== "write") return false; // closed meanwhile: sentBack settled it
    useAsk.setState({ sending: false, failed: ASK_SEND_FAILED });
    return false;
  }
  sentBack(true);
  const own = ownText(typed, st.chip);
  track("feedback", { action: "sent", ...base(), len_band: lenBand(own.length), ...(st.chip ? { chip: chipIndex(st.chip) } : {}) });
  closeWrite();
  showToast({ kind: "info", text: ASK_THANKS, duration: 5_000, testId: "ask-thanks" });
  return true;
}

function closeWrite(): void {
  useAsk.setState({ ...CLOSED });
  if (useUi.getState().sheet === "ask") openSheet(null);
}

/**
 * Closed without an answer: the card's Close ("close"), its own timeout ("timeout"), or the
 * sheet closed unsent ("write": No thanks, Escape, a swipe or the overlay). Final: nothing asks
 * again. While an answer is on its way the sheet just closes and the answer decides: stored,
 * refused (404), or failed, when sentBack sends this dismiss.
 */
export function dismissAsk(how: AskDismiss): void {
  const st = useAsk.getState();
  if (!st.open) return;
  touchAsk();
  closeWrite();
  if (sendingNow > 0 || answered) return;
  dismissed(how);
}

/** The server's "ask-dismiss" (best-effort) and GA's moment. */
function dismissed(how: AskDismiss): void {
  void playerAction({ action: "ask-dismiss", how }).catch(() => {});
  track("feedback", { action: how === "timeout" ? "timeout" : "dismiss", ...base(), ...(how === "timeout" ? {} : { how }) });
}

let stopWatch: (() => void) | null = null;

/**
 * Start watching for the calm moment (once per page; AskDock calls it). Every change of the
 * stores that say something is going on, every press and key, and the page being hidden or
 * shown restart the calm spell. Also closes the writing step as a dismiss when another sheet
 * takes its place. Returns the stop (tests).
 */
export function startAskWatch(dragStore: DragStore): () => void {
  drag = dragStore;
  if (stopWatch) return stopWatch;
  const subs = [
    useUi.subscribe((ui, was) => {
      if ((was.celebrations.length > 0 && ui.celebrations.length === 0) || (was.sheet !== null && ui.sheet === null)) atBreak = true;
      if (useAsk.getState().open === "write" && ui.sheet !== "ask") dismissAsk("write");
      poke();
    }),
    dragStore.subscribe(poke),
    useCanvas.subscribe((c, was) => {
      if (was.tiles.length > 0 && c.tiles.length === 0) atBreak = true;
      poke();
    }),
    useKeep.subscribe(poke),
  ];
  const doc = typeof document === "undefined" ? null : document;
  doc?.addEventListener("pointerdown", pressed, true);
  doc?.addEventListener("keydown", pressed, true);
  doc?.addEventListener("visibilitychange", poke);
  doc?.addEventListener("visibilitychange", cardVisibility);
  stopWatch = () => {
    for (const off of subs) off();
    doc?.removeEventListener("pointerdown", pressed, true);
    doc?.removeEventListener("keydown", pressed, true);
    doc?.removeEventListener("visibilitychange", poke);
    doc?.removeEventListener("visibilitychange", cardVisibility);
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    stopWatch = null;
  };
  return stopWatch;
}

/** Tests: a fresh page load. */
export function resetAskForTests(): void {
  stopWatch?.();
  stopCardTimer();
  touched = false;
  atBreak = false;
  sendingNow = 0;
  answered = false;
  finds = 0;
  granted = false;
  done = false;
  asking = false;
  seen = false;
  drag = null;
  useAsk.setState({ due: false, arm: null, found: 0, ...CLOSED });
}
