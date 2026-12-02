// The lab key: four words a child can write on paper that open their lab on any computer
// (server/game/labKey.ts). Two pieces:
//   LabKeyCard   "Your lab key" in Stats and Settings. The words appear only after a tap (other
//                children can see the screen) and never in a toast or the address bar. A closed
//                sheet unmounts its content, so they are gone the next time one opens.
//   LabKeyEntry  "Have a lab key?" on the welcome sheet and in Settings: four word boxes that
//                complete from the word list (its own chunk, fetched when the boxes open), then
//                the confirm step and reload a transfer link uses.
import { Dialog } from "radix-ui";
import { useRef, useState } from "react";
import { STARTER_ORDER } from "../../../shared/starters.ts";
import { track } from "../../lib/analytics.ts";
import { ApiFailure, playerAction } from "../../lib/api.ts";
import { useGame } from "../../state/game.ts";
import { SwitchConfirm } from "./SwitchConfirm.tsx";
import { failureText, labKeyFailureText, switchWithLabKey } from "./transfer.ts";

export function LabKeyCard() {
  const [words, setWords] = useState<string[] | null>(null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const show = async () => {
    setError(null);
    let key = words;
    if (!key) {
      setBusy(true);
      try {
        const res = await playerAction({ action: "lab-key" });
        if (res.action === "lab-key") key = res.words;
      } catch (e) {
        const reachable = e instanceof ApiFailure && (e.code === "network" || e.code === "timeout" || e.code === "rate_limited");
        setError(reachable ? failureText(e) : "Couldn't get your lab key. Try again.");
      } finally {
        setBusy(false);
      }
    }
    if (!key) return;
    setWords(key);
    setShown(true);
    track("lab_key", { action: "show" });
  };

  return (
    <div className="rounded-[18px] bg-surface-2 p-4" data-testid="lab-key">
      <p className="font-semibold">Your lab key</p>
      {shown && words ? (
        <>
          <ol className="mt-3 grid grid-cols-2 gap-2" data-testid="lab-key-words" aria-label="Your lab key, four words in order">
            {words.map((w, i) => (
              <li key={i} className="flex min-w-0 flex-col rounded-[14px] border border-border bg-surface px-3 py-2">
                <span className="text-[12px] font-semibold text-ink-muted" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="text-[22px] font-bold leading-tight tracking-[0.04em] min-[400px]:text-[24px]" data-testid="lab-key-word">
                  {w}
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-[14px]">Write these four words down. They open your lab on any computer.</p>
          <button type="button" className="btn btn-sm btn-quiet mt-3" data-testid="lab-key-hide" onClick={() => setShown(false)}>
            Hide
          </button>
        </>
      ) : (
        <>
          <p className="mb-3 text-[13px] text-ink-muted">Four words that open your lab on any computer.</p>
          <button type="button" className="btn btn-quiet w-full" data-testid="lab-key-show" disabled={busy} onClick={() => void show()}>
            {busy ? "Getting your key…" : "Show my lab key"}
          </button>
        </>
      )}
      {error && (
        <p className="mt-2 text-[13px] font-semibold text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const EMPTY = ["", "", "", ""];
const LAST = EMPTY.length - 1;
/** Longest word on the list. */
const MAX_LETTERS = 6;
const SUGGESTIONS = 8;

type Step = "closed" | "entry" | "confirm" | "switching";

/** The "Have a lab key?" button (styled by `className`) and everything it opens. */
export function LabKeyEntry({ className, onOpen }: { className: string; onOpen?: () => void }) {
  const [step, setStep] = useState<Step>("closed");
  const [boxes, setBoxes] = useState<string[]>(EMPTY);
  const [active, setActive] = useState(0);
  const [list, setList] = useState<readonly string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  // With only the starters there is nothing on this browser to warn about losing.
  const nothingHere = useGame((s) => s.stats.mine) <= STARTER_ORDER.length;

  const start = () => {
    onOpen?.();
    setBoxes(EMPTY);
    setActive(0);
    setError(null);
    setStep("entry");
    // The word list is its own chunk, fetched here and never with the app. Without it (offline)
    // the boxes still work; only the server can say whether the key is right.
    if (!list) void import("../../../shared/labKeyWords.ts").then((m) => setList(m.LAB_KEY_WORDS), () => {});
  };
  const close = () => {
    setStep("closed");
    setBoxes(EMPTY);
    setError(null);
  };

  /** List words that start with what was typed. */
  const fits = (typed: string) => (list && typed ? list.filter((w) => w.startsWith(typed)) : []);
  const isWord = (w: string) => (list ? list.includes(w) : w.length >= 3);
  const ready = boxes.every(isWord);

  const put = (i: number, word: string) => setBoxes((b) => b.map((v, k) => (k === i ? word : v)));
  const focusBox = (i: number) => inputs.current[i]?.focus();
  /** Box `i` is done: fill it and move to the next one. */
  const pick = (i: number, word: string) => {
    put(i, word);
    setError(null);
    if (i < LAST) focusBox(i + 1);
  };
  /** Complete box `i` when what was typed is a word or only one word fits (never a guess among several). */
  const settle = (i: number, typed: string, moveOn: boolean) => {
    const words = fits(typed);
    const word = words.includes(typed) ? typed : words.length === 1 ? words[0]! : null;
    if (!word) return;
    if (moveOn) pick(i, word);
    else put(i, word);
  };

  const onType = (i: number, raw: string) => {
    setError(null);
    const parts = raw
      .toUpperCase()
      .split(/[^A-Z]+/)
      .filter(Boolean)
      .map((p) => p.slice(0, MAX_LETTERS));
    if (parts.length > 1) {
      // A pasted key ("comet otter lava moon") fills the boxes from this one on.
      const fill = parts.slice(0, EMPTY.length - i);
      setBoxes((b) => b.map((v, k) => (k >= i && k < i + fill.length ? fill[k - i]! : v)));
      focusBox(Math.min(LAST, i + fill.length - 1));
      return;
    }
    const typed = parts[0] ?? "";
    put(i, typed);
    // A space (or a comma) after the letters means "that's the word".
    if (typed && /[^A-Za-z]$/.test(raw)) settle(i, typed, true);
  };

  const redeem = async () => {
    setStep("switching");
    try {
      await switchWithLabKey(boxes); // reloads
    } catch (e) {
      setError(labKeyFailureText(e));
      setStep("entry");
    }
  };

  const typed = boxes[active] ?? "";
  const matching = fits(typed);
  const suggestions = matching.length === 1 && matching[0] === typed ? [] : matching.slice(0, SUGGESTIONS);
  const boxState = (v: string) => (!v ? "empty" : !list ? "typing" : list.includes(v) ? "word" : fits(v).length > 0 ? "typing" : "unknown");

  return (
    <>
      <button type="button" className={className} data-testid="lab-key-link" onClick={start}>
        Have a lab key?
      </button>
      <Dialog.Root open={step === "entry"} onOpenChange={(o) => !o && close()}>
        <Dialog.Portal>
          <Dialog.Overlay className="overlay card-overlay" />
          <Dialog.Content className="card-dialog p-6 text-left" data-testid="lab-key-entry">
            <Dialog.Title className="font-display text-[24px] font-semibold">Enter your lab key</Dialog.Title>
            <Dialog.Description className="mt-1 text-[14.5px] text-ink-muted">Type the four words you wrote down, in order.</Dialog.Description>
            <form
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                if (ready) setStep("confirm");
              }}
            >
              <ol className="mt-4 grid grid-cols-2 gap-2">
                {boxes.map((v, i) => (
                  <li key={i}>
                    <input
                      ref={(el) => {
                        inputs.current[i] = el;
                      }}
                      className="field lab-key-box"
                      data-testid="lab-key-box"
                      data-state={boxState(v)}
                      aria-label={`Word ${i + 1}`}
                      aria-invalid={boxState(v) === "unknown"}
                      placeholder={`Word ${i + 1}`}
                      value={v}
                      // Room for a pasted key; one word is cut to six letters.
                      maxLength={40}
                      autoComplete="off"
                      autoCapitalize="characters"
                      autoCorrect="off"
                      spellCheck={false}
                      enterKeyHint={i < LAST ? "next" : "go"}
                      onChange={(e) => onType(i, e.target.value)}
                      onFocus={() => setActive(i)}
                      onBlur={() => settle(i, v, false)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (i < LAST || !ready)) {
                          // Enter finishes this word. In the last box, with all four in, it opens the lab.
                          e.preventDefault();
                          settle(i, v, true);
                        } else if (e.key === "Backspace" && v === "" && i > 0) {
                          focusBox(i - 1);
                        }
                      }}
                    />
                  </li>
                ))}
              </ol>
              <div className="mt-2 flex min-h-[40px] flex-wrap gap-1.5" role="group" aria-label="Words that match" data-testid="lab-key-suggestions">
                {suggestions.map((w) => (
                  <button
                    key={w}
                    type="button"
                    className="btn btn-sm btn-quiet"
                    data-testid="lab-key-suggestion"
                    data-word={w}
                    // Keep the keyboard up: the tap must not take focus from the box.
                    onPointerDown={(e) => e.preventDefault()}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(active, w)}
                  >
                    {w}
                  </button>
                ))}
              </div>
              {error && (
                <p className="mt-2 text-[13.5px] font-semibold text-danger" role="alert" data-testid="lab-key-error">
                  {error}
                </p>
              )}
              <div className="mt-4 flex flex-col gap-2">
                <button type="submit" className="btn btn-primary w-full" data-testid="lab-key-open" disabled={!ready}>
                  Open my lab
                </button>
                <Dialog.Close asChild>
                  <button type="button" className="btn btn-quiet w-full">
                    Cancel
                  </button>
                </Dialog.Close>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <SwitchConfirm
        open={step === "confirm" || step === "switching"}
        switching={step === "switching"}
        title="Open this lab here?"
        onSwitch={() => void redeem()}
        onCancel={() => setStep("entry")}
      >
        This browser will switch to the lab your key opens.
        {!nothingHere && " What you made here stays with this browser's own player: to come back to it later, cancel and write down its lab key first."}
      </SwitchConfirm>
    </>
  );
}
