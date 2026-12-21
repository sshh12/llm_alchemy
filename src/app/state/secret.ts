// The lab secret on screen (lib/secrets.ts). A mix starts it (features/workbench/actions.ts); it
// waits for a celebration card to close first, so the card never hides it, and it ends by itself.
import { create } from "zustand";
import type { ElementId } from "../../shared/api.ts";
import { track } from "../lib/analytics.ts";
import { noteSecret, SECRET_MS, secretOf, secretText, type Secret } from "../lib/secrets.ts";
import { useGame } from "./game.ts";
import { showToast, useUi } from "./ui.ts";

export const useSecret = create<{ now: (Secret & { run: number }) | null }>(() => ({ now: null }));

let run = 0;
let endTimer: ReturnType<typeof setTimeout> | null = null;
let stopWaiting: (() => void) | null = null;

function play(secret: Secret): void {
  const mine = ++run;
  if (endTimer) clearTimeout(endTimer);
  useSecret.setState({ now: { ...secret, run: mine } });
  endTimer = setTimeout(() => {
    if (useSecret.getState().now?.run === mine) useSecret.setState({ now: null });
  }, SECRET_MS[secret.effect]);
  const n = noteSecret(secret.key);
  track("lab_secret", { effect: secret.effect, fresh: n !== null, ...(n !== null ? { found: n } : {}) });
  if (n !== null) showToast({ kind: "info", text: secretText(n), duration: 5_000, testId: "secret-toast" });
}

/** A mix was answered: play its secret, if it has one. */
export function secretAfterMix(ids: readonly ElementId[]): void {
  const game = useGame.getState();
  if (!game.secrets) return;
  const secret = secretOf(ids, game.elements, game.challenge);
  if (!secret) return;
  stopWaiting?.();
  stopWaiting = null;
  if (useUi.getState().celebrations.length === 0) return play(secret);
  stopWaiting = useUi.subscribe((ui) => {
    if (ui.celebrations.length > 0) return;
    stopWaiting?.();
    stopWaiting = null;
    play(secret);
  });
}
