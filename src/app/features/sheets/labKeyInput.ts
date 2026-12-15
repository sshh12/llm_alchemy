// How typed text becomes lab key words, apart from React: the word boxes (LabKey.tsx) and the
// Save card's type-back check (SaveLab.tsx) read a child's typing the same way.

/** A lab key is four words. */
export const EMPTY_KEY: readonly string[] = ["", "", "", ""];
/** Longest word on the list. */
export const MAX_LETTERS = 6;

/**
 * The words in typed text, as a box holds them: capitals, split at anything that is not a letter
 * (a space, a comma, a line break), each cut to the longest word's length.
 */
export function typedWords(raw: string): string[] {
  return raw
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter(Boolean)
    .map((p) => p.slice(0, MAX_LETTERS));
}

/**
 * Whether every box holds a word: one of the list, or three letters or more without a list.
 * There is none while it is not in (it is its own chunk, and offline it never arrives), and the
 * Save card's type-back check passes null on purpose: it takes any typed word, so that a
 * misspelt one reaches the check and its "Not quite. Look again." (SaveLab.tsx).
 */
export function labKeyReady(boxes: readonly string[], list: readonly string[] | null): boolean {
  return boxes.every((w) => (list ? list.includes(w) : w.length >= 3));
}

/**
 * The type-back check of the Save card: the typed words are the words just shown, in the same
 * order. Small letters and spaces around a word do not count, as in the boxes; a missing word, a
 * wrong one or two words in one box do.
 */
export function sameLabKey(typed: readonly string[], shown: readonly string[]): boolean {
  if (shown.length === 0 || typed.length !== shown.length) return false;
  return typed.every((t, i) => {
    const words = typedWords(t);
    return words.length === 1 && words[0] === shown[i]!.toUpperCase();
  });
}
