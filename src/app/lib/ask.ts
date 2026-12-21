// The Ask (ASK in server/game/arm.ts; server/game/feedback.ts; state/ask.ts): one question, once
// per player, "what would make this game better?", in one of four wordings. Its copy, its rules
// of time and its once-per-browser list. Everything here is pure or reads localStorage only.
//
// The arms differ only in their wording (headline, subline, placeholder): the chips, the hint,
// the reassurance and the thanks are the same in every arm, so wording is the one thing tested.
//   a  plain baseline: "One idea is plenty" is its only nudge (low effort). The floor.
//   b  magic wand: imagination, no realism bar, no fear of a silly answer. Wishing is easier for
//      8-14 year olds than criticising, and it fits the alchemy voice; "add" keeps answers on
//      features, not people.
//   c  earned recognition: the player's real count ("You've found 212 things!"), believable
//      praise because only players with ASK_C_MIN or more are asked. Experts give more and
//      better advice when addressed as experts.
//   d  sharing: the growth question as a condition ("if it had…"), not "would you", so it does
//      not invite please-the-asker yeses; it finishes a sentence about the game, never asks
//      "who", so it does not invite names.
import { ASK_MAX_LEN, type AskArm, type AskChip } from "../../shared/api.ts";
import { ASK_CHIP_LABELS, chipPrefill } from "../../shared/ask.ts";
import { KEYS, readJSON, writeJSON } from "./storage.ts";

export { chipPrefill };

/** The arm's words. `headline` is also the writing sheet's title. */
export interface AskWords {
  headline: string;
  subline: string;
  placeholder: string;
}

/** Arm c's lines name the player's count: `{n}` in its headline. */
export const ASK_COPY: Readonly<Record<AskArm, AskWords>> = {
  a: { headline: "What would make this game better?", subline: "One idea is plenty.", placeholder: "I wish the game had…" },
  b: { headline: "If you had a magic wand, what would you add?", subline: "Big or small, any idea counts.", placeholder: "I would add…" },
  c: { headline: "You've found {n} things!", subline: "You know this game really well. What should we add next?", placeholder: "Next you should add…" },
  d: { headline: "What would make you show this game to a friend?", subline: "Tell us what's missing.", placeholder: "I'd show my friends if it had…" },
};

/** The chips in their order on the card, then "Something else" (no chip). Their index is GA's `chip`. */
export const ASK_CHIP_ORDER: readonly AskChip[] = ["make", "harder", "friends", "show"];
export const ASK_CHIP_COPY: Readonly<Record<AskChip, string>> = ASK_CHIP_LABELS;
export const ASK_OTHER = "Something else";

/**
 * A chip opens the box with its own follow-up question (shown above the box, and as the
 * placeholder's start), never pre-filled text: a tap alone is a vote, the follow-up asks for the
 * specific idea behind it. "make" asks for a recipe that did not work: a concrete gap to fill.
 */
export const ASK_CHIP_FOLLOW: Readonly<Record<AskChip, { question: string; placeholder: string }>> = {
  make: { question: "What's something you tried to make that didn't work?", placeholder: "I tried to make…" },
  harder: { question: "What would make it harder in a fun way?", placeholder: "It would be fun if…" },
  friends: { question: "How would you play together? Race, trade, build something?", placeholder: "My friends and I would…" },
  show: { question: "How would you want to show off your finds?", placeholder: "I'd like to…" },
};
/** Always on screen above the box, never only a placeholder. */
export const ASK_HINT = "Don't write your name, email or where you live.";
/** Under the box. */
export const ASK_REASSURE = "Only the people who make the game read this.";
/** The toast after Send. */
export const ASK_THANKS = "Got it, thank you! We read every idea.";
/** The line when Send failed (the text stays). */
export const ASK_SEND_FAILED = "Couldn't send. Try again?";
export const ASK_TELL = "Tell us";
export const ASK_NO_THANKS = "No thanks";
/** The same button once the tapped chip is stored: there is nothing left to refuse. */
export const ASK_DONE = "Done";
/** Beside the chip once its tap is stored. */
export const ASK_VOTED = "Got it, thanks! Want to say more?";
export const ASK_SEND = "Send";
export const ASK_CLOSE = "Close";

/** Arm c's count is honest only from the server's bar (ASK_MIN.discoveries in server/game/feedback.ts). */
export const ASK_C_MIN = 40;

/**
 * The words the card and the sheet show for `arm`, with arm c's `{n}` filled in from `found`
 * (the player's discoveries). Below ASK_C_MIN (which the server's bar rules out) arm c falls
 * back to arm a's words: a small count is no praise.
 */
export function askWords(arm: AskArm, found: number): AskWords {
  if (arm !== "c") return ASK_COPY[arm];
  if (!(found >= ASK_C_MIN)) return ASK_COPY.a;
  return { ...ASK_COPY.c, headline: ASK_COPY.c.headline.replace("{n}", Math.floor(found).toLocaleString()) };
}

export { ASK_MAX_LEN };
/** The counter under the box shows from this many characters. */
export const ASK_COUNT_FROM = 900;

// ------------------------------------------------------------------ the moment

/** Not before this long into the page load. */
export const ASK_SESSION_MIN_MS = 180_000;
/** Not before this many new discoveries on this page load. */
export const ASK_SESSION_FINDS = 2;
/**
 * The calm spell after the last combine, press or key before the card opens (6 s until 12-21: that
 * is a pause between two mixes, and two in three cards then timed out under a child still playing).
 */
export const ASK_IDLE_MS = 20_000;
/** The shorter spell at a natural break: a card or sheet just closed, or the workbench cleared. */
export const ASK_BREAK_MS = 1_500;
/** The card closes itself after this long, only while untouched (25 s until 12-20: half the cards timed out). */
export const ASK_CARD_MS = 45_000;

/** GA's `len_band` of an answer's length in characters. */
export type AskLenBand = "0" | "1-20" | "21-100" | "101-300" | "301-1000";
export const ASK_LEN_BANDS: readonly AskLenBand[] = ["0", "1-20", "21-100", "101-300", "301-1000"];

export function lenBand(n: number): AskLenBand {
  if (!(n > 0)) return "0";
  if (n <= 20) return "1-20";
  if (n <= 100) return "21-100";
  if (n <= 300) return "101-300";
  return "301-1000";
}

/**
 * What the player wrote of their own: the box without the chip's pre-filled start, trimmed.
 * Its length is what GA's len_band reads (the server stores the same, scrubbed).
 */
export function ownText(text: string, chip: AskChip | null): string {
  const start = chipPrefill(chip).trim();
  const t = text.trim();
  return start && t.toLowerCase().startsWith(start.toLowerCase()) ? t.slice(start.length).trim() : t;
}

// ------------------------------------------------------------------ once per browser

const MAX_PLAYERS = 20;

function shownList(): string[] {
  const raw = readJSON<unknown>(KEYS.ask, []);
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
}

/** Whether this browser has shown the Ask to `publicId` (or tried to: the server said it was asked). */
export const askShownHere = (publicId: string): boolean => shownList().includes(publicId);

/** Remember that this browser showed the Ask to `publicId`: the newest MAX_PLAYERS public ids. */
export function markAskShown(publicId: string): void {
  writeJSON(KEYS.ask, [...shownList().filter((id) => id !== publicId), publicId].slice(-MAX_PLAYERS));
}
