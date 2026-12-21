// Workbench actions: spawning, selection, merging (with the optimistic pending tile and
// all feedback tiers), removal, clear, tidy and undo/redo, and the Night Jar (planting,
// opening, and its new elements arriving). The drag engine, keyboard handlers and buttons all
// funnel through here.
import { create } from "zustand";
import type { CombineResponse, ElementDTO, ElementId, LibraryEntry } from "../../../shared/api.ts";
import { localDay } from "../../../shared/dates.ts";
import { JAR_GROWS, JAR_MIN_LIBRARY } from "../../../shared/jar.ts";
import { track, trackOncePerSession } from "../../lib/analytics.ts";
import { ApiFailure, combine, jarOpen, jarSet } from "../../lib/api.ts";
import { formatCount, milestoneReached, nextMilestone } from "../../lib/format.ts";
import { findSpawn, type Pt } from "../../lib/geometry.ts";
import { haptic } from "../../lib/haptics.ts";
import { noteFresh } from "../../lib/images.ts";
import { JAR_COPY, jarDrop, jarFailure, jarPlanted, jarPopover, jarTap, jarView } from "../../lib/nightJar.ts";
import { recipeCache } from "../../lib/recipes.ts";
import { SAVE_COPY } from "../../lib/saveLab.ts";
import { playSound } from "../../lib/sound.ts";
import { SPRING } from "../../lib/spring.ts";
import { KEYS, readString, writeString } from "../../lib/storage.ts";
import {
  addTile,
  clearOfJar,
  isSettled,
  markLeaving,
  MAX_CANVAS_TILES,
  newUid,
  nextFxKey,
  patchTile,
  pushUndo,
  redo,
  removeTiles,
  setFocus,
  setSelection,
  tidy,
  undo,
  useCanvas,
  type SavedTile,
} from "../../state/canvas.ts";
import { customSortForCombine, ingestSortScore } from "../../state/customSort.ts";
import { askAfterDiscovery, useAsk } from "../../state/ask.ts";
import { keepAfterDiscovery } from "../../state/keep.ts";
import { secretAfterMix } from "../../state/secret.ts";
import { applyCombine, applyJar, hideJar, jarActive, openTargetIds, refreshForJar, saveActive, useGame } from "../../state/game.ts";
import { announce, celebrate, dismissToast, openSheet, showToast, useUi, type ToastAction } from "../../state/ui.ts";
import { chooseCelebration, takeDayFirst } from "./celebrate.ts";
import { combineFailedParams, rateLimitCopy } from "./limitCopy.ts";
import { canvasRect, jarPoint, layoutEls, libraryEdge } from "./layout.ts";
import { held, nextMove } from "./poses.ts";

const nameOf = (id: ElementId | null | undefined) => (id ? (useGame.getState().elements[id]?.name ?? "?") : "?");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Focus this tile once it mounts (keyboard spawn). */
let focusOnMount: string | null = null;
export const consumeFocusOnMount = (uid: string) => {
  if (focusOnMount !== uid) return false;
  focusOnMount = null;
  return true;
};

// ------------------------------------------------------------------ undo snackbar

let undoToast: number | null = null;

function offerUndo(text: string, duration = 5_000): void {
  if (undoToast !== null) dismissToast(undoToast);
  undoToast = showToast({
    kind: "undo",
    text,
    duration,
    action: { label: "Undo", run: doUndo },
  });
}

/** Any new layout action replaces the previous undo offer. */
function commit(): void {
  if (undoToast !== null) dismissToast(undoToast);
  undoToast = null;
  pushUndo();
}

export function doUndo(): void {
  if (undoToast !== null) dismissToast(undoToast);
  undoToast = null;
  if (undo()) announce("Undone.");
}

export function doRedo(): void {
  if (redo()) announce("Redone.");
}

// ------------------------------------------------------------------ spawning

function liveCount(): number {
  return useCanvas.getState().tiles.filter((t) => !t.leaving).length;
}

function canvasFull(): boolean {
  if (liveCount() < MAX_CANVAS_TILES) return false;
  showToast({
    kind: "info",
    text: "The workbench is full. Tidy up or clear it to make room.",
    duration: 5_000,
    action: { label: "Clear", run: clearCanvas },
  });
  return true;
}

