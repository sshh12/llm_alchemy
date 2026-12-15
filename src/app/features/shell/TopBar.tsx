// Top bar: wordmark (→ About), the save pill ("Not saved": computers that forget the player,
// treatment arm, from 1024 px), the school chip (school networks only), daily-challenge chip,
// stats chip, settings.
import { AnimatePresence, m } from "motion/react";
import { useEffect, useRef, useState } from "react";
import type { Tier } from "../../../shared/api.ts";
import { track } from "../../lib/analytics.ts";
import { formatCount, goalProgress, nextMilestone } from "../../lib/format.ts";
import { useMediaQuery } from "../../lib/hooks.ts";
import { saveActive, useGame } from "../../state/game.ts";
import { openSheet } from "../../state/ui.ts";
import { FlameIcon, KeyIcon, LogoMark, SchoolIcon, SettingsIcon, SparkleIcon } from "../../components/Icons.tsx";
import { schoolChipLabel, whoIsMixing } from "../sheets/schoolCopy.ts";

const TIERS: Tier[] = ["easy", "hard", "expert"];
export const TIER_COLOR: Record<Tier, string> = { easy: "var(--easy)", hard: "var(--hard)", expert: "var(--expert)" };
export const TIER_LABEL: Record<Tier, string> = { easy: "Easy", hard: "Hard", expert: "Expert" };

/** A number that rolls when it changes. */
export function Rolling({ value, className = "" }: { value: string | number; className?: string }) {
  return (
    <span className={`relative inline-grid overflow-hidden ${className}`}>
      <AnimatePresence mode="popLayout" initial={false}>
        <m.span
          key={value}
          className="tabular col-start-1 row-start-1"
          initial={{ y: "70%", opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: "-70%", opacity: 0 }}
          transition={{ type: "spring", visualDuration: 0.3, bounce: 0.2 }}
        >
          {value}
        </m.span>
      </AnimatePresence>
    </span>
  );
}

/** How many times `value` has gone up since the game loaded (bootstrap values don't count). */
function useIncreases(value: number): number {
  const ready = useGame((s) => s.status === "ready");
  const prev = useRef<number | null>(null);
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!ready) return;
    if (prev.current !== null && value > prev.current) setCount((c) => c + 1);
    prev.current = value;
  }, [value, ready]);
  return count;
}

/** A tier pip; it pops when the tier is completed during play. */
function Pip({ tier, done }: { tier: Tier; done: boolean }) {
  const pops = useIncreases(done ? 1 : 0);
  return (
    <span
      key={pops}
      className="pip"
      style={{ color: TIER_COLOR[tier] }}
      data-done={done ? "" : undefined}
      data-pop={pops > 0 ? "" : undefined}
    />
  );
}

function ChallengeChip() {
  const challenge = useGame((s) => s.challenge);
  const streak = useGame((s) => s.stats.streak.current);
  const flares = useIncreases(streak);
  const done = new Set(challenge?.targets.filter((t) => t.completed).map((t) => t.tier));
  const label = challenge
    ? `Daily challenges: ${done.size} of 3 complete${streak ? `, ${streak}-day streak` : ""}`
    : "Daily challenges";
  return (
    <button type="button" className="pill-hit" aria-label={label} data-testid="challenge-chip" onClick={() => openSheet("challenges")}>
      <span className="pill">
        <span className="flex items-center gap-[5px]" aria-hidden="true">
          {TIERS.map((t) => (
            <Pip key={t} tier={t} done={done.has(t)} />
          ))}
        </span>
        {streak > 0 && (
          <span className="flex items-center gap-0.5 text-accent" aria-hidden="true">
            <FlameIcon key={flares} size={15} className="flame" data-pulse={flares > 0 ? "" : undefined} />
            <Rolling value={streak} />
          </span>
        )}
      </span>
    </button>
  );
}

/** Progress from the last goal to the next as a small ring. */
function GoalRing({ progress }: { progress: number }) {
  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <svg width={18} height={18} viewBox="0 0 18 18" className="flex-none text-accent" aria-hidden="true" focusable="false">
      <circle cx="9" cy="9" r={r} fill="none" stroke="var(--border-strong)" strokeWidth="2.4" />
      <circle
        cx="9"
        cy="9"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeDasharray={`${(Math.max(0.04, progress) * c).toFixed(2)} ${c.toFixed(2)}`}
        transform="rotate(-90 9 9)"
      />
    </svg>
  );
}

