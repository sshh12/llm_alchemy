// Defensive Web Storage access. Storage can throw (Safari private mode, disabled cookies,
// quota) or hold garbage written by older builds, so every call is wrapped and typed reads
// fall back to a default.

type Area = "local" | "session";

function area(which: Area): Storage | null {
  try {
    return which === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export function readString(key: string, which: Area = "local"): string | null {
  try {
    return area(which)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeString(key: string, value: string, which: Area = "local"): void {
  try {
    area(which)?.setItem(key, value);
  } catch {
    // Quota or privacy mode: persistence is best-effort.
  }
}

export function removeKey(key: string, which: Area = "local"): void {
  try {
    area(which)?.removeItem(key);
  } catch {
    // ignore
  }
}

/** Parse JSON stored under `key`; returns `fallback` when missing or unparsable. */
export function readJSON<T>(key: string, fallback: T, which: Area = "local"): T {
  const raw = readString(key, which);
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJSON(key: string, value: unknown, which: Area = "local"): void {
  try {
    writeString(key, JSON.stringify(value), which);
  } catch {
    // JSON.stringify can throw on cycles; never let persistence crash the game.
  }
}

/** Storage keys owned by the v2 client (legacy keys live in legacy.ts and are never written). */
export const KEYS = {
  canvas: "ia:canvas",
  pins: "ia:pins",
  settings: "ia:settings",
  recipes: "ia:recipes",
  onboarded: "ia:onboarded",
  merged: "ia:hasMerged",
  undo: "ia:undo",
  libraryView: "ia:libraryView",
  /** Custom library sort preferences: spec, view toggles, recents (~1 KB; never scores). */
  customSort: "ia:customSort",
  /** sessionStorage: the active custom sort's scores, tagged with player id, spec key and rubric. */
  customSortScores: "ia:customSortScores",
  /** First-touch acquisition; written only by the inline page-head script (index.html, src/shared/pages.ts). */
  acq: "ia:acq",
  /** sessionStorage: the local day this tab last had its first world-first of the day, which gets the full card. */
  wfSeen: "ia:wfSeen",
  /** "1" once the 50-element goal toast has carried the lab key tip (shown once per browser). */
  labKeyTip: "ia:labKeyTip",
  /**
   * "Not saved" (lib/saveLab.ts): "1" once a bootstrap response said this computer forgets the
   * player when the child signs out. Never cleared by the game: on such a computer the storage
   * goes with the cookie, so it lasts for the sitting.
   */
  saveForgets: "ia:saveForgets",
  /** "Not saved": the public ids of the players whose lab is saved on this browser (never a lab key). */
  saveLabs: "ia:saveLabs",
  /** sessionStorage, "Not saved": "1" from a lab key opening a lab here until the reload that follows has loaded it. Written only while saveForgets is set. */
  saveEntry: "ia:saveEntry",
  /** "Keep" (lib/keep.ts): the public ids of the players already shown the card and the install toast, { card: [], offer: [] }. */
  keep: "ia:keep",
  /** The Ask (lib/ask.ts): public ids (newest 20) this browser has shown the Ask to; the server row is the real guard. */
  ask: "ia:ask",
  /** Lab secrets (lib/secrets.ts): the keys of the secrets found on this browser. */
  secrets: "ia:secrets",
  /** "Others made yours" (lib/made.ts): the player, local day and counts of the last line told. */
  made: "ia:made",
} as const;