/** Height of the canvas-bottom band holding the selection pill / Undo snackbar (px). */
const FLOAT_BAND = 64;

/** Free spot for a new tile inside the part of the canvas the player can actually see. */
function spawnPoint(near?: Pt): Pt | null {
  const { tiles, bounds, T, obstacles } = useCanvas.getState();
  if (!bounds) return null;
  const avoid = [...obstacles];
  // A full phone shelf hides the canvas: get it out of the way. A half shelf stays open
  // (the player is browsing) and new tiles go above it.
  const snap = useUi.getState().shelf;
  if (snap === "full") useUi.setState({ shelf: "peek" });
  const c = canvasRect();
  const lib = layoutEls.library?.getBoundingClientRect();
  let visibleBottom = bounds.h;
  if (snap === "half" && c && lib && lib.top < c.bottom && lib.left < c.right && lib.right > c.left) {
    visibleBottom = lib.top - c.top;
    avoid.push({ x: 0, y: visibleBottom, w: bounds.w, h: c.bottom - lib.top });
  }
  // The selection pill and the Undo snackbar float along the bottom: don't spawn under them.
  avoid.push({ x: 0, y: visibleBottom - FLOAT_BAND, w: bounds.w, h: FLOAT_BAND });
  // A free cell is clear of every obstacle. On a workbench with no free cell left the tile goes
  // near the middle or the selected tile, wherever that is: still never under the Night Jar.
  return clearOfJar(
    findSpawn(
      tiles.filter((t) => !t.leaving),
      bounds,
      T,
      near,
      avoid,
    ),
  );
}

/**
 * Tap / Enter on a library element. With a canvas selection this spawns the element and
 * combines it with the selection in one step (or adds it to a multi-selection).
 */
export function spawnElement(elementId: ElementId, opts: { focus?: boolean } = {}): string | null {
  if (canvasFull()) return null;
  const { selection, multi, tiles } = useCanvas.getState();
  const selected = selection.map((u) => tiles.find((t) => t.uid === u)).filter((t) => !!t && isSettled(t));
  const anchor = selected[selected.length - 1];
  const p = spawnPoint(anchor ? { x: anchor.x, y: anchor.y } : undefined);
  if (!p) return null;
  commit();
  const uid = addTile({ elementId, x: p.x, y: p.y, enterFrom: libraryEdge(), fx: "spawn", fxKey: nextFxKey() });
  trackOncePerSession("first_tile", { via: "tap" });
  if (anchor && !multi) {
    void mergeTiles([...selected.map((t) => t!.uid), uid], { x: anchor.x, y: anchor.y }, { snapshot: false });
    return uid;
  }
  if (anchor && multi && selection.length < 4) {
    setSelection([...selection, uid], true);
    announce(`${nameOf(elementId)} added. ${selection.length + 1} selected.`);
    return uid;
  }
  if (opts.focus) {
    focusOnMount = uid;
    setFocus(uid);
  }
  announce(`${nameOf(elementId)} added to the workbench.`);
  return uid;
}

/**
 * A library ghost dropped on empty canvas. Returns the new tile uid. Let go on the Night Jar's
 * caption or beside its orb, the tile comes to rest clear of the jar, as a moved tile does.
 */
export function dropNewTile(elementId: ElementId, at: Pt, from: Pt, snapshot = true): string | null {
  if (canvasFull()) return null;
  if (snapshot) commit();
  const rest = clearOfJar(at);
  const uid = addTile({ elementId, x: rest.x, y: rest.y, enterFrom: from, fx: "drop", fxKey: nextFxKey() });
  trackOncePerSession("first_tile", { via: "drag" });
  return uid;
}

// ------------------------------------------------------------------ selection (tap path)

