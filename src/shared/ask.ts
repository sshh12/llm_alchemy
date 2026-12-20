// The Ask's chips (ASK_CHIPS in ./api.ts), shared by the client, which shows them, and the server,
// which recognises an answer that is only a chip's pre-filled start (server/game/feedback.ts).
// The rest of the Ask's copy is the client's (src/app/lib/ask.ts).
import type { AskChip } from "./api.ts";

/** What each chip says, the same in every arm. */
export const ASK_CHIP_LABELS: Readonly<Record<AskChip, string>> = {
  make: "More things to make",
  harder: "Harder challenges",
  friends: "Play with friends",
  show: "Show off my finds",
};

/** The text a chip starts the answer box with: its label, a colon and a space. Empty for none. */
export const chipPrefill = (chip: AskChip | null | undefined): string => (chip ? `${ASK_CHIP_LABELS[chip]}: ` : "");
