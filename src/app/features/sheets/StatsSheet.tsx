// Stats: your elements, progress toward the next goal, world firsts (+ list), challenges, how
// many elements the whole world has found, and your lab key (shown only on a tap).
import { useMemo } from "react";
import { formatCount, formatGoal, nextMilestone } from "../../lib/format.ts";
import { secretsFound } from "../../lib/secrets.ts";
import { useGame } from "../../state/game.ts";
import { openDetails, openSheet } from "../../state/ui.ts";
import { Tile } from "../../components/Tile.tsx";
import { LabKeyCard } from "./LabKey.tsx";
import { Sheet } from "./Sheet.tsx";

function Stat({ value, label, accent, testId }: { value: string; label: string; accent?: string; testId?: string }) {
  return (
    <div className="rounded-[18px] bg-surface-2 px-4 py-3" data-testid={testId}>
      {/* Long goal values ("1,247/1,250") step down a size, five-figure goals ("12,000/12,250") another, to fit half a phone sheet. */}
      <p
        className={`font-display tabular font-semibold leading-none tracking-[-0.02em] ${value.length > 11 ? "text-[17px]" : value.length > 8 ? "text-[21px]" : "text-[28px]"}`}
        style={{ color: accent }}
      >
        {value}
      </p>
      <p className="mt-1.5 text-[13px] font-medium text-ink-muted">{label}</p>
    </div>
  );
}

const FIRSTS_SHOWN = 60;

export default function StatsSheet({ open }: { open: boolean }) {
  const stats = useGame((s) => s.stats);
  const owned = useGame((s) => s.owned);
  const firsts = useMemo(() => {
    const els = useGame.getState().elements;
    return Object.entries(owned)
      .filter(([id, o]) => o.first && els[id])
      .sort((a, b) => Date.parse(b[1].discoveredAt) - Date.parse(a[1].discoveredAt))
      .map(([id]) => els[id]!);
  }, [owned]);
  const made = useGame((s) => s.made);
  const copies = useMemo(() => Object.entries(made).reduce((n, [id, c]) => (owned[id]?.first ? n + c : n), 0), [made, owned]);
  const found = open ? secretsFound().length : 0;

  return (
    <Sheet open={open} onOpenChange={(o) => !o && openSheet(null)} title="Your stats" description="Your elements, world firsts and challenge record." testId="stats-sheet">
      <div className="grid grid-cols-2 gap-2.5">
        <Stat value={formatCount(stats.mine)} label="Your elements" />
        <Stat value={formatGoal(stats.mine)} label={`Next goal: ${formatCount(nextMilestone(stats.mine))} elements`} testId="stat-goal" />
        <Stat value={formatCount(stats.firsts)} label="World firsts" accent="var(--gold)" />
        <Stat value={formatCount(stats.challengesCompleted)} label="Challenges completed" />
      </div>
      <p className="mt-3 text-[13px] text-ink-muted">
        Best streak: <span className="font-semibold text-ink">{stats.streak.best} day{stats.streak.best === 1 ? "" : "s"}</span>
      </p>
      <p className="mt-1 text-[13px] text-ink-muted">
        Found by all alchemists: <span className="font-semibold text-ink">{formatCount(stats.known)} elements</span>
      </p>
      {found > 0 && (
        <p className="mt-1 text-[13px] text-ink-muted" data-testid="stat-secrets">
          Lab secrets found: <span className="font-semibold text-ink">{formatCount(found)}</span>
        </p>
      )}
      <div className="mt-4">
        <LabKeyCard />
      </div>

      <h3 className="section-title mb-1 mt-6">World firsts</h3>
      <p className="mb-3 text-[13px] text-ink-muted">Elements nobody had ever made before you.
        {copies > 0 && (
          <span data-testid="stat-made">
            {" "}
            Others have made them <span className="font-semibold text-ink">{formatCount(copies)}</span> {copies === 1 ? "time" : "times"} since.
          </span>
        )}
      </p>
      {firsts.length === 0 ? (
        <p className="rounded-[18px] border border-dashed border-[var(--border-strong)] px-4 py-5 text-center text-[14px] text-ink-muted">
          None yet. Mix something unusual: the first person to create an element gets the gold seal.
        </p>
      ) : (
        <>
          <ul className="flex flex-wrap gap-2">
            {firsts.slice(0, FIRSTS_SHOWN).map((el) => (
              <li key={el.id}>
                <button
                  type="button"
                  className="rounded-[22px]"
                  aria-label={el.name}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    openSheet(null);
                    openDetails({ elementId: el.id, source: "library", anchor: { x: r.left, y: r.top, w: r.width, h: r.height } });
                  }}
                >
                  <Tile element={el} size={72} first />
                </button>
              </li>
            ))}
          </ul>
          {firsts.length > FIRSTS_SHOWN && (
            <p className="mt-2 text-[13px] text-ink-muted">and {formatCount(firsts.length - FIRSTS_SHOWN)} more (filter the library by Firsts)</p>
          )}
        </>
      )}
    </Sheet>
  );
}