export function tapTile(uid: string, opts: { shift?: boolean } = {}): void {
  const { selection, multi, tiles } = useCanvas.getState();
  const tile = tiles.find((t) => t.uid === uid);
  if (!tile || !isSettled(tile)) return;
  if (multi || opts.shift) {
    if (selection.includes(uid)) setSelection(selection.filter((u) => u !== uid), true);
    else if (selection.length < 4) setSelection([...selection, uid], true);
    const n = useCanvas.getState().selection.length;
    announce(n ? `${n} selected.` : "Selection cleared.");
    return;
  }
  if (selection.length === 0) {
    setSelection([uid], false);
    announce(`${nameOf(tile.elementId)} selected. Choose another element to combine.`);
    return;
  }
  if (selection[0] === uid) {
    setSelection([]);
    announce("Selection cleared.");
    return;
  }
  const first = tiles.find((t) => t.uid === selection[0]);
  setSelection([]);
  if (first && isSettled(first)) void mergeTiles([first.uid, uid], { x: tile.x, y: tile.y });
}

export function setMultiSelect(on: boolean): void {
  const { selection } = useCanvas.getState();
  setSelection(selection, on);
}

export function combineSelection(): void {
  const { selection, tiles } = useCanvas.getState();
  const sel = selection.map((u) => tiles.find((t) => t.uid === u)).filter((t) => !!t && isSettled(t));
  if (sel.length < 2) return;
  const at = sel[0]!;
  setSelection([]);
  void mergeTiles(
    sel.map((t) => t!.uid),
    { x: at.x, y: at.y },
  );
}

export function clearSelection(): void {
  setSelection([]);
}

// ------------------------------------------------------------------ merging

const ERROR_COPY: Partial<Record<ApiFailure["code"], string>> = {
  budget_exhausted: "The lab is out of fresh reagents for today. Known recipes still work!",
  fizzled: "That mix fizzled. Try something new.",
  ai_unavailable: "The alchemist is catching their breath. Try again in a moment.",
  not_owned: "You don't have one of those yet.",
  timeout: "That took too long. Give it another try.",
};

function failureMessage(e: unknown): { text: string; until?: number; spoken?: string } {
  const f = e instanceof ApiFailure ? e : new ApiFailure("network", "network");
  // Short waits count down; long ones (hour/day rules) name the local time they end; the
  // platform rule names the shared network (limitCopy.ts).
  if (f.code === "rate_limited") return rateLimitCopy(f.retryAfterMs, f.limit);
  if (f.code === "network") {
    return {
      text: navigator.onLine === false
        ? "You're offline. New mixes need a connection."
        : "Couldn't reach the lab. Check your connection and try again.",
    };
  }
  if (f.code === "unauthorized") return { text: "Your session expired. Reload to keep playing." };
  return { text: ERROR_COPY[f.code] ?? "Something went wrong. Try again." };
}

interface MergeOpts {
  /** Push an undo snapshot first (false when the caller already did). */
  snapshot?: boolean;
}

/**
 * Combine 2–4 canvas tiles: inputs are absorbed into `at`, a pending crucible tile
 * appears there, and the result replaces it when the server (or the local recipe
 * cache) answers. On failure the inputs spring back to where they were.
 */
export async function mergeTiles(uids: readonly string[], at: Pt, opts: MergeOpts = {}): Promise<void> {
  const { tiles } = useCanvas.getState();
  const inputs = uids
    .map((u) => tiles.find((t) => t.uid === u))
    .filter((t): t is NonNullable<typeof t> => !!t && !t.pending && !t.leaving && !!t.elementId)
    .slice(0, 4);
  if (inputs.length < 2) return;
  if (opts.snapshot !== false) commit();
  const undoEntry = useCanvas.getState().undo.at(-1);

  const saved: SavedTile[] = inputs.map((t) => ({ uid: t.uid, elementId: t.elementId!, x: t.x, y: t.y }));
  const ids = saved.map((t) => t.elementId);
  const pendingUid = newUid();
  addTile({ uid: pendingUid, elementId: null, x: at.x, y: at.y, pending: { ingredients: ids, inputs: saved } });
  markLeaving(
    saved.map((t) => t.uid),
    at,
  );
  haptic("merge");
  playSound("merge");
  announce(`Combining ${ids.map(nameOf).join(" and ")}…`);

  const game = useGame.getState();
  const cached = recipeCache.get(ids);
  const local = !!cached && !!game.owned[cached] && !!game.elements[cached] && !openTargetIds(game).has(cached);
  const started = performance.now();
  let res: CombineResponse;
  try {
    if (local) {
      res = { result: game.elements[cached]!, newForPlayer: false, firstEver: false, recipeNew: false, completed: [] };
    } else {
      // An active custom sort rides along so a new discovery is scored in the same call.
      const sent = customSortForCombine();
      res = await combine({ ids, clientDate: localDay(), ...(sent ? { sort: sent.spec } : {}) });
      // The server has it but this screen does not (its first reply was lost before a retry, or it
      // was found in another tab or on another device): here it is new, so it joins the library.
      // Such an answer has no entry: applyCombine takes its gold seal from `first` (isFirstDiscoverer).
      if (!res.newForPlayer && !useGame.getState().owned[res.result.id]) res = { ...res, newForPlayer: true };
      // Before applyCombine adds it to `owned`, so the sort engine never asks for it again.
      if (sent) ingestSortScore(sent.key, res);
    }
  } catch (e) {
    failMerge(pendingUid, saved, at, e, undoEntry);
    return;
  }
  // Let the absorb + crucible read as a beat even when the answer is instant.
  const minPending = local ? 420 : 260;
  const elapsed = performance.now() - started;
  if (elapsed < minPending) await sleep(minPending - elapsed);
  succeedMerge(pendingUid, ids, res, local);
}

