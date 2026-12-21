// The Ask (lib/ask.ts, state/ask.ts), step 2: the writing sheet. The arm's headline as its
// title, the hint (always on screen, never only a placeholder), the box with the arm's
// placeholder (a chip's follow-up question above an empty box when a chip opened it), the reassurance, a counter
// from ASK_COUNT_FROM characters, Send and "No thanks". It never closes by itself. Closing it
// unsent (No thanks, Escape, a swipe, the overlay) is a dismiss, and final. The text is sent once,
// to the server, and is kept nowhere on this device.
import { useState } from "react";
import { ASK_COUNT_FROM, ASK_DONE, ASK_HINT, ASK_MAX_LEN, ASK_NO_THANKS, ASK_REASSURE, ASK_SEND, ASK_VOTED, ASK_CHIP_COPY, ASK_CHIP_FOLLOW, askWords } from "../../lib/ask.ts";
import { dismissAsk, sendAsk, useAsk } from "../../state/ask.ts";
import { Sheet } from "./Sheet.tsx";

export default function AskSheet({ open }: { open: boolean }) {
  const arm = useAsk((s) => s.arm);
  const found = useAsk((s) => s.found);
  const chip = useAsk((s) => s.chip);
  const vote = useAsk((s) => s.vote);
  const sending = useAsk((s) => s.sending);
  const failed = useAsk((s) => s.failed);
  const [text, setText] = useState("");

  // Each opening starts from an empty box; a closing sheet lets go of the text.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    setText("");
  }

  if (!arm) return null;
  const words = askWords(arm, found);
  const follow = chip ? ASK_CHIP_FOLLOW[chip] : null;
  const canSend = !sending && ((chip !== null && vote === null) || text.trim() !== "");
  const send = () => {
    if (canSend) void sendAsk(text);
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && dismissAsk("write")}
      title={<span className="block whitespace-normal leading-tight">{words.headline}</span>}
      description="Tell the people who make the game your idea."
      testId="ask-sheet"
      typing
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {chip && follow && (
          <div className="mb-3" data-testid="ask-follow">
            <span className="inline-block rounded-full border px-2.5 py-0.5 text-[13px] font-semibold text-ink-muted" style={{ borderColor: "var(--border)" }} data-testid="ask-follow-chip">
              {ASK_CHIP_COPY[chip]}
            </span>
            {vote === "stored" && (
              <span className="ml-2 text-[13px] font-semibold text-success" role="status" data-testid="ask-voted">
                {ASK_VOTED}
              </span>
            )}
            <p className="mt-1 text-[16px] font-semibold text-ink" id="ask-follow">
              {follow.question}
            </p>
          </div>
        )}
        <p className="text-[14px] font-semibold text-ink" data-testid="ask-hint" id="ask-hint">
          {ASK_HINT}
        </p>
        <textarea
          className="field ask-box mt-2"
          data-testid="ask-text"
          aria-label={follow ? follow.question : words.headline}
          aria-describedby="ask-hint"
          placeholder={follow ? follow.placeholder : words.placeholder}
          maxLength={ASK_MAX_LEN}
          rows={4}
          value={text}
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
        />
        <div className="mt-1 flex items-start gap-3 text-[13px] text-ink-muted">
          <p className="min-w-0 flex-1">{ASK_REASSURE}</p>
          {text.length >= ASK_COUNT_FROM && (
            <p className="flex-none tabular-nums" data-testid="ask-count" aria-live="polite">
              {text.length} / {ASK_MAX_LEN}
            </p>
          )}
        </div>
        {failed && (
          <p className="mt-2 text-[14px] text-danger" role="alert" data-testid="ask-failed">
            {failed}
          </p>
        )}
        <div className="mt-4 flex gap-3">
          <button type="button" className="btn btn-quiet flex-1" data-testid="ask-no-thanks" onClick={() => dismissAsk("write")}>
            {vote === "stored" ? ASK_DONE : ASK_NO_THANKS}
          </button>
          <button type="submit" className="btn btn-primary flex-1" data-testid="ask-send" disabled={!canSend}>
            {sending ? "Sending…" : ASK_SEND}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
