// The Night Jar (server/game/jar.ts, NIGHT_JAR in server/game/arm.ts, src/shared/jar.ts): a jar at
// the top right of the workbench, for a treatment player whose library holds 25 elements or more.
// The child leaves one of their own elements in it, one new element comes out at once, and on any
// later local day the jar holds three more. Everything it gives already exists with its picture,
// so nothing here waits on the model. No countdown, no streak, no loss: the jar waits.
//   the jar        the button, its caption and its popover (features/workbench/NightJar.tsx, styles/jar.css)
//   planting       a tile released over its round orb and on no other tile (features/workbench/drag.ts,
//                  dropKind.ts), or a selected tile and a tap
//   the answers    plantJar and openJar (features/workbench/actions.ts), folded in by applyJar (state/game.ts)
//   the goal line  one line on the 25 goal toast, when the jar appears (features/workbench/actions.ts)
// This file is the copy, exactly as the child reads it, and the questions those places ask: does
// the jar show, what state is it in, what does a tap do, and what does a failed request say.
// The game has a jar only while the latest bootstrap response carried one (state/game.ts `jar`):
// without it nothing here is reached and the workbench is today's. The same on a computer that
// forgets its player, until the lab on screen is saved there (jarKept).
//
// It is an experiment. Its record is kept with its flag (NIGHT_JAR in server/game/arm.ts):
// randomized by player on id digit 33, new and returning players alike, alongside never
// empty-handed (digit 30) and "Not saved" (digit 28), and read on Sat 2027-02-27. If it is
// removed, the client's part goes in the same change: this file, NightJar.tsx, styles/jar.css
// and its import, the jar's cases in dropKind.ts (with overOrb and targetOverJar) and drag.ts
// with layoutEls.jar and jarOrb, the jar section and jarTip in actions.ts, `jar` in state/game.ts
// (jarActive, applyJar, hideJar, refreshForJar, and the jar in refreshGame), `around`, clearUnder
// and clearOfJar in state/canvas.ts with tidyLayout's `around`, jarSet and jarOpen in lib/api.ts,
// the "jar", "jar_shown" and "jar_planted" events in lib/analytics.ts, the jar modes of dev/fakeApi.ts, and e2e/night-jar.spec.ts
// with its rows in e2e/README.md.
import type { JarState } from "../../shared/api.ts";
import { JAR_GROWS, JAR_MIN_LIBRARY, jarReady } from "../../shared/jar.ts";
import { deviceClass, track } from "./analytics.ts";
import { ApiFailure } from "./api.ts";
import type { SaveLabState } from "./saveLab.ts";

/** The child-facing words, exactly as they read. */
export const JAR_COPY = {
  /** The extra line of the 25 goal toast, when the jar appears. */
  goalLine: "New in your lab: the Night Jar.",
  title: "Night Jar",
  /** The caption under the title: an empty jar, a growing one, a ready one. */
  empty: "Drop an element in",
  growing: "Ready tomorrow",
  ready: "Ready: tap to open",
  /** The popover of an empty jar. */
  about: "Night Jar. Drop one of your elements in. It grows new elements while you are away, ready tomorrow.",
  /** The popover of a growing jar. */
  waiting: (name: string) => `${name} is growing. Open the jar tomorrow for ${JAR_GROWS} new elements. It waits for you as long as you need.`,
  /** The toast after planting. */
  planted: (name: string) => `${name} is growing in the Night Jar. ${JAR_GROWS} more new elements tomorrow.`,
  /** The toast when nothing can grow from that element (the jar stays empty). */
  refused: (name: string) => `${name} will not grow. Try another element.`,
  /** The toast of a ready jar, once for each planting on a page load, and its button. */
  readyToast: "Your Night Jar is ready.",
  open: "Open",
  /** The toast when an opened jar gave nothing. */
  nothing: "The jar was empty this time. Try another element.",
  /** Several tiles were offered at once (a selection of two or more, a gathered stack). */
  one: "The Night Jar takes one element at a time.",
  /** A request failed (jarFailure): one plain sentence each. */
  offline: "You're offline. The Night Jar needs a connection.",
  limited: "The Night Jar needs a rest. Try again later.",
  closed: "The Night Jar is closed for now.",
  changed: "The Night Jar changed. Take another look.",
  expired: "Your session expired. Reload to keep playing.",
  failed: "The Night Jar did not answer. Try again.",
} as const;

/**
 * The jar a bootstrap response carries, or null when it carries none (the control arm, the jar
 * switched off, an older server) or something that is not a jar. A jar without a planted
 * element is empty, whatever else it says.
 */
export function jarFrom(sent: unknown): JarState | null {
  if (!sent || typeof sent !== "object") return null;
  const { planted, setDay } = sent as Partial<JarState>;
  if (!planted || typeof planted !== "object" || typeof planted.id !== "string") return { planted: null, setDay: null };
  return { planted, setDay: typeof setDay === "string" ? setDay : null };
}

/**
 * Whether the jar's promise can be kept on this computer. "3 more new elements tomorrow" is
 * broken where the computer forgets its player when the child signs out ("Not saved",
 * lib/saveLab.ts): tomorrow starts a new lab, with nothing growing in it. So a browser that was
 * told its computer forgets has no jar while the lab on screen is not saved there. This holds
 * in either "Not saved" arm: the browser keeps the flag for both, and the control arm's lab is
 * forgotten just the same. A lab that is saved there (its key was typed back, or opened it) has
 * the jar as anywhere, and so has every computer that was never flagged.
 */
export const jarKept = (lab: Pick<SaveLabState, "forgets" | "saved">): boolean => !lab.forgets || lab.saved;