function failMerge(pendingUid: string, saved: SavedTile[], at: Pt, e: unknown, undoEntry: SavedTile[] | undefined): void {
  const s = useCanvas.getState();
  // Forget the undo snapshot taken for this merge: the layout is being restored.
  if (undoEntry) useCanvas.setState({ undo: s.undo.filter((u) => u !== undoEntry) });
  if (s.tiles.some((t) => t.uid === pendingUid)) {
    removeTiles([pendingUid]);
    for (const t of saved) addTile({ ...t, enterFrom: at, fx: "restore", fxKey: nextFxKey() });
  }
  // code, plus the rule that refused (limit) and the server's retry hint, bucketed (retry_s).
  track("combine_failed", combineFailedParams(e));
  const { text, until, spoken } = failureMessage(e);
  showToast({
    kind: "error",
    text,
    until,
    // A rate-limit message without a countdown is a sentence to read: give it a little longer.
    duration: until ? Math.min(60_000, until - Date.now()) : spoken ? 8_000 : 4_500,
    action: e instanceof ApiFailure && e.code === "unauthorized" ? { label: "Reload", run: () => location.reload() } : undefined,
  });
  haptic("error");
  playSound("error");
  announce(spoken ?? text, true);
}

function succeedMerge(pendingUid: string, ids: ElementId[], res: CombineResponse, local: boolean): void {
  const result = res.result;
  const mineBefore = useGame.getState().stats.mine;
  // The challenge tiers this answer ticked on this screen (game.ts tiersDoneHere): not always the
  // ones the server calls newly completed. A cached answer ticks none.
  const ticked = local ? [] : applyCombine(res);
  const rung = milestoneReached(mineBefore, useGame.getState().stats.mine);
  if (res.newForPlayer) noteFresh(result.id); // its art jumps the queue (src/app/lib/images.ts)
  recipeCache.set(ids, result.id);
  writeString(KEYS.merged, "1");

  const onCanvas = useCanvas.getState().tiles.some((t) => t.uid === pendingUid);
  const fx = res.firstEver ? "first" : res.newForPlayer ? "new" : "pop";
  if (onCanvas) patchTile(pendingUid, { elementId: result.id, pending: undefined, fx, fxKey: nextFxKey() });

  const recipe = `${ids.map(nameOf).join(" + ")} → ${result.name}`;
  track("combine", { inputs: ids.length, cached: local, new: res.newForPlayer });
  trackOncePerSession("first_combine", { inputs: ids.length });
  const goal = rung ? reachedMilestone(rung) : "";
  if (res.firstEver) {
    haptic("first");
    playSound("first");
    announce(`First discovery in the world: ${result.name}!${goal}`);
    celebrateFirst(result, ids);
    track("first_discovery", { rarity: result.rarity, notable: result.notable });
    track("discovery", { first: true, rarity: result.rarity });
  } else if (res.newForPlayer) {
    haptic("new");
    playSound("new");
    announce(`New: ${result.name}.${goal}`);
    showToast({ kind: "new", text: result.name, elementId: result.id, notable: result.notable, duration: 2_500 });
    track("discovery", { first: false, rarity: result.rarity });
  } else {
    announce(`${result.name}.`);
  }
  if (onCanvas) offerUndo(recipe);
  // The card draws its targets from the challenge on screen: without one it would open empty.
  if (ticked.length > 0 && useGame.getState().challenge) celebrate({ kind: "challenge", tiers: ticked });
  for (const tier of ticked) track("challenge_complete", { tier });
  if (onCanvas) secretAfterMix(ids); // a lab secret (lib/secrets.ts), after any card has closed
  // "Keep" (state/keep.ts): a discovery can be the moment of this device's one offer, unless
  // the Ask's card has the corner. The Ask (state/ask.ts) only counts it: it never opens here,
  // where a celebration may just have been queued, but after a calm spell (startAskWatch).
  if (useGame.getState().stats.mine > mineBefore) {
    if (!useAsk.getState().open) keepAfterDiscovery(mineBefore);
    askAfterDiscovery();
  }
  if (useGame.getState().day !== localDay()) {
    showToast({
      kind: "info",
      text: "It's a new day: fresh challenges are ready.",
      duration: 10_000,
      action: { label: "Refresh", run: () => location.reload() },
    });
  }
}

