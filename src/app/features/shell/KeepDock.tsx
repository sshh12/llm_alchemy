// "Keep" (lib/keep.ts, state/keep.ts): the dock at the bottom right that holds this device's one
// offer while it is open. The Chromebook card: a title and one line, and Close. The install
// toast: one line, Add (the browser's own install dialog) and Close. It never blocks play: no
// backdrop, no focus taken, and it goes by itself (20 s for the card, 15 s for the toast).
import { CloseIcon } from "../../components/Icons.tsx";
import { KEEP_COPY } from "../../lib/keep.ts";
import { acceptOffer, closeKeep, useKeep } from "../../state/keep.ts";

export function KeepDock() {
  const open = useKeep((s) => s.open);
  if (!open) return null;
  return (
    <div className="keep-dock" data-testid="keep-dock" data-offer={open} role="status">
      {open === "card" ? (
        <span className="keep-body">
          <span className="keep-title">{KEEP_COPY.cardTitle}</span>
          <span className="keep-text">{KEEP_COPY.cardText}</span>
        </span>
      ) : (
        <>
          <span className="keep-body">
            <span className="keep-title">{KEEP_COPY.offerText}</span>
          </span>
          <button type="button" className="keep-add" data-testid="keep-add" onClick={() => void acceptOffer()}>
            {KEEP_COPY.offerAction}
          </button>
        </>
      )}
      <button type="button" className="keep-close" aria-label={KEEP_COPY.close} data-testid="keep-close" onClick={closeKeep}>
        <CloseIcon size={18} />
      </button>
    </div>
  );
}
