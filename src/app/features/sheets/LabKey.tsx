// The lab key: four words a child can write on paper that open their lab on any computer
// (server/game/labKey.ts). Two pieces:
//   LabKeyCard   "Your lab key" in Stats and Settings. The words appear only after a tap (other
//                children can see the screen) and never in a toast or the address bar. A closed
//                sheet unmounts its content, so they are gone the next time one opens, and they
//                hide when the page does (another tab, Back, a closed lid).
//   LabKeyEntry  "Have a lab key?" on the welcome sheet and in Settings: four word boxes that
//                complete from the word list (its own chunk, fetched when the boxes open), then
//                the confirm step and reload a transfer link uses. At the door of a computer
//                that forgets its player (`atOnce`, lib/saveLab.ts) a browser with nothing made
//                on it skips the confirm step: there is nothing here to lose.
// The Save card (SaveLab.tsx) is built from the same pieces, exported here: the word grid
// (LabKeyWords), the word boxes (LabKeyBoxes), the word list loader and the hide-with-the-page rule.
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState, type Dispatch, type Ref, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { STARTER_ORDER } from "../../../shared/starters.ts";
import { track } from "../../lib/analytics.ts";
import { useGame } from "../../state/game.ts";
import { EMPTY_KEY, labKeyReady, typedWords } from "./labKeyInput.ts";
import { SwitchConfirm } from "./SwitchConfirm.tsx";
import { labKeyFailureText, requestLabKey, switchWithLabKey } from "./transfer.ts";

/**
 * While `shown`, run `hide` when the page is hidden: another tab, a link and Back, a closed lid.
 * Whoever sees the page next has to tap again. `hide` must render at once (flushSync), because
 * the page can be frozen right after either event.
 */
export function useHideWithPage(shown: boolean, hide: () => void): void {
  const latest = useRef(hide);
  useEffect(() => {
    latest.current = hide;
  });
  useEffect(() => {
    if (!shown) return;
    const onHide = (e: Event) => {
      if (e.type === "pagehide" || document.hidden) latest.current();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
    };
  }, [shown]);
}

