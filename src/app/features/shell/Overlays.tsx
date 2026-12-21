// Lazy-loaded secondary UI (sheets, celebration cards, quick actions) so Radix and the
// sheet code stay off the critical path. Loaded sheets stay mounted so their close
// animation can play; everything is prefetched once the game is idle (the Save card only
// where it can open).
import { lazy, Suspense, useEffect, useState } from "react";
import { track } from "../../lib/analytics.ts";
import { madeLine, madeNews, markMadeTold } from "../../lib/made.ts";
import { welcomeBackText } from "../../lib/saveLab.ts";
import { bootGame, saveActive, takeKeyWelcome, useGame } from "../../state/game.ts";
import { openSheet, showToast, useUi, type SheetName } from "../../state/ui.ts";
import { KEYS, readString, writeString } from "../../lib/storage.ts";
import { useOnline } from "../../lib/hooks.ts";
import { capturedTransferLink } from "../../lib/transferLink.ts";

const loaders = {
  challenges: () => import("../sheets/ChallengesSheet.tsx"),
  stats: () => import("../sheets/StatsSheet.tsx"),
  settings: () => import("../sheets/SettingsSheet.tsx"),
  about: () => import("../sheets/AboutSheet.tsx"),
  customSort: () => import("../sheets/CustomSortSheet.tsx"),
  school: () => import("../sheets/SchoolSheet.tsx"),
  saveLab: () => import("../sheets/SaveLab.tsx"),
  ask: () => import("../sheets/AskSheet.tsx"),
} satisfies Record<SheetName, () => Promise<{ default: React.ComponentType<{ open: boolean }> }>>;

const SHEETS = Object.fromEntries(Object.entries(loaders).map(([k, l]) => [k, lazy(l)])) as Record<
  SheetName,
  React.LazyExoticComponent<React.ComponentType<{ open: boolean }>>
>;
const loadCelebration = () => import("../discovery/CelebrationCard.tsx");
const loadQuickActions = () => import("../details/QuickActions.tsx");
const Celebration = lazy(loadCelebration);
const QuickActions = lazy(loadQuickActions);
const TransferPrompt = lazy(() => import("../sheets/TransferPrompt.tsx"));

function prefetchOverlays(): void {
  // The Save card is fetched ahead only where it can open ("Not saved", lib/saveLab.ts), and the
  // Ask's sheet only on a load that may ask (state/ask.ts).
  for (const [name, l] of Object.entries(loaders)) {
    if (name === "saveLab" && !saveActive(useGame.getState())) continue;
    if (name === "ask" && useGame.getState().ask === null) continue;
    void l();
  }
  void loadCelebration();
  void loadQuickActions();
}

function SheetHost() {
  const sheet = useUi((s) => s.sheet);
  const [mounted, setMounted] = useState<SheetName[]>([]);
  useEffect(() => {
    if (sheet && !mounted.includes(sheet)) setMounted((m) => [...m, sheet]);
  }, [sheet, mounted]);
  return (
    <Suspense fallback={null}>
      {mounted.map((name) => {
        const C = SHEETS[name];
        return <C key={name} open={sheet === name} />;
      })}
    </Suspense>
  );
}

/** First-run onboarding + the one-time legacy "welcome back" message. */
function useFirstRun(): void {
  const ready = useGame((s) => s.status === "ready");
  const welcome = useGame((s) => s.legacyWelcome);
  useEffect(() => {
    if (!ready) return;
    if (welcome?.claimedElsewhere) {
      // The 2023 player is already linked to another browser: this one only got a copy.
      showToast({
        kind: "info",
        testId: "legacy-claimed",
        text:
          "Your 2023 progress is already linked to another browser. We copied your elements here. " +
          "To continue with your firsts and challenge history, use a transfer code from that device (Settings → Play on another device).",
        duration: 12_000,
      });
      writeString(KEYS.onboarded, "1");
    } else if (welcome) {
      // Returning 2023 players already know the game: a single notice, no onboarding.
      const n = welcome.restored;
      showToast({
        kind: "info",
        testId: "welcome-back",
        text: n > 0 ? `Welcome back! We restored ${n.toLocaleString("en-US")} of your elements.` : "Welcome back, alchemist! Your lab is ready.",
        duration: 8_000,
      });
      writeString(KEYS.onboarded, "1");
    } else if (readString(KEYS.onboarded) !== "1" && !capturedTransferLink()) {
      // (Opened from a transfer link: the visitor is continuing their own game, so the
      // switch prompt comes first and there is no onboarding on this load.)
      useUi.setState({ onboarding: true });
      openSheet("about");
    }
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    if (idle) idle(prefetchOverlays);
    else setTimeout(prefetchOverlays, 1_500);
  }, [ready, welcome]);
}

/**
 * "Not saved" (lib/saveLab.ts): one toast on the load that follows a lab key opening a lab on a
 * computer that forgets its player. It names how much is in the lab, never the words.
 */