// ------------------------------------------------------------------ world-firsts and goals

/**
 * The full card or an inline gold toast (celebrate.ts). Either way the tile keeps its gold seal
 * and Share stays in its menu.
 */
function celebrateFirst(result: ElementDTO, ids: ElementId[]): void {
  if (chooseCelebration({ dayFirst: takeDayFirst(), notable: result.notable, rarity: result.rarity }) === "card") {
    celebrate({ kind: "first", elementId: result.id, ingredients: ids, at: new Date().toISOString() });
  } else {
    showToast({ kind: "first", text: `First discovery! You're the first to make ${result.name}`, elementId: result.id, notable: result.notable, duration: 5_000 });
  }
}

/** The one extra line a goal toast can carry, and the button beside it (the Night Jar's line has none). */
interface GoalTip {
  text: string;
  action?: ToastAction;
}

/** The one extra line of the 50-element goal toast, and its button to the key in Stats (features/sheets/LabKey.tsx). */
const LAB_KEY_TIP_RUNG = 50;
const LAB_KEY_TIP = "Tip: a lab key opens this lab on any computer.";

/** The 50 goal, once per browser: by now there is a lab worth getting back (the lab key). */
function labKeyTip(rung: number): GoalTip | undefined {
  if (rung !== LAB_KEY_TIP_RUNG || readString(KEYS.labKeyTip) === "1") return undefined;
  writeString(KEYS.labKeyTip, "1");
  // Stats opens with the key card near the top; its words still wait for "Show my lab key".
  return { text: LAB_KEY_TIP, action: { label: "See my key", run: () => openSheet("stats") } };
}

/** The goals whose toast tells a child on a computer that forgets its player to save the lab. */
const SAVE_TIP_RUNGS: readonly number[] = [25, 50];

/**
 * "Not saved" (lib/saveLab.ts): while the feature is active and this lab is not saved, the 25 and
 * 50 goals say so and offer the Save card. At 50 it stands in for the lab key tip, which is left
 * unused for a later lab. A saved lab, and every other player, gets today's toasts.
 */
function saveTip(rung: number): GoalTip | undefined {
  const game = useGame.getState();
  if (!saveActive(game) || game.saveLab.saved || !SAVE_TIP_RUNGS.includes(rung)) return undefined;
  return { text: SAVE_COPY.tip, action: { label: SAVE_COPY.tipAction, run: () => openSheet("saveLab") } };
}

/**
 * The Night Jar (lib/nightJar.ts) appears with the library's 25th element, which is the first
 * goal: on a page that has a jar, that goal's toast says so. No button: the jar is on the
 * workbench. Where "Not saved" has the line (a computer that forgets a lab that is not saved),
 * there is no jar to announce: jarActive is false there, in either "Not saved" arm.
 */
function jarTip(rung: number): GoalTip | undefined {
  return rung === JAR_MIN_LIBRARY && jarActive(useGame.getState()) ? { text: JAR_COPY.goalLine } : undefined;
}

/**
 * A library goal was reached: an inline toast (never a modal). Returns a sentence for the
 * screen-reader announcement.
 */
