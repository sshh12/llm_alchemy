// The Ask (lib/ask.ts, state/ask.ts), step 1: the card in the corner, the same spot as Keep's
// dock (the two never show on one page load). The headline and subline of the player's arm, the
// chips, "Tell us" and Close. It never blocks play: no backdrop, no focus taken. It closes itself
// after ASK_CARD_MS on screen untouched (counted from when it is first seen with the page
// visible, and from the start again after the page was hidden); a press or focus inside it keeps it.
// It also starts the watcher for the calm moment, once per page.
import { useEffect, useRef } from "react";
import { CloseIcon } from "../../components/Icons.tsx";
import { ASK_CHIP_COPY, ASK_CHIP_ORDER, ASK_CLOSE, ASK_OTHER, ASK_TELL, askWords } from "../../lib/ask.ts";
import { askCardSeen, dismissAsk, openAskWrite, startAskWatch, touchAsk, useAsk } from "../../state/ask.ts";
import { useDrag } from "../workbench/drag.ts";

/** Drawn and in view: GA's `shown` waits for this, as the Night Jar's jar_shown does. */
function onScreen(el: HTMLElement): boolean {
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && document.visibilityState === "visible";
}

export function AskDock() {
  const open = useAsk((s) => s.open);
  const arm = useAsk((s) => s.arm);
  const found = useAsk((s) => s.found);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => startAskWatch(useDrag), []);

  const card = open === "card";
  useEffect(() => {
    const el = ref.current;
    if (!card || !el) return;
    const look = () => {
      if (onScreen(el)) askCardSeen();
    };
    const io = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && look());
    io?.observe(el);
    if (!io) look();
    document.addEventListener("visibilitychange", look);
    return () => {
      io?.disconnect();
      document.removeEventListener("visibilitychange", look);
    };
  }, [card]);

  if (!card || !arm) return null;
  const words = askWords(arm, found);
  return (
    <div ref={ref} className="ask-dock" data-testid="ask-dock" data-arm={arm} role="status" onPointerDown={touchAsk} onFocus={touchAsk}>
      <div className="ask-head">
        <span className="ask-body">
          <span className="ask-title">{words.headline}</span>
          <span className="ask-text">{words.subline}</span>
        </span>
        <button type="button" className="ask-close" aria-label={ASK_CLOSE} data-testid="ask-close" onClick={() => dismissAsk("close")}>
          <CloseIcon size={18} />
        </button>
      </div>
      <div className="ask-chips">
        {ASK_CHIP_ORDER.map((chip) => (
          <button key={chip} type="button" className="ask-chip" data-testid={`ask-chip-${chip}`} onClick={() => openAskWrite(chip)}>
            {ASK_CHIP_COPY[chip]}
          </button>
        ))}
        <button type="button" className="ask-chip" data-testid="ask-chip-other" onClick={() => openAskWrite()}>
          {ASK_OTHER}
        </button>
      </div>
      <button type="button" className="ask-tell" data-testid="ask-tell" onClick={() => openAskWrite()}>
        {ASK_TELL}
      </button>
    </div>
  );
}
