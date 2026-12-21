// Quick actions / details for an element (long-press, right-click, context-menu key, or a
// tapped toast/feed item): description, rarity (and its place in an active custom sort),
// how you made it, Add / Pin / Share / Put away / Report. Anchored next to the tile (Radix
// Popover with a virtual anchor).
import { Popover } from "radix-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ElementId, ReportReason } from "../../../shared/api.ts";
import { RARITY_LABEL } from "../../../shared/rarity.ts";
import { ApiFailure, reportElement } from "../../lib/api.ts";
import { formatDay } from "../../lib/format.ts";
import { madeSince } from "../../lib/made.ts";
import { recipeCache } from "../../lib/recipes.ts";
import { shareElement } from "../../lib/share.ts";
import { useGame } from "../../state/game.ts";
import { openDetails, showToast, togglePin, useUi } from "../../state/ui.ts";
import { CloseIcon, PinIcon, PlusIcon, ShareIcon } from "../../components/Icons.tsx";
import { Tile } from "../../components/Tile.tsx";
import { CustomSortLine } from "../library/CustomSortBar.tsx";
import { clearSelection, recipeLabel, removeTile, spawnElement } from "../workbench/actions.ts";

const REPORT_CHOICES: { reason: ReportReason; label: string }[] = [
  { reason: "inappropriate", label: "Not appropriate" },
  { reason: "wrong", label: "Doesn't make sense" },
  { reason: "other", label: "Something else" },
];