function reachedMilestone(rung: number): string {
  const next = nextMilestone(rung);
  const tip = saveTip(rung) ?? labKeyTip(rung) ?? jarTip(rung);
  showToast({
    kind: "milestone",
    text: `Goal reached: ${formatCount(rung)} elements! Next goal: ${formatCount(next)}.`,
    milestone: { rung, next, tip: tip?.text },
    // The extra line needs time to be read.
    duration: tip ? 9_000 : 3_500,
    action: tip?.action,
  });
  // A tip's button sits after <main> and is hard to reach in time, so the sentence says where the key is.
  return ` Goal reached: ${formatCount(rung)} elements.${tip ? ` ${tip.text}${tip.action ? " Your lab key is in Stats." : ""}` : ""}`;
}

// ------------------------------------------------------------------ the Night Jar (lib/nightJar.ts)

/**
 * What the jar's button shows beyond the game's `jar`: a request on its way, the element a
 * planting request carries (its picture sits in the jar until the answer), and whether the
 * popover is open.
 */
export const useJarUi = create<{ busy: boolean; offered: ElementId | null; pop: boolean }>(() => ({ busy: false, offered: null, pop: false }));

/** The jar's new elements come out one by one, this far apart. */
const JAR_GAP_MS = 600;
/** A tile from the jar has landed on the workbench by now, and gets the sparkle of a new discovery. */
const JAR_LAND_MS = 380;

/**
 * The ready toast, while it is up, and the planting (the jar's setDay) this page load has shown
 * it for on its own. Kept by planting, not once for the page: a tab that stays open for days
 * says so again when the next jar is ready.
 */
let readyToast: number | null = null;
let readyToldFor: string | null = null;

/** The jar on screen and its state on this local day, or null when no jar is on the workbench. */
function jarNow() {
  const game = useGame.getState();
  if (!jarActive(game) || !game.jar) return null;
  return { jar: game.jar, view: jarView(game.jar, localDay()), busy: useJarUi.getState().busy };
}

/** Open or close the jar's popover. Opening it also speaks its text. */
function tellJar(open: boolean): void {
  const now = jarNow();
  const text = now ? jarPopover(now.view, now.jar.planted?.name ?? null) : null;
  useJarUi.setState({ pop: open && text !== null });
  if (open && text) announce(text);
}

/** Close the jar's popover (a press anywhere else, Escape, or the jar leaving the workbench). */
export function closeJarPopover(): void {
  if (useJarUi.getState().pop) useJarUi.setState({ pop: false });
}

function sayOne(): void {
  useJarUi.setState({ pop: false });
  showToast({ kind: "info", text: JAR_COPY.one, duration: 4_500 });
  announce(JAR_COPY.one);
}

/** "Your Night Jar is ready." with its Open button. */
function offerOpen(): void {
  if (readyToast !== null) dismissToast(readyToast);
  readyToast = showToast({
    kind: "info",
    testId: "jar-ready",
    text: JAR_COPY.readyToast,
    duration: 10_000,
    action: { label: JAR_COPY.open, run: () => void openJar() },
  });
  announce(JAR_COPY.readyToast);
}

/** The jar on the workbench is ready (NightJar.tsx): the ready toast, once for each planting on a page load. */
export function jarIsReady(): void {
  const now = jarNow();
  if (now?.view !== "ready" || now.jar.setDay === readyToldFor) return;
  readyToldFor = now.jar.setDay;
  offerOpen();
}

/** A tap on the jar, or Enter or Space on it (lib/nightJar.ts jarTap). */
export function tapJar(): void {
  const now = jarNow();
  if (!now) return;
  const { selection, tiles } = useCanvas.getState();
  const picked = selection.map((u) => tiles.find((t) => t.uid === u)).filter((t) => !!t && isSettled(t));
  const what = jarTap(now.view, now.busy, picked.length);
  if (what === "open") void openJar();
  else if (what === "plant") {
    // The tile stays on the workbench: nothing is used up.
    setSelection([]);
    void plantJar(picked[0]!.elementId!);
  } else if (what === "one") sayOne();
  else if (what === "tell") tellJar(!useJarUi.getState().pop);
}

