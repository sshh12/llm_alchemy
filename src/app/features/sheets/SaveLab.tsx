// The Save card of "Not saved" (lib/saveLab.ts): the lab key as a Save button, on a computer
// that forgets its player. Opened from the pill in the top bar and from a goal tip.
//   Not saved  three steps: why, the four words to write on paper (only after a tap; this is the
//              lab-key request Stats makes), and typing them back. The check is done here, in
//              the browser, against the words just shown: no request, and nothing is redeemed.
//              Any four typed words can be checked, so a misspelt one gets "Not quite. Look
//              again." and the way back to the words.
//   Saved      the reminder to keep the paper, and the key card of Stats.
// The words are on screen only after a tap and are gone when the page is hidden or the card
// closes. They are never stored, logged, put in a toast or sent to analytics.
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { track } from "../../lib/analytics.ts";
import { labSavedHere, useGame } from "../../state/game.ts";
import { openSheet } from "../../state/ui.ts";
import { LabKeyBoxes, LabKeyCard, LabKeyWords, loadLabKeyWords, useHideWithPage } from "./LabKey.tsx";
import { EMPTY_KEY, labKeyReady, sameLabKey } from "./labKeyInput.ts";
import { Sheet } from "./Sheet.tsx";
import { requestLabKey } from "./transfer.ts";

/**
 * intro, words, type: the three steps. wrong, done: how the type-back check came out.
 * saved: the card of a lab that was already saved when it opened.
 */
type Step = "intro" | "words" | "type" | "wrong" | "done" | "saved";

const TITLE: Record<Step, string> = {
  intro: "Save your lab",
  words: "Save your lab",
  type: "Now type them",
  wrong: "Save your lab",
  done: "Save your lab",
  saved: "Saved",
};

export default function SaveLabSheet({ open }: { open: boolean }) {
  const saved = useGame((s) => s.saveLab.saved);
  const [step, setStep] = useState<Step>("intro");
  const [words, setWords] = useState<string[] | null>(null);
  const [boxes, setBoxes] = useState<readonly string[]>(EMPTY_KEY);
  const [list, setList] = useState<readonly string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wordList = useRef<HTMLOListElement>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  /** Counts openings and closings, so an answer that arrives after the card closed is dropped. */
  const visit = useRef(0);

  // The card stays mounted between openings (Overlays.tsx), so each opening chooses its step
  // here, and a closing card lets go of the words at once, not when its exit animation ends.
  // Closing keeps the step: the sheet is still on screen while it animates out, and a card that
  // went back to its first step on the way out would flip (and, on a touch screen, move).
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setStep(saved ? "saved" : "intro");
    setWords(null);
    setBoxes(EMPTY_KEY);
    setBusy(false);
    setError(null);
  }
  useEffect(() => {
    visit.current++;
    if (open) track("save_card");
  }, [open]);

  // The grid, and the boxes a child is typing the same words into. Only while the card is open:
  // a closed card keeps its last step.
  useHideWithPage(open && (step === "words" || step === "type"), () =>
    flushSync(() => {
      setStep("intro");
      setBoxes(EMPTY_KEY);
    }),
  );

  // The check's outcome takes the focus: the boxes that had it are gone, and it is read out.
  useEffect(() => {
    if (step === "wrong" || step === "done") outcome.current?.focus();
  }, [step]);

  const showWords = async () => {
    setError(null);
    let key = words;
    if (!key) {
      const mine = visit.current;
      setBusy(true);
      const res = await requestLabKey();
      if (visit.current !== mine) return; // closed meanwhile: these words are not for whoever opens it next
      setBusy(false);
      if ("error" in res) return setError(res.error);
      key = res.words;
      // The page was hidden while the answer was on its way (another tab, a closed lid). The
      // rule above only takes down words that are up, so these do not go up: they are kept, and
      // the next tap shows them with no second request.
      if (document.hidden) return setWords(key);
    }
    // Rendered at once, so focus can go to the words: the button that had it is gone.
    flushSync(() => {
      setWords(key);
      setStep("words");
    });
    wordList.current?.focus();
    track("save_words");
  };

  const typeThem = () => {
    setBoxes(EMPTY_KEY);
    setStep("type");
    // Without the list (offline) the boxes still work, as on the welcome sheet.
    if (!list) void loadLabKeyWords().then(setList, () => {});
  };

  // Three letters or more in every box can be checked, whatever the word list says: a misspelt
  // word (OTER for OTTER) has to get "Not quite. Look again." and the way back to the words.
  // Waiting for four words of the list left that child with a dead button and no message.
  const ready = labKeyReady(boxes, null);
  const check = () => {
    if (!words || !ready) return;
    const right = sameLabKey(boxes, words);
    if (right) labSavedHere();
    setBoxes(EMPTY_KEY);
    setStep(right ? "done" : "wrong");
    track(right ? "save_checked" : "save_wrong");
  };

  const showButton = (
    <button type="button" className="btn btn-primary mt-4 w-full" data-testid="save-show" disabled={busy} onClick={() => void showWords()}>
      {busy ? "Getting your key…" : "Show my lab key"}
    </button>
  );

  return (
    <Sheet open={open} onOpenChange={(o) => !o && openSheet(null)} title={TITLE[step]} description="Save your lab with your lab key." testId="save-card" returnFocus typing={step === "type"}>
      <div data-testid="save-step" data-step={step}>
        {step === "intro" && (
          <>
            <p className="text-[15px]">Four words bring this lab back, on this computer or any other.</p>
            {showButton}
          </>
        )}
        {step === "words" && words && (
          <>
            <LabKeyWords ref={wordList} words={words} />
            <p className="mt-3 text-[15px]">Write them on paper. Keep them to yourself.</p>
            <button type="button" className="btn btn-primary mt-4 w-full" data-testid="save-wrote" onClick={typeThem}>
              I wrote them down
            </button>
          </>
        )}
        {step === "type" && (
          <form
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              check();
            }}
          >
            <LabKeyBoxes boxes={boxes} setBoxes={setBoxes} list={list} anyWord focusFirst />
            <button type="submit" className="btn btn-primary mt-2 w-full" data-testid="save-check" disabled={!ready}>
              Save my lab
            </button>
          </form>
        )}
        {step === "wrong" && (
          <>
            <p ref={outcome} tabIndex={-1} className="text-[15px] font-semibold outline-none" data-testid="save-outcome">
              Not quite. Look again.
            </p>
            {showButton}
          </>
        )}
        {step === "done" && (
          <>
            <p ref={outcome} tabIndex={-1} className="text-[15px] font-semibold outline-none" data-testid="save-outcome">
              Saved. Next time, tap 'Have a lab key?' on the first screen and type these four words.
            </p>
            <button type="button" className="btn btn-primary mt-4 w-full" data-testid="save-done" onClick={() => openSheet(null)}>
              Done
            </button>
          </>
        )}
        {step === "saved" && (
          <>
            <p className="text-[15px]">Your lab is saved under your lab key. Keep your four words on paper: they are the only way back to this lab.</p>
            <div className="mt-4">
              <LabKeyCard />
            </div>
          </>
        )}
        {error && (
          <p className="mt-2 text-[13px] font-semibold text-danger" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}
