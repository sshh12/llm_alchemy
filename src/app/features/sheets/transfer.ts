// Shared by Settings (transfer code, QR, manual redeem), the transfer-link prompt, the lab key
// (LabKey.tsx) and the Save card (SaveLab.tsx).
import { track } from "../../lib/analytics.ts";
import { ApiFailure, playerAction } from "../../lib/api.ts";
import { noteKeyEntry, readForgets } from "../../lib/saveLab.ts";
import { KEYS, removeKey, writeString } from "../../lib/storage.ts";
import { transferCodePlayer } from "../../lib/transferLink.ts";

export const INVALID_CODE_TEXT = "That code isn't valid (or was revoked).";
export const LAB_KEY_WRONG_TEXT = "That lab key didn't work. Check the four words and try again.";
/** The server's answer (403) to Reset progress in the 24 hours after a lab key opened this lab. */
export const RESET_PAUSED_TEXT = "Reset is paused for a day after a lab key is used.";

/** Friendly copy for a failed /api/player call. */
export function failureText(e: unknown): string {
  if (e instanceof ApiFailure) {
    if (e.code === "rate_limited") return "Too many tries. Wait a minute and try again.";
    if (e.code === "bad_request" || e.code === "not_found" || e.code === "forbidden") return INVALID_CODE_TEXT;
    if (e.code === "network" || e.code === "timeout") return "Couldn't reach the server. Check your connection.";
  }
  return "Something went wrong. Try again.";
}

/** Friendly copy for a lab key that could not be redeemed. */
export function labKeyFailureText(e: unknown): string {
  if (e instanceof ApiFailure) {
    if (e.code === "bad_request" || e.code === "not_found" || e.code === "forbidden") return LAB_KEY_WRONG_TEXT;
    // The limit is per network and per hour (a class shares one), so "a minute" would be wrong.
    if (e.code === "rate_limited") return "Too many tries on this network. Try again in a little while.";
  }
  return failureText(e);
}

/** Another player now owns this browser: reload as them from a clean workbench. */
function reloadAsSwitched(): void {
  removeKey(KEYS.canvas);
  removeKey(KEYS.undo, "session");
  // An existing player continuing here already knows the game.
  writeString(KEYS.onboarded, "1");
  location.reload();
}

/** Redeem `code`, then reload as that player from a clean workbench. Throws ApiFailure. */
export async function switchToPlayer(code: string): Promise<void> {
  await playerAction({ action: "redeem", code });
  reloadAsSwitched();
}

/**
 * Redeem a typed lab key, then reload as its player, like a transfer code. Throws ApiFailure.
 * On a browser that was told its computer forgets the player, the next load counts that lab as
 * saved here (lib/saveLab.ts): its key opened it here. Every other browser is left as it was
 * before "Not saved": a key entry writes nothing more to its storage.
 */
export async function switchWithLabKey(words: string[]): Promise<void> {
  await playerAction({ action: "redeem-key", words });
  track("lab_key", { action: "redeem" });
  if (readForgets()) noteKeyEntry();
  reloadAsSwitched();
}

const NO_LAB_KEY_TEXT = "Couldn't get your lab key. Try again.";

/**
 * Ask the server for this player's lab key (created on the first request). Never throws:
 * resolves with the four words, or with the sentence to show when they could not be fetched.
 */
export async function requestLabKey(): Promise<{ words: string[] } | { error: string }> {
  try {
    const res = await playerAction({ action: "lab-key" });
    if (res.action === "lab-key") return { words: res.words };
  } catch (e) {
    const reachable = e instanceof ApiFailure && (e.code === "network" || e.code === "timeout" || e.code === "rate_limited");
    return { error: reachable ? failureText(e) : NO_LAB_KEY_TEXT };
  }
  return { error: NO_LAB_KEY_TEXT };
}

/**
 * Whether `code` names the player this browser already is. Bootstrap only exposes the public
 * id, so compare against a fresh code of our own (codes start with the player id). On any
 * failure, assume not: redeeming is idempotent anyway.
 */
export async function isCurrentPlayer(code: string): Promise<boolean> {
  try {
    const res = await playerAction({ action: "transfer-code" });
    return res.action === "transfer-code" && transferCodePlayer(res.code) === transferCodePlayer(code);
  } catch {
    return false;
  }
}