/** A single tile was released over the jar (drag.ts). It has sprung back; its element is offered to the jar. */
export function dropOnJar(elementId: ElementId): void {
  const now = jarNow();
  if (!now) return;
  const what = jarDrop(now.view, now.busy);
  if (what === "plant") void plantJar(elementId);
  else if (what === "tell") tellJar(true);
  else if (what === "ready") offerOpen();
}

/** A gathered stack was released over the jar (drag.ts). It has sprung back: the jar takes one element. */
export function stackOnJar(): void {
  if (jarNow()) sayOne();
}

/**
 * Leave the player's own element in the empty jar. One new element comes out at once and the
 * jar grows until a later local day; when nothing can grow from that element the jar stays
 * empty and says so. A request that fails leaves the jar as it was (jarFailed).
 */
export async function plantJar(elementId: ElementId): Promise<void> {
  const now = jarNow();
  const game = useGame.getState();
  const element = game.elements[elementId];
  if (!now || now.busy || now.view !== "empty" || !element || !game.owned[elementId]) return;
  useJarUi.setState({ busy: true, offered: elementId, pop: false });
  try {
    const res = await jarSet(elementId, localDay());
    const mineBefore = useGame.getState().stats.mine;
    applyJar(res.jar, res.granted);
    if (!res.jar.planted) {
      const text = JAR_COPY.refused(element.name);
      track("jar", { action: "refused" });
      showToast({ kind: "info", text, duration: 5_000 });
      announce(text);
      return;
    }
    track("jar", { action: "set" });
    jarPlanted();
    const goal = jarGave(res.granted, mineBefore);
    const text = JAR_COPY.planted(res.jar.planted.name);
    showToast({ kind: "info", text, duration: 7_000 });
    announce(`${newNames(res.granted)}${goal} ${text}`.trim());
  } catch (e) {
    jarFailed(e);
  } finally {
    useJarUi.setState({ busy: false, offered: null });
  }
}

/**
 * Open a jar planted on an earlier local day: up to three new elements arrive one by one and
 * the jar is empty again. A jar that gave nothing says so.
 */
export async function openJar(): Promise<void> {
  const now = jarNow();
  if (!now || now.busy) return;
  if (readyToast !== null) dismissToast(readyToast);
  readyToast = null;
  // The clock went back since the toast offered it: the jar says when it is ready.
  if (now.view !== "ready") return tellJar(true);
  useJarUi.setState({ busy: true, pop: false });
  try {
    const res = await jarOpen(localDay());
    const mineBefore = useGame.getState().stats.mine;
    applyJar(res.jar, res.granted);
    track("jar", { action: "open" });
    if (res.granted.length === 0) {
      showToast({ kind: "info", text: JAR_COPY.nothing, duration: 5_000 });
      announce(JAR_COPY.nothing);
      return;
    }
    announce(`${newNames(res.granted)}${jarGave(res.granted, mineBefore)}`);
  } catch (e) {
    jarFailed(e);
  } finally {
    useJarUi.setState({ busy: false });
  }
}

/** "New: Geyser." or "New: Geyser, Cloud and Rain." for the screen reader ("" for none). */
function newNames(entries: readonly LibraryEntry[]): string {
  if (entries.length === 0) return "";
  const names = entries.map((e) => e.name);
  return `New: ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]}.`;
}

/**
 * The jar's new elements, already in the library (applyJar), arrive on screen one by one with a
 * new discovery's treatment. A goal they reach gets its toast after the last of them, so the
 * three toasts on screen never push it out. Returns the goal's sentence for the screen reader
 * when it was shown at once (a single element), else "".
 */
function jarGave(entries: readonly LibraryEntry[], mineBefore: number): string {
  entries.forEach((e, i) => (i === 0 ? jarArrival(e) : setTimeout(() => jarArrival(e), i * JAR_GAP_MS)));
  const rung = milestoneReached(mineBefore, useGame.getState().stats.mine);
  if (!rung) return "";
  if (entries.length <= 1) return reachedMilestone(rung);
  setTimeout(() => announce(reachedMilestone(rung).trim()), (entries.length - 1) * JAR_GAP_MS + 100);
  return "";
}