const FlagIcon = ({ size = 19 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M5 21V4M5 4h11l-2 4 2 4H5" />
  </svg>
);

/** Send a report; the outcome is a toast either way (the menu has closed by then). */
async function sendReport(id: ElementId, reason: ReportReason): Promise<void> {
  try {
    await reportElement({ id, reason });
    showToast({ kind: "info", text: "Thanks for the report.", duration: 3_500 });
  } catch (e) {
    const limited = e instanceof ApiFailure && e.code === "rate_limited";
    showToast({
      kind: "error",
      text: limited ? "Thanks for all your reports today. You can send more tomorrow." : "Couldn't send the report. Please try again later.",
      duration: 4_000,
    });
  }
}

export default function QuickActions() {
  const details = useUi((s) => s.details);
  const el = useGame((s) => (details ? s.elements[details.elementId] : undefined));
  const owned = useGame((s) => (details ? s.owned[details.elementId] : undefined));
  // Today's targets are shown to everyone, so they can be reported without owning them.
  const target = useGame((s) => (details ? (s.challenge?.targets.some((t) => t.element.id === details.elementId) ?? false) : false));
  const makers = useGame((s) => (details ? (s.made[details.elementId] ?? 0) : 0));
  const pinned = useUi((s) => (details ? s.pins.has(details.elementId) : false));
  const [sharing, setSharing] = useState(false);
  /** The element whose "Report" choices are open (an in-menu confirmation step, not a dialog). */
  const [reportingId, setReportingId] = useState<ElementId | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const reportRef = useRef<HTMLButtonElement>(null);
  /** Cancel unmounts the focused choices: hand focus back to "Report this element" (else it falls to <body>). */
  const refocusReport = useRef(false);
  useEffect(() => {
    if (reportingId !== null || !refocusReport.current) return;
    refocusReport.current = false;
    reportRef.current?.focus({ preventScroll: true });
  }, [reportingId]);
  const recipes = useMemo(() => (details ? recipeCache.recipesFor(details.elementId, 2) : []), [details]);

  const anchor = details?.anchor;
  const virtualRef = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          anchor
            ? new DOMRect(anchor.x, anchor.y, anchor.w, anchor.h)
            : new DOMRect(window.innerWidth / 2, window.innerHeight / 3, 0, 0),
      },
    }),
    [anchor],
  );

  if (!details || !el) return null;
  const close = () => openDetails(null);
  const isCanvas = details.source === "canvas";

  return (
    <Popover.Root open onOpenChange={(o) => !o && close()}>
      <Popover.Anchor virtualRef={virtualRef} />
      <Popover.Portal>
        <Popover.Content
          ref={contentRef}
          className="popover"
          side={anchor ? "top" : "bottom"}
          align="center"
          sideOffset={10}
          collisionPadding={12}
          aria-label={`${el.name} details`}
          data-testid="quick-actions"
          onOpenAutoFocus={(e) => {
            // Focus the menu itself (not the close button) so no focus ring flashes on open.
            e.preventDefault();
            contentRef.current?.focus({ preventScroll: true });
          }}
        >
          <div className="relative flex gap-3 p-4 pb-3 pr-11">
            <Tile element={el} size={64} first={owned?.first} />
            <div className="min-w-0 flex-1 self-center">
              <p className="font-display text-[19px] font-semibold leading-tight">{el.name}</p>
              <p className="mt-0.5 text-[12.5px] font-semibold text-ink-muted">
                {RARITY_LABEL[el.rarity]}
                {el.depth != null && ` · depth ${el.depth}`}
                {el.notable && " · ✦ notable"}
              </p>
              <CustomSortLine id={el.id} />
              {owned?.first && (
                <p className="mt-1 text-[12.5px] font-semibold leading-snug text-gold">
                  First discovered by you
                  <span className="block font-medium opacity-80">{formatDay(owned.discoveredAt)}</span>
                  {makers > 0 && (
                    <span className="block font-medium" data-testid="made-since">
                      {madeSince(makers)}
                    </span>
                  )}
                </p>
              )}
            </div>
            <Popover.Close className="icon-btn absolute right-1.5 top-1.5" aria-label="Close">
              <CloseIcon size={18} />
            </Popover.Close>
          </div>
          {(el.description || recipes.length > 0) && (
            <div className="px-4 pb-3 text-[13.5px] text-ink-muted">
              {el.description && <p>{el.description}</p>}
              {recipes.length > 0 && (
                <p className="mt-1">
                  Made from <span className="font-semibold text-ink">{recipes.map((r) => recipeLabel(r)).join(" or ")}</span>
                </p>
              )}
            </div>
          )}
          {!owned && details.source === "feed" && (
            <p className="px-4 pb-3 text-[13.5px] text-ink-muted">Discovered recently by another alchemist. Can you make it too?</p>
          )}
          {owned && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                close();
                clearSelection(); // add a plain copy, don't combine with a selection
                spawnElement(el.id);
              }}
            >
              <PlusIcon size={19} /> {isCanvas ? "Duplicate" : "Add to workbench"}
            </button>
          )}
          {owned && (
            <button
              type="button"
              className="menu-item"
              data-testid="quick-action-pin"
              onClick={() => {
                const now = togglePin(el.id);
                showToast({ kind: "info", text: now ? `Pinned ${el.name} to the front of your library.` : `Unpinned ${el.name}.`, duration: 2_500 });
                close();
              }}
            >
              <PinIcon size={19} /> {pinned ? "Unpin" : "Pin to front"}
            </button>
          )}
          <button
            type="button"
            className="menu-item"
            disabled={sharing}
            onClick={async () => {
              setSharing(true);
              const outcome = await shareElement(
                { element: el, recipe: recipes[0] ? recipeLabel(recipes[0]) : undefined, first: owned?.first, at: owned?.discoveredAt },
                "details",
              );
              setSharing(false);
              if (outcome === "downloaded") showToast({ kind: "info", text: "Card saved, and the link is copied.", duration: 3_500 });
              close();
            }}
          >
            <ShareIcon size={19} /> {sharing ? "Preparing…" : "Share"}
          </button>
          {isCanvas && details.uid && (
            <button
              type="button"
              className="menu-item text-danger"
              onClick={() => {
                close();
                removeTile(details.uid!);
              }}
            >
              <CloseIcon size={19} /> Remove from workbench
            </button>
          )}
          {/* Report: the player's own elements, today's targets, and the feed or school-wall elements they do not have. */}
          {(owned || target || details.source === "feed") &&
            (reportingId === el.id ? (
              <div className="border-t border-border px-4 pb-3 pt-2.5" role="group" aria-label={`Report ${el.name}`} data-testid="report-choices">
                <p className="text-[13.5px] font-semibold text-ink">What's wrong with it?</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {REPORT_CHOICES.map((c, i) => (
                    <button
                      key={c.reason}
                      type="button"
                      className="btn btn-quiet btn-sm"
                      autoFocus={i === 0}
                      onClick={() => {
                        close();
                        void sendReport(el.id, c.reason);
                      }}
                    >
                      {c.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="btn btn-sm text-ink-muted"
                    onClick={() => {
                      refocusReport.current = true;
                      setReportingId(null);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <button ref={reportRef} type="button" className="menu-item text-ink-muted" data-testid="quick-action-report" onClick={() => setReportingId(el.id)}>
                <FlagIcon /> Report this element
              </button>
            ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