/** The library count toward its next goal ("47/50"), and the world-firsts count. */
function StatsChip() {
  const mine = useGame((s) => s.stats.mine);
  const firsts = useGame((s) => s.stats.firsts);
  const ready = useGame((s) => s.status === "ready");
  const next = nextMilestone(mine);
  const label = `Your elements: ${mine}. Next goal: ${next}.${firsts > 0 ? ` World firsts: ${firsts}.` : ""}`;
  return (
    <button type="button" className="pill-hit" aria-label={label} data-testid="stats-chip" onClick={() => openSheet("stats")}>
      <span className="pill">
        <GoalRing progress={goalProgress(mine)} />
        {ready ? (
          <span data-testid="library-count" data-count={mine}>
            <Rolling value={formatCount(mine)} />
          </span>
        ) : (
          <span className="shimmer h-3 w-8 rounded" />
        )}
        {ready && (
          <span className="-ml-1 hidden text-ink-muted min-[430px]:inline" data-testid="goal-next">
            /{formatCount(next)}
          </span>
        )}
        {ready && firsts > 0 && (
          <span className="hidden items-center gap-0.5 text-gold min-[480px]:inline-flex" data-testid="firsts-count">
            <SparkleIcon size={13} />
            <Rolling value={formatCount(firsts)} />
          </span>
        )}
      </span>
    </button>
  );
}

/**
 * "Your school today": shown only while the server says this network is a school today
 * (game.school). A school icon, the number of alchemists and "at school" (the word from 768 px,
 * the icon alone below 400 px); opens the school sheet.
 */
function SchoolChip() {
  const players = useGame((s) => s.school?.players);
  if (players == null) return null;
  return (
    <button
      type="button"
      className="pill-hit school-chip"
      aria-label={schoolChipLabel(players)}
      title={whoIsMixing(players)}
      data-testid="school-chip"
      onClick={() => {
        track("school", { action: "open" });
        openSheet("school");
      }}
    >
      <span className="pill">
        <SchoolIcon size={16} />
        <Rolling value={formatCount(players)} />
        <span className="school-chip-word">at school</span>
      </span>
    </button>
  );
}

/**
 * "Not saved" (lib/saveLab.ts): a key and "Not saved" in amber until the lab key has been typed
 * back on this browser (or opened the lab here), then "Saved" in green. Opens the Save card.
 * Only while the feature is active, and only from 1024 px: a narrower bar is full, so there the
 * pill is not rendered at all (styles/save.css hides it too, while a window is being resized).
 */
function SavePill() {
  const active = useGame(saveActive);
  const saved = useGame((s) => s.saveLab.saved);
  const roomy = useMediaQuery("(min-width: 1024px)");
  if (!active || !roomy) return null;
  return (
    <button
      type="button"
      className="pill-hit save-pill"
      aria-label={saved ? "Saved: see your lab key" : "Not saved: save your lab"}
      data-testid="save-pill"
      data-saved={saved ? "" : undefined}
      onClick={() => openSheet("saveLab")}
    >
      <span className="pill">
        <KeyIcon size={15} />
        {saved ? "Saved" : "Not saved"}
      </span>
    </button>
  );
}

export function TopBar() {
  const school = useGame((s) => s.school !== null);
  return (
    // data-school: on phones the wordmark gives way to the logo mark while the school chip shows (styles/school.css).
    <header className="topbar" data-school={school ? "" : undefined}>
      {/* The wordmark is the page's main heading (search engines and screen readers). */}
      <h1 className="m-0 flex min-w-0">
        <button
          type="button"
          className="topbar-brand -ml-1 flex min-h-11 min-w-0 items-center gap-1.5 rounded-xl px-1"
          aria-label="Infinite Alchemy: about and how to play"
          onClick={() => openSheet("about")}
        >
          <LogoMark size={28} />
          <span className="topbar-wordmark flex min-w-0 flex-col items-start leading-none">
            {/* Below 380px there is only room for "Alchemy" next to the chips. */}
            <span className="whitespace-nowrap text-[10px] font-semibold uppercase tracking-[0.16em] text-accent max-[339px]:hidden">The original</span>
            <span
              className="whitespace-nowrap font-display text-[21px] font-semibold tracking-[-0.01em] text-ink min-[380px]:text-[16px] min-[420px]:text-[19px] sm:text-[21px]"
              style={{ fontVariationSettings: '"SOFT" 100' }}
            >
              <span className="max-[379px]:hidden">Infinite </span>Alchemy
            </span>
          </span>
        </button>
      </h1>
      <span className="flex-1" />
      <SavePill />
      <SchoolChip />
      <ChallengeChip />
      <StatsChip />
      <button type="button" className="icon-btn" aria-label="Settings" data-testid="menu-button" onClick={() => openSheet("settings")}>
        <SettingsIcon size={21} />
      </button>
    </header>
  );
}