/**
 * Whether the jar is on the workbench: the game has one, the library holds JAR_MIN_LIBRARY
 * elements or more, and the lab will still be here when the jar is ready (jarKept). This is the
 * one answer every part of the jar asks for (state/game.ts jarActive): where it is no, there is
 * no jar, no line about it on the goal toast and no toast of its own.
 */
export const jarShows = (jar: JarState | null, mine: number, lab: Pick<SaveLabState, "forgets" | "saved">): jar is JarState =>
  jar !== null && mine >= JAR_MIN_LIBRARY && jarKept(lab);

/** What the jar holds: nothing, an element planted today, or one planted on an earlier local day. */
export type JarView = "empty" | "growing" | "ready";

/** The jar's state on local day `today` ("YYYY-MM-DD"). A growing jar without a day stays growing. */
export function jarView(jar: JarState, today: string): JarView {
  if (!jar.planted) return "empty";
  return jarReady(jar.setDay, today) ? "ready" : "growing";
}

/** The caption under "Night Jar". */
export const jarCaption = (view: JarView): string => JAR_COPY[view];

/** The button's spoken name: what it is, what is in it, and what a tap does. */
export function jarLabel(view: JarView, planted: string | null): string {
  if (view === "empty") return `${JAR_COPY.title}. ${JAR_COPY.empty}.`;
  if (view === "ready") return `${JAR_COPY.title}. ${JAR_COPY.ready}.`;
  return `${JAR_COPY.title}. ${planted ?? "An element"} is growing. ${JAR_COPY.growing}.`;
}

/** The popover's text, or null for a ready jar (a tap opens it instead). */
export function jarPopover(view: JarView, planted: string | null): string | null {
  if (view === "empty") return JAR_COPY.about;
  if (view === "growing") return JAR_COPY.waiting(planted ?? "Your element");
  return null;
}

/**
 * Whether a press closes the jar's open popover. Every press does, one on the popover itself
 * included: it is a note with nothing in it to press, and a child taps it to put it away. Only a
 * press on the jar is left alone (`onJar`): that is a tap on the jar, which closes the popover
 * itself, and closing it here first would make that tap open it again.
 */
export const pressClosesPopover = (onJar: boolean): boolean => !onJar;

/**
 * What a tap on the jar does:
 *   wait   nothing (a request is on its way)
 *   open   open a ready jar
 *   plant  leave the one selected tile's element in an empty jar
 *   one    say that the jar takes one element (two or more tiles are selected)
 *   tell   open or close the popover (an empty jar with nothing selected, a growing jar)
 * `selected`: how many settled workbench tiles are selected.
 */
export type JarTap = "wait" | "open" | "plant" | "one" | "tell";

export function jarTap(view: JarView, busy: boolean, selected: number): JarTap {
  if (busy) return "wait";
  if (view === "ready") return "open";
  if (view === "growing" || selected === 0) return "tell";
  return selected === 1 ? "plant" : "one";
}

/**
 * What a single tile released over the jar's orb does (and on no other tile: that is a merge,
 * features/workbench/dropKind.ts): `plant` in an empty jar, `tell` (the popover) for a growing
 * one, `ready` (the ready toast again) for a ready one, and nothing while a request is on its
 * way. The tile springs back in every case.
 */
export type JarDrop = "wait" | "plant" | "tell" | "ready";

export function jarDrop(view: JarView, busy: boolean): JarDrop {
  if (busy) return "wait";
  return view === "empty" ? "plant" : view === "growing" ? "tell" : "ready";
}

// The GA events by device (lib/analytics.ts): phones and iPads plant far less often than
// computers, and these say where the jar was seen and where it was used. They come with the
// older "jar" event, which they do not replace.

/** Whether jar_shown has gone out on this page load. */
let shownThisLoad = false;

/**
 * jar_shown, once per page load: the first time the jar is drawn on the workbench (`drawn`).
 * A jar that is on the page but not drawn (a phone on its side, the phone's library sheet open
 * over it) waits until it is (features/workbench/NightJar.tsx asks again then).
 */
export function jarShown(drawn: boolean): void {
  if (!drawn || shownThisLoad) return;
  shownThisLoad = true;
  track("jar_shown", { device: deviceClass() });
}

/** jar_planted: a planting succeeded (an element went in and one came out). */
export function jarPlanted(): void {
  track("jar_planted", { device: deviceClass() });
}

/** What a failed jar request means on screen. */
export interface JarFailure {
  /** The one plain toast. */
  text: string;
  /** 404: the jar was switched off (or this player has none). It leaves the workbench. */
  hide: boolean;
  /**
   * 400: the server's jar is not the one on screen (a reply was lost, another tab planted or
   * opened it, or this computer's clock is off), so the game asks for its state again, and shows
   * the elements a lost reply would have brought (features/workbench/actions.ts).
   */
  resync: boolean;
  /** 401: the session is gone, and only a reload brings it back. */
  reload: boolean;
}

/** `online`: navigator.onLine (false only when the browser says it is offline). */
export function jarFailure(e: unknown, online: boolean | undefined): JarFailure {
  const code = e instanceof ApiFailure ? e.code : "network";
  const say = (text: string, over: Partial<JarFailure> = {}): JarFailure => ({ text, hide: false, resync: false, reload: false, ...over });
  if (code === "not_found") return say(JAR_COPY.closed, { hide: true });
  if (code === "bad_request") return say(JAR_COPY.changed, { resync: true });
  if (code === "unauthorized") return say(JAR_COPY.expired, { reload: true });
  if (code === "rate_limited") return say(JAR_COPY.limited);
  if ((code === "network" || code === "timeout") && online === false) return say(JAR_COPY.offline);
  return say(JAR_COPY.failed);
}