/**
 * One new element from the jar: the sound, the buzz and the toast of a new discovery, and a tile
 * that flies out of the jar onto the workbench. It is no combine and no world-first: no combine
 * or discovery event, no card, no recipe.
 */
function jarArrival(e: LibraryEntry): void {
  haptic("new");
  playSound("new");
  showToast({ kind: "new", text: e.name, elementId: e.id, notable: e.notable, duration: 2_500 });
  jarTile(e.id);
}

/** Put a new element from the jar on the workbench, when there is room and it can be seen. An undo step, like a tapped library element. */
function jarTile(elementId: ElementId): void {
  if (liveCount() >= MAX_CANVAS_TILES) return;
  const at = spawnPoint();
  if (!at) return;
  commit();
  const uid = addTile({ elementId, x: at.x, y: at.y, enterFrom: jarPoint() ?? libraryEdge(), fx: "spawn", fxKey: nextFxKey() });
  // A tile's sparkle plays on a tile that is already there, so it follows the landing. Not on a
  // tile that was picked up or put away in the meantime.
  setTimeout(() => {
    const tile = useCanvas.getState().tiles.find((t) => t.uid === uid);
    if (tile && isSettled(tile) && !held.has(uid)) patchTile(uid, { fx: "new", fxKey: nextFxKey() });
  }, JAR_LAND_MS);
}

/**
 * A jar request failed: one plain toast, and the jar stays as it was. Except: 404 means the jar
 * was switched off, so it leaves the workbench; and 400 means the server's jar is not the one on
 * screen (a lost reply, another tab), so the game asks for its state again (resyncJar).
 */
function jarFailed(e: unknown): void {
  const f = jarFailure(e, typeof navigator === "undefined" ? undefined : navigator.onLine);
  if (f.hide) hideJar();
  if (f.resync) void resyncJar();
  showToast({
    kind: f.hide ? "info" : "error",
    text: f.text,
    duration: 5_000,
    action: f.reload ? { label: "Reload", run: () => location.reload() } : undefined,
  });
  if (!f.hide) {
    haptic("error");
    playSound("error");
  }
  announce(f.text, !f.hide);
}

/**
 * The server's jar is not the one on screen: ask for the game's state again, silently. When the
 * answer brings elements this screen did not have, the reply that gave them was lost (a
 * planting's one, or an opening's three): they arrive the way they would have, as tiles and new
 * discovery toasts, with the goal they reach. Once: from here on the screen has them, so no
 * later answer brings them again. More than a jar gives at a time is not a lost reply: those
 * were found in another tab or on another device, and join the library quietly, as they do on a
 * new day's refresh.
 */
async function resyncJar(): Promise<void> {
  const { added, mineBefore } = await refreshForJar();
  if (added.length === 0 || added.length > JAR_GROWS) return;
  announce(`${newNames(added)}${jarGave(added, mineBefore)}`);
}

// ------------------------------------------------------------------ remove / clear / tidy

export function removeTile(uid: string, toLibrary = false): void {
  const t = useCanvas.getState().tiles.find((x) => x.uid === uid);
  if (!t || !isSettled(t)) return;
  commit();
  markLeaving([uid], toLibrary ? libraryEdge() : undefined);
  offerUndo(`Put ${nameOf(t.elementId)} away`);
}

export function clearCanvas(): void {
  const live = useCanvas.getState().tiles.filter(isSettled);
  if (live.length === 0) return;
  commit();
  markLeaving(live.map((t) => t.uid));
  setSelection([]);
  offerUndo("Workbench cleared", 8_000);
  announce("Workbench cleared. Press Control Z to undo.");
}

export function tidyCanvas(): void {
  const live = useCanvas.getState().tiles.filter((t) => !t.leaving);
  if (live.length === 0) return;
  commit();
  live.forEach((t, i) => nextMove.set(t.uid, { ...SPRING.tidy, delay: i * 15 }));
  tidy();
  announce("Workbench tidied.");
}

/** Ingredient names for a recipe row ("Fire + Water"). */
export const recipeLabel = (ids: readonly ElementId[]) => ids.map(nameOf).join(" + ");

/** True while the shelf should get out of the way (drag from an expanded phone shelf). */
export function collapseShelf(): void {
  if (useUi.getState().shelf !== "peek") useUi.setState({ shelf: "peek" });
}