function useKeyWelcome(): void {
  const ready = useGame((s) => s.status === "ready");
  useEffect(() => {
    if (!ready) return;
    const elements = takeKeyWelcome();
    if (elements !== null) showToast({ kind: "info", testId: "save-welcome", text: welcomeBackText(elements), duration: 8_000 });
  }, [ready]);
}

/** How long after the lab is ready the "others made yours" line waits, so the lab is seen first. */
const MADE_DELAY_MS = 1_800;

/** "Others made yours" (lib/made.ts): one line a local day, when there is something new to tell. */
function useMadeNews(): void {
  const ready = useGame((s) => s.status === "ready");
  const made = useGame((s) => s.made);
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => {
      const { player, day, elements, owned } = useGame.getState();
      if (!player || useUi.getState().sheet !== null) return;
      // Only what is in the library: a first lost to a reset (or a name since hidden) still has its count.
      const here = Object.fromEntries(Object.entries(made).filter(([id]) => owned[id] && elements[id]));
      const news = madeNews(player.id, here, day);
      const el = news && elements[news.id];
      if (!news || !el) return;
      markMadeTold(player.id, made, day);
      showToast({ kind: "made", text: madeLine(el.name, news.n), elementId: el.id, makers: news.n, duration: 9_000 });
      track("made_news", { action: "shown", n: news.n });
    }, MADE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [ready, made]);
}

function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+60px)] z-[66] flex justify-center px-3" role="status">
      <p className="banner-in rounded-full bg-ink px-4 py-2 text-[13.5px] font-semibold text-surface shadow-lg">
        Offline: you can arrange, but new mixes need a connection
      </p>
    </div>
  );
}

function BootStatus() {
  const status = useGame((s) => s.status);
  const pow = useGame((s) => s.powSolving);
  const error = useGame((s) => s.bootError);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 1_200);
    return () => clearTimeout(t);
  }, []);
  if (status === "ready") return null;
  if (status === "error") {
    const offline = error === "network" && navigator.onLine === false;
    return (
      <div className="fixed inset-0 z-[95] grid place-items-center bg-[var(--scrim)] p-6">
        <div className="w-full max-w-[360px] rounded-[26px] border border-border bg-surface p-6 text-center shadow-2xl" role="alert">
          <p className="font-display text-[24px] font-semibold">The kiln won't light</p>
          <p className="mt-2 text-[15px] text-ink-muted">
            {offline
              ? "You're offline. Connect to the internet to start playing."
              : error === "rate_limited"
                ? "Lots of alchemists right now. Try again in a moment."
                : "We couldn't reach the lab. Please try again."}
          </p>
          {error === "network" && !offline && (
            // School web filters often let the page load but block the game's requests.
            <p className="mt-2 text-[14px] leading-snug text-ink-muted" data-testid="school-network-hint">
              On a school network? It may be blocking the game. Ask your teacher. Schools can find setup info at{" "}
              <a className="text-accent underline-offset-2 hover:underline" href="/teachers">
                alchemy.sshh.io/teachers
              </a>
              .
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary mt-5 w-full"
            onClick={() => void bootGame()}
          >
            Try again
          </button>
          <BootIntro />
        </div>
      </div>
    );
  }
  if (!slow && !pow) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[40%] z-[60] flex flex-col items-center gap-4 px-6" role="status">
      <p className="pill shadow-lg">
        <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
        {pow ? "Setting up your lab…" : "Warming up the kiln…"}
      </p>
      <div className="pointer-events-auto max-w-[340px] text-center">
        <BootIntro />
      </div>
    </div>
  );
}

/** What the game is, readable even if the session never starts (slow networks, crawlers). */
function BootIntro() {
  return (
    <div className="mt-4 text-[13.5px] leading-snug text-ink-muted">
      <p>Start with Earth, Water, Air, Fire and Time. Combine elements to discover new things, illustrated by AI. Free, no account needed.</p>
      <p className="mt-2 flex flex-wrap justify-center gap-x-3 gap-y-1">
        <a className="text-accent underline-offset-2 hover:underline" href="/how-to-play">How to play</a>
        <a className="text-accent underline-offset-2 hover:underline" href="/daily">Today's challenge</a>
        <a className="text-accent underline-offset-2 hover:underline" href="/recipes">Recipes</a>
        <a className="text-accent underline-offset-2 hover:underline" href="/about">About</a>
      </p>
    </div>
  );
}

export function Overlays() {
  useFirstRun();
  useKeyWelcome();
  useMadeNews();
  const hasCelebration = useUi((s) => s.celebrations.length > 0);
  const hasDetails = useUi((s) => s.details !== null);
  const ready = useGame((s) => s.status === "ready");
  const transfer = capturedTransferLink();
  return (
    <>
      <SheetHost />
      <Suspense fallback={null}>
        {hasCelebration && <Celebration />}
        {hasDetails && <QuickActions />}
        {ready && transfer && <TransferPrompt link={transfer} />}
      </Suspense>
      <OfflineBanner />
      <BootStatus />
    </>
  );
}
