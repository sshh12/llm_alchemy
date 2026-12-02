// "Your school today": how many alchemists are mixing on this school network today and what
// they discovered, newest first. Elements only: no names of players, no ranking, no recipes.
// Opened from the top-bar chip, which shows only while the server says this network is a school.
import { useEffect, useMemo, useRef, useState } from "react";
import type { SchoolWall } from "../../../shared/api.ts";
import { localDay } from "../../../shared/dates.ts";
import { ApiFailure, schoolWall } from "../../lib/api.ts";
import { applySchoolWall, useGame } from "../../state/game.ts";
import { openDetails, openSheet } from "../../state/ui.ts";
import { SkeletonTile, Tile } from "../../components/Tile.tsx";
import { Sheet } from "./Sheet.tsx";
import { schoolSummary, wallTiles } from "./schoolCopy.ts";

const TILE = 72;
/** Reopening within this long shows the wall already loaded (the server caches it a minute too). */
const REUSE_MS = 30_000;

type View =
  | { state: "loading" }
  | { state: "ready"; wall: SchoolWall }
  /** The network is no longer a school today (the class went home, or the day changed). */
  | { state: "quiet" }
  | { state: "error"; limited: boolean };

function Note({ children }: { children: React.ReactNode }) {
  return <p className="school-note">{children}</p>;
}

export default function SchoolSheet({ open }: { open: boolean }) {
  const [view, setView] = useState<View>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const last = useRef<{ wall: SchoolWall; at: number } | null>(null);
  const owned = useGame((s) => s.owned);
  const catalog = useGame((s) => s.elements);

  useEffect(() => {
    if (!open) return;
    if (last.current && Date.now() - last.current.at < REUSE_MS) {
      setView({ state: "ready", wall: last.current.wall });
      return;
    }
    let stale = false;
    setView({ state: "loading" });
    schoolWall(localDay()).then(
      (wall) => {
        if (stale) return;
        last.current = { wall, at: Date.now() };
        applySchoolWall(wall);
        setView({ state: "ready", wall });
      },
      (e: unknown) => {
        if (stale) return;
        if (e instanceof ApiFailure && e.code === "not_found") {
          last.current = null;
          applySchoolWall(null);
          setView({ state: "quiet" });
        } else {
          setView({ state: "error", limited: e instanceof ApiFailure && e.code === "rate_limited" });
        }
      },
    );
    return () => {
      stale = true;
    };
  }, [open, attempt]);

  const tiles = useMemo(() => (view.state === "ready" ? wallTiles(view.wall.elements, (id) => !!owned[id]) : []), [view, owned]);

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && openSheet(null)}
      title="Your school today"
      description="How many alchemists are mixing at your school today, and what they discovered."
      testId="school-sheet"
    >
      <div data-testid="school-wall" data-state={view.state} aria-busy={view.state === "loading"}>
        {view.state === "loading" && (
          <>
            <p className="shimmer h-4 w-4/5 rounded" />
            <ul className="school-grid mt-4" aria-hidden="true">
              {Array.from({ length: 8 }, (_, i) => (
                <li key={i}>
                  <SkeletonTile size={TILE} />
                </li>
              ))}
            </ul>
          </>
        )}

        {view.state === "ready" && (
          <>
            <p className="text-[15px] leading-snug" data-testid="school-summary">
              {schoolSummary(view.wall)}
            </p>
            <h3 className="section-title mb-1 mt-5">Discovered here today</h3>
            {tiles.length === 0 ? (
              <Note>Nothing new yet. Mix something and it will show up here.</Note>
            ) : (
              <>
                <p className="mb-3 text-[13px] text-ink-muted">Newest first. A check marks the ones you already have.</p>
                <ul className="school-grid">
                  {tiles.map(({ element: el, owned: have }) => (
                    <li key={el.id}>
                      <button
                        type="button"
                        className="school-tile"
                        data-testid="school-tile"
                        data-name={el.name}
                        data-owned={have ? "true" : "false"}
                        aria-label={have ? `${el.name}, in your library` : el.name}
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          openSheet(null);
                          openDetails({
                            elementId: el.id,
                            source: have ? "library" : "feed",
                            anchor: { x: r.left, y: r.top, w: r.width, h: r.height },
                          });
                        }}
                      >
                        {/* The catalog's copy when there is one: art painted after the wall loaded shows on the tile. */}
                        <Tile element={catalog[el.id] ?? el} size={TILE}>
                          {have && (
                            <span className="school-have">
                              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                                <path d="m5 12.5 4.5 4.5L19 7.5" />
                              </svg>
                            </span>
                          )}
                        </Tile>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}

        {view.state === "quiet" && <Note>Your school is quiet right now. Check back when your class is mixing.</Note>}

        {view.state === "error" && (
          <div className="text-center">
            <Note>
              {view.limited
                ? "That was a lot of visits. Try again in a little while."
                : "We couldn't load your school just now. Please try again."}
            </Note>
            {!view.limited && (
              <button type="button" className="btn btn-quiet mt-3" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </button>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}
