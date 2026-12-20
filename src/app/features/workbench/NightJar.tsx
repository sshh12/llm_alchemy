// The Night Jar on the workbench (lib/nightJar.ts): a round jar at the top right, its two caption
// lines under it (at every width: a phone has them too) and the small popover a tap opens.
// Workbench.tsx renders it only while the game has a jar and the library holds 25 elements, so
// on every other page none of this exists. It is a real button: Tab reaches it, Enter and Space
// tap it, and its spoken name says what is in it. Its GA events by device (jar_shown here,
// jar_planted in actions.ts) are in lib/nightJar.ts.
//
// It sits under the tile layer (styles/jar.css), so it never covers a tile, and its box is one
// of the workbench's obstacles (Workbench.tsx), so no tile comes to rest on it. A tile released
// with the pointer over its round orb, and on no other tile, is offered to it (drag.ts, through
// layoutEls.jarOrb): the caption and the margins of the button are not a place to drop. A tap
// anywhere on the button goes to tapJar (actions.ts), which plants the selected tile, opens a
// ready jar or shows the popover.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { localDay } from "../../../shared/dates.ts";
import { trackOncePerSession } from "../../lib/analytics.ts";
import { useMediaQuery } from "../../lib/hooks.ts";
import { JAR_COPY, jarCaption, jarLabel, jarPopover, jarShown, jarView, pressClosesPopover } from "../../lib/nightJar.ts";
import { useGame } from "../../state/game.ts";
import { useUi } from "../../state/ui.ts";
import { ElementArt } from "../../components/ElementArt.tsx";
import { MoonIcon, SparkleIcon } from "../../components/Icons.tsx";
import { closeJarPopover, jarIsReady, tapJar, useJarUi } from "./actions.ts";
import { layoutEls } from "./layout.ts";

/** How often a tab that stays open and in view looks at the clock for a new local day. */
const DAY_CHECK_MS = 30_000;

/**
 * The local day, kept current while the tab is open: a jar planted yesterday is ready today
 * with no reload. Looked at again when the tab is shown, when the game's own new-day check has
 * run (its `day` moved on), and every half minute for a tab that stays in view over midnight.
 */
function useToday(): string {
  const gameDay = useGame((s) => s.day);
  const [today, setToday] = useState(() => localDay());
  useEffect(() => {
    const look = () => setToday(localDay());
    look();
    const onVisible = () => {
      if (document.visibilityState === "visible") look();
    };
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(look, DAY_CHECK_MS);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
    };
  }, [gameDay]);
  return today;
}

/**
 * Whether the style sheet draws the jar: not on a phone on its side (display: none) and not
 * while the phone's library sheet is open over it (visibility: hidden). styles/jar.css.
 */
function drawn(el: HTMLElement): boolean {
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
}

export function NightJar() {
  const jar = useGame((s) => s.jar);
  const busy = useJarUi((s) => s.busy);
  const offered = useJarUi((s) => s.offered);
  const pop = useJarUi((s) => s.pop);
  const shelf = useUi((s) => s.shelf);
  // The picture in the jar: the element a planting request carries, else the one growing. The
  // catalog's copy when there is one, so art that arrives later shows here too.
  const inside = useGame((s) => {
    const id = offered ?? s.jar?.planted?.id;
    return id ? (s.elements[id] ?? (id === s.jar?.planted?.id ? s.jar.planted : undefined)) : undefined;
  });
  const roomy = useMediaQuery("(min-width: 640px)");
  const today = useToday();
  const button = useRef<HTMLButtonElement>(null);
  const orb = useRef<HTMLSpanElement>(null);
  const popId = useId();
  const view = jar ? jarView(jar, today) : "empty";
  const setDay = jar?.setDay ?? null;

  // The drag engine's drop zone (the round orb), and where the jar's new elements fly out from.
  useLayoutEffect(() => {
    const el = button.current;
    const round = orb.current;
    layoutEls.jar = el;
    layoutEls.jarOrb = round;
    return () => {
      if (layoutEls.jar === el) layoutEls.jar = null;
      if (layoutEls.jarOrb === round) layoutEls.jarOrb = null;
      closeJarPopover();
    };
  }, []);

  useEffect(() => trackOncePerSession("jar", { action: "shown" }), []);

  // The Ask (state/ask.ts) never opens while the jar's popover is up: it reads useUi.jarPop.
  useEffect(() => {
    useUi.setState({ jarPop: pop });
    return () => useUi.setState({ jarPop: false });
  }, [pop]);

  // jar_shown, once per page load, when the jar is first drawn: now, or once the phone turns
  // back (its box comes back) or its library sheet closes (`shelf`). The jar fades back in after
  // the sheet closes, and its visibility reads "hidden" until that transition starts, so the end
  // of the transition is looked at too.
  useEffect(() => {
    const el = button.current;
    if (!el) return;
    const look = () => jarShown(drawn(el));
    look();
    const ro = new ResizeObserver(look);
    ro.observe(el);
    el.addEventListener("transitionend", look);
    return () => {
      ro.disconnect();
      el.removeEventListener("transitionend", look);
    };
  }, [shelf]);

  // The ready toast, once for each planting (actions.ts keeps count by its day): a tab that
  // stays open for days says so again when the next jar is ready.
  useEffect(() => {
    if (view === "ready") jarIsReady();
  }, [view, setDay]);

  // The popover goes with a press anywhere, itself included, and with Escape. A press on the jar
  // is left to the jar's own tap, which closes it.
  useEffect(() => {
    if (!pop) return;
    const onPress = (e: PointerEvent) => {
      const at = e.target as Node | null;
      if (pressClosesPopover(!!at && !!button.current?.contains(at))) closeJarPopover();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeJarPopover();
    };
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [pop]);

  if (!jar) return null;
  const planted = jar.planted?.name ?? null;
  const text = jarPopover(view, planted);
  const open = pop && text !== null;

  return (
    <>
      <button
        ref={button}
        type="button"
        className="night-jar"
        data-testid="night-jar"
        data-state={view}
        data-busy={busy ? "" : undefined}
        aria-label={jarLabel(view, planted)}
        aria-expanded={text === null ? undefined : open}
        aria-controls={open ? popId : undefined}
        onClick={tapJar}
      >
        <span ref={orb} className="nj-orb" aria-hidden="true">
          {inside ? (
            <span className="nj-art">
              <ElementArt element={inside} box={roomy ? 40 : 34} request={false} />
            </span>
          ) : (
            <MoonIcon size={roomy ? 26 : 24} />
          )}
          {inside && (
            <span className="nj-badge">{view === "ready" ? <SparkleIcon size={12} /> : <MoonIcon size={13} />}</span>
          )}
        </span>
        <span className="nj-caption" aria-hidden="true">
          <span className="nj-title">{JAR_COPY.title}</span>
          <span className="nj-status" data-testid="night-jar-caption">
            {jarCaption(view)}
          </span>
        </span>
      </button>
      {open && (
        <div id={popId} className="nj-pop" role="note" data-testid="night-jar-popover">
          {text}
        </div>
      )}
    </>
  );
}