/** The four words of a lab key, numbered, in a grid. It can take focus: the button that showed it is gone. */
export function LabKeyWords({ words, ref }: { words: readonly string[]; ref?: Ref<HTMLOListElement> }) {
  return (
    <ol ref={ref} tabIndex={-1} className="mt-3 grid grid-cols-2 gap-2 outline-none" data-testid="lab-key-words" aria-label="Your lab key, four words in order">
      {words.map((w, i) => (
        <li key={i} className="flex min-w-0 flex-col rounded-[14px] border border-border bg-surface px-3 py-2">
          <span className="text-[12px] font-semibold text-ink-muted" aria-hidden="true">
            {i + 1}
          </span>
          {/* Below 350 px a tile is too narrow for a six-letter word (MAMMAL, WOMBAT) at 22 px. */}
          <span className="text-[19px] font-bold leading-tight tracking-[0.04em] min-[350px]:text-[22px] min-[400px]:text-[24px]" data-testid="lab-key-word">
            {w}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function LabKeyCard() {
  const [words, setWords] = useState<string[] | null>(null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wordList = useRef<HTMLOListElement>(null);
  const showButton = useRef<HTMLButtonElement>(null);

  useHideWithPage(shown, () => flushSync(() => setShown(false)));

  const show = async () => {
    setError(null);
    let key = words;
    if (!key) {
      setBusy(true);
      const res = await requestLabKey();
      setBusy(false);
      if ("error" in res) setError(res.error);
      else key = res.words;
      // The page was hidden while the answer was on its way (another tab, a closed lid). The
      // rule above only hides words that are shown, so these are not shown: they are kept, and
      // the next tap shows them with no second request.
      if (key && document.hidden) return setWords(key);
    }
    if (!key) return;
    // Rendered at once, so focus can go to the words: the button that had it is gone.
    flushSync(() => {
      setWords(key);
      setShown(true);
    });
    wordList.current?.focus();
    track("lab_key", { action: "show" });
  };

  return (
    <div className="rounded-[18px] bg-surface-2 p-4" data-testid="lab-key">
      <p className="font-semibold">Your lab key</p>
      {shown && words ? (
        <>
          <LabKeyWords ref={wordList} words={words} />
          <p className="mt-3 text-[14px]">Write these four words down. They open your lab on any computer.</p>
          <p className="mt-1 text-[14px]">Keep them to yourself: anyone who has these words can open your lab.</p>
          <button
            type="button"
            className="btn btn-sm btn-quiet mt-3"
            data-testid="lab-key-hide"
            onClick={() => {
              flushSync(() => setShown(false));
              showButton.current?.focus();
            }}
          >
            Hide
          </button>
        </>
      ) : (
        <>
          <p className="mb-3 text-[13px] text-ink-muted">Four words that open your lab on any computer.</p>
          <button ref={showButton} type="button" className="btn btn-quiet w-full" data-testid="lab-key-show" disabled={busy} onClick={() => void show()}>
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

const LAST = EMPTY_KEY.length - 1;
const SUGGESTIONS = 8;

/** The word list: its own chunk, fetched when word boxes open and never with the app. */
export const loadLabKeyWords = (): Promise<readonly string[]> => import("../../../shared/labKeyWords.ts").then((m) => m.LAB_KEY_WORDS);

interface LabKeyBoxesProps {
  boxes: readonly string[];
  setBoxes: Dispatch<SetStateAction<readonly string[]>>;
  /** The word list, or null while it is not in: the boxes still work, and nothing completes. */
  list: readonly string[] | null;
  /** A box changed: what the caller said about the last try no longer applies. */
  onEdit?: () => void;
  /**
   * Put the cursor in the first box when the boxes appear. For a card that is already open; a
   * dialog that opens on the boxes does it itself.
   */
  focusFirst?: boolean;
  /**
   * The form takes any four typed words (three letters or more each), not only words of the
   * list: the Save card checks them against the words it showed, and a misspelt word has to
   * reach that check. Enter in the last box then sends them too.
   */
  anyWord?: boolean;
}

/**
 * The four word boxes and, under them, the words that match what is being typed. They belong in
 * a <form>: Enter finishes a word, and in the last box, with all four in, it submits the form.
 */
export function LabKeyBoxes({ boxes, setBoxes, list, onEdit, focusFirst, anyWord }: LabKeyBoxesProps) {
  const [active, setActive] = useState(0);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);

  /** List words that start with what was typed. */
  const fits = (typed: string) => (list && typed ? list.filter((w) => w.startsWith(typed)) : []);
  const ready = labKeyReady(boxes, anyWord ? null : list);

  const put = (i: number, word: string) => setBoxes((b) => b.map((v, k) => (k === i ? word : v)));
  const focusBox = (i: number) => inputs.current[i]?.focus();
  /** Box `i` is done: fill it and move to the next one. */
  const pick = (i: number, word: string) => {
    put(i, word);
    onEdit?.();
    if (i < LAST) focusBox(i + 1);
  };
  /** The word the letters stand for: themselves when they are a word, or the only word that fits (never a guess among several). */
  const complete = (typed: string) => {
    const words = fits(typed);
    return words.includes(typed) ? typed : words.length === 1 ? words[0]! : null;
  };
  /** Enter or a space: complete box `i` and move to the next one. */
  const settle = (i: number, typed: string) => {
    const word = complete(typed);
    if (word) pick(i, word);
  };
  /**
   * Leaving box `i`: complete what it holds when this applies, not what the last render saw. A
   * chip tap or a paste fills the box and focuses another one in the same event, so this blur
   * runs before the render, and settling the old letters would put them back.
   */
  const settleOnBlur = (i: number) =>
    setBoxes((b) => {
      const typed = b[i] ?? "";
      const word = complete(typed);
      return word && word !== typed ? b.map((v, k) => (k === i ? word : v)) : b;
    });

  const onType = (i: number, raw: string) => {
    onEdit?.();
    const parts = typedWords(raw);
    if (parts.length > 1) {
      // A pasted key ("comet otter lava moon") fills the boxes from this one on.
      const fill = parts.slice(0, EMPTY_KEY.length - i);
      setBoxes((b) => b.map((v, k) => (k >= i && k < i + fill.length ? fill[k - i]! : v)));
      focusBox(Math.min(LAST, i + fill.length - 1));
      return;
    }
    const typed = parts[0] ?? "";
    put(i, typed);
    // A space (or a comma) after the letters means "that's the word".
    if (typed && /[^A-Za-z]$/.test(raw)) settle(i, typed);
  };

  const typed = boxes[active] ?? "";
  const matching = fits(typed);
  const suggestions = matching.length === 1 && matching[0] === typed ? [] : matching.slice(0, SUGGESTIONS);
  const boxState = (v: string) => (!v ? "empty" : !list ? "typing" : list.includes(v) ? "word" : fits(v).length > 0 ? "typing" : "unknown");

  return (
    <>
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
              autoFocus={focusFirst && i === 0}
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint={i < LAST ? "next" : "go"}
              onChange={(e) => onType(i, e.target.value)}
              onFocus={() => setActive(i)}
              onBlur={() => settleOnBlur(i)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  // Enter finishes this word. In the last box, with all four in and no word left
                  // to finish (with `anyWord`, letters that are no word are sent as they are), it
                  // submits the form.
                  const word = complete(v);
                  if (i < LAST || !ready || (word !== null && word !== v)) {
                    e.preventDefault();
                    settle(i, v);
                  }
                } else if (e.key === "Backspace" && v === "" && i > 0) {
                  focusBox(i - 1);
                }
              }}
            />
          </li>
        ))}
      </ol>
      <div className="mt-2 flex min-h-[40px] flex-wrap gap-1.5" role="group" aria-label="Words that match" aria-live="polite" data-testid="lab-key-suggestions">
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
    </>
  );
}

/** opening: the key is being redeemed from the boxes, with no confirm step (`atOnce`). */
type Step = "closed" | "entry" | "opening" | "confirm" | "switching";

interface LabKeyEntryProps {
  className: string;
  onOpen?: () => void;
  /**
   * The door on a computer that forgets its player (AboutSheet.tsx, lib/saveLab.ts): while this
   * browser's own lab holds only the starters, a right key opens the lab at once, with no "Open
   * this lab here?" step. A lab with discoveries always gets the step.
   */
  atOnce?: boolean;
}

/** The "Have a lab key?" button (styled by `className`) and everything it opens. */
export function LabKeyEntry({ className, onOpen, atOnce }: LabKeyEntryProps) {
  const [step, setStep] = useState<Step>("closed");
  const [boxes, setBoxes] = useState<readonly string[]>(EMPTY_KEY);
  const [list, setList] = useState<readonly string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const link = useRef<HTMLButtonElement>(null);
  // With only the starters there is nothing on this browser to warn about losing.
  const nothingHere = useGame((s) => s.stats.mine) <= STARTER_ORDER.length;

  const start = () => {
    onOpen?.();
    setBoxes(EMPTY_KEY);
    setError(null);
    setStep("entry");
    // Without the list (offline) the boxes still work; only the server can say whether the key is right.
    if (!list) void loadLabKeyWords().then(setList, () => {});
  };
  const close = () => {
    setStep("closed");
    setBoxes(EMPTY_KEY);
    setError(null);
  };

  const ready = labKeyReady(boxes, list);
  const opening = step === "opening";

  const redeem = async (via: "opening" | "switching") => {
    setStep(via);
    try {
      await switchWithLabKey([...boxes]); // reloads
    } catch (e) {
      setError(labKeyFailureText(e));
      setStep("entry");
    }
  };

  return (
    <>
      <button ref={link} type="button" className={className} data-testid="lab-key-link" onClick={start}>
        Have a lab key?
      </button>
      {/* The boxes stay up while a key is redeemed from them; the request is not interrupted by Escape. */}
      <Dialog.Root open={step === "entry" || opening} onOpenChange={(o) => !o && !opening && close()}>
        <Dialog.Portal>
          <Dialog.Overlay className="overlay card-overlay" />
          <Dialog.Content
            className="card-dialog lab-key-dialog p-6 text-left"
            data-testid="lab-key-entry"
            // Closed for good (not on the way to the confirm step): focus goes back to the link.
            onCloseAutoFocus={() => {
              if (step === "closed") link.current?.focus();
            }}
          >
            <Dialog.Title className="font-display text-[24px] font-semibold">Enter your lab key</Dialog.Title>
            <Dialog.Description className="mt-1 text-[14.5px] text-ink-muted">Type the four words you wrote down, in order.</Dialog.Description>
            <form
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                if (!ready || opening) return;
                if (atOnce && nothingHere) void redeem("opening");
                else setStep("confirm");
              }}
            >
              <LabKeyBoxes boxes={boxes} setBoxes={setBoxes} list={list} onEdit={() => setError(null)} />
              {error && (
                <p className="mt-2 text-[13.5px] font-semibold text-danger" role="alert" data-testid="lab-key-error">
                  {error}
                </p>
              )}
              <div className="mt-4 flex flex-col gap-2">
                <button type="submit" className="btn btn-primary w-full" data-testid="lab-key-open" disabled={!ready || opening}>
                  {opening ? "Opening your lab…" : "Open my lab"}
                </button>
                <Dialog.Close asChild>
                  <button type="button" className="btn btn-quiet w-full" disabled={opening}>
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
        onSwitch={() => void redeem("switching")}
        onCancel={() => setStep("entry")}
      >
        This browser will switch to the lab your key opens.
        {!nothingHere && " What you made here stays with this browser's own player: to come back to it later, cancel and write down its lab key first."}
      </SwitchConfirm>
    </>
  );
}
