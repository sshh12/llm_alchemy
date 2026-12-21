// Shared HTTP contract between the SPA (src/app) and Netlify Functions (netlify/functions).
// All ids are INT8 values serialized as decimal strings. All POST bodies are JSON and
// must carry the header `x-ia-client: 1` (CSRF guard). Dates are 'YYYY-MM-DD'.

export type ElementId = string;
export type Tier = "easy" | "hard" | "expert";
export type Rarity = "common" | "uncommon" | "rare" | "epic" | "legendary";

/** How an element looks/behaves in the UI. */
export interface ElementDTO {
  id: ElementId;
  /** Display name, already cased (e.g. "Steam", "Isaac Newton"). */
  name: string;
  /** Single emoji used as the instant placeholder while art is missing/pending. */
  emoji: string | null;
  /** Image path when art is ready (e.g. "/img/123/9f2c1a.webp"), else null. */
  img: string | null;
  /** Art state; 'missing' means the client may request generation via POST /api/image. */
  art: "ready" | "missing" | "blocked";
  description: string | null;
  /** Proper noun / specific named entity (gets a special flair). */
  notable: boolean;
  /** Generations from the starters (null if unknown). */
  depth: number | null;
  rarity: Rarity;
  starter: boolean;
}

/** An element in the current player's library. */
export interface LibraryEntry extends ElementDTO {
  discoveredAt: string; // ISO timestamp
  /** The current player was the first person ever to create this element. */
  first: boolean;
}

export interface ChallengeTarget {
  tier: Tier;
  element: ElementDTO;
  /** Minimum number of combinations needed from the starters, if known. */
  steps: number | null;
  completed: boolean;
}

export interface DailyChallengeDTO {
  day: string;
  targets: ChallengeTarget[]; // always [easy, hard, expert]
}

export interface ChallengeHistoryDay {
  day: string;
  completed: Tier[];
  /** Target names for that day, for the history list. */
  names: Record<Tier, string>;
}

export interface Stats {
  /** Active elements known to the world. */
  known: number;
  /** Elements in this player's library. */
  mine: number;
  /** Elements this player discovered first. */
  firsts: number;
  /** Total challenge tiers ever completed by this player. */
  challengesCompleted: number;
  streak: { current: number; best: number };
}

// ---------------------------------------------------------------- POST /api/bootstrap

export interface PowChallenge {
  /** Opaque signed salt issued by the server. */
  salt: string;
  /** Required number of leading zero bits of sha256(`${salt}:${nonce}`). */
  bits: number;
}

export interface PowSolution {
  salt: string;
  nonce: string;
}

export interface LegacyPayload {
  /** Value of localStorage['alchemy:userId'].value from the 2023 app, e.g. 'alchemy:<uuid>'. */
  userId: string | null;
  /** Element ids from localStorage['elements'] of the 2023 app (legacy INT8 ids as strings). */
  elementIds: string[];
  /**
   * This browser's claim token (32 hex chars, localStorage 'ia:legacyClaim'), sent with a userId.
   * The first adoption binds the legacy player to it; only the same token adopts it again.
   */
  claim?: string;
}

/**
 * First-touch acquisition (localStorage 'ia:acq', written by the page head on the visit's first
 * page). Stored only when this bootstrap creates the player; ignored otherwise.
 */
export interface Acquisition {
  /** External referrer host ("" = direct). */
  ref: string;
  /** Landing path, no query string. */
  path: string;
  src?: string | null;
  med?: string | null;
  cmp?: string | null;
}

/** Field caps for Acquisition: the client truncates to these, the server drops anything longer. */
export const ACQ_MAX = { ref: 253, path: 200, utm: 100 } as const;

/**
 * How this page load was reached, from document.referrer at page load (never the URL itself):
 * a known search engine, no referrer, an installed app, or anything else. One more, from the
 * address: "kept", a bookmark made while the "Keep" card was open (its URL carries ?b=1;
 * src/app/lib/keep.ts). The server stores the value as passed (player_days.entry).
 */
export const BOOT_ENTRIES = ["search", "direct", "standalone", "other", "kept"] as const;
export type BootEntry = (typeof BOOT_ENTRIES)[number];

/**
 * Coarse client hints for first-party analytics (docs/ARCHITECTURE.md "Analytics"). Every field
 * is optional and the server drops a malformed one, never a 400. Stored: touch on the player
 * this bootstrap creates (players.acq_touch), standalone as players.standalone_at, entry on the
 * day's player_days row.
 */
export interface BootstrapHint {
  /** navigator.maxTouchPoints > 1 (tells an iPad from a Mac, which share a User-Agent). */
  touch?: boolean;
  /** Running as an installed app (display-mode: standalone). */
  standalone?: boolean;
  entry?: BootEntry;
}

export interface BootstrapRequest {
  /** Player's local calendar date (used for daily challenges); server validates ±1 day. */
  clientDate: string;
  pow?: PowSolution;
  legacy?: LegacyPayload;
  acq?: Acquisition;
  hint?: BootstrapHint;
  /**
   * A resumed tab fetching the new day (game.ts refreshIfNewDay), not a page load: the server
   * counts no load for it (player_days), so a tab merely shown again is not a return day.
   */
  refresh?: boolean;
}

export interface BootstrapResponse {
  player: { id: string; createdAt: string; legacy: boolean };
  library: LibraryEntry[];
  stats: Stats;
  challenge: DailyChallengeDTO | null;
  history: ChallengeHistoryDay[]; // only days with ≥1 completion, newest first
  /** A few elements recently discovered by anyone (for the "fresh from the lab" feed). */
  recent: ElementDTO[];
  /**
   * Present when this request imported legacy progress. `claimed`: the legacy player is already
   * bound to another browser, so this one got a new player with a copy of the elements only.
   */
  legacyImport?: { imported: number; skipped: number; adopted: boolean; claimed?: boolean };
  /**
   * "Your school today": present only when the request's network counts as a school on the
   * player's local day (server/game/school.ts). `players`: alchemists who combined on it today.
   */
  school?: { players: number };
  /**
   * "Not saved" (server/game/forgetful.ts, SAVE_LAB in server/game/arm.ts). `arm`: this player's
   * arm of the experiment, on every response while it runs. `forgets`: only on the response of the
   * request that created the player, when its network is one whose computers forget the player
   * when the child signs out. Both arms get it: the client keeps it for the browser and shows the
   * save prompts only in the treatment arm. Absent on older servers and when the experiment is off.
   */
  saveLab?: { arm: "control" | "treatment"; forgets?: true };
  /**
   * The Night Jar: present only for a player in its treatment arm while the experiment is on and
   * not switched off (whatever the library size: the client shows the jar from JAR_MIN_LIBRARY
   * elements, src/shared/jar.ts). Absent for everyone else and on older servers.
   */
  jar?: JarState;
  /**
   * "Keep" (server/game/keep.ts, KEEP_DOOR in server/game/arm.ts): present (true) only for a
   * player in its treatment arm while it runs, and never for a player created on a network-day
   * flagged by "Not saved". The client then makes its one offer of a door back, by device
   * (src/app/lib/keep.ts). Absent for everyone else and on older servers: no offer.
   */
  keep?: true;
  /**
   * The Ask (server/game/feedback.ts, ASK in server/game/arm.ts): present only for a player who
   * may be asked now (eligible, never asked, not switched off). `arm` is the question's wording,
   * from the public id. Absent on refresh, for everyone else and on older servers.
   */
  ask?: { arm: AskArm };
  /**
   * "Others made yours" (server/game/made.ts): of the player's own world firsts, how many other
   * players have made each since, by element id (the 1,000 most made). Absent when none has been.
   */
  made?: Record<ElementId, number>;
  /** The lab secrets (src/app/lib/secrets.ts) are switched off (meta row 'secrets:off'). */
  noSecrets?: true;
}

/**
 * Where a boot attempt is, and so where a failed one failed (GA load_failed `phase`).
 * bootstrap1: the first POST; pow: solving the proof-of-work; bootstrap2: the POST carrying the
 * solution; render: applying the response.
 */
export type BootPhase = "bootstrap1" | "pow" | "bootstrap2" | "render";

/** The time bands of GA app_ready `boot_band`. */
export type LatencyBand = "<2s" | "2-4s" | "4-8s" | "8-15s" | "15-30s" | "30s+";

export function latencyBand(ms: number): LatencyBand {
  if (!(ms >= 0) || ms < 2_000) return "<2s"; // includes small clock skew below zero
  if (ms < 4_000) return "2-4s";
  if (ms < 8_000) return "4-8s";
  if (ms < 15_000) return "8-15s";
  if (ms < 30_000) return "15-30s";
  return "30s+";
}

// ---------------------------------------------------------------- POST /api/report

export const REPORT_REASONS = ["inappropriate", "wrong", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** Flag any active element for review (one the player owns, a challenge target, or one seen on a feed). */
export interface ReportRequest {
  id: ElementId;
  reason?: ReportReason;
}

export interface ReportResponse {
  ok: true;
}

// ---------------------------------------------------------------- POST /api/combine

export interface CombineRequest {
  /** 2–4 ingredient ids the player owns (duplicates allowed, e.g. fire+fire). */
  ids: ElementId[];
  clientDate: string;
  /** Active custom sort: the server scores the result if it is new for the player (best-effort). */
  sort?: SortSpec;
}

export interface CombineResponse {
  result: ElementDTO;
  /** Added to the player's library by this combination. */
  newForPlayer: boolean;
  /** This player is the first person ever to create the result. */
  firstEver: boolean;
  /** The recipe did not exist before this request. */
  recipeNew: boolean;
  /** Challenge tiers newly completed by this combination (empty if none). */
  completed: Tier[];
  /**
   * Every tier of the day that this result is the target of and that the player has now completed,
   * by this request or an earlier one. A screen that still shows such a tier open (the reply that
   * completed it never arrived) marks it done from this. Optional: older servers do not send it.
   */
  done?: Tier[];
  /**
   * The player is the first discoverer of the result, by this request or an earlier one (firstEver
   * is true only on the request that created it). Optional: older servers do not send it.
   */
  first?: boolean;
  /** Updated library entry when newForPlayer. */
  entry?: LibraryEntry;
  /**
   * Present when the request carried `sort`, the result is new for the player, and scoring
   * finished in time. Clients must work without it (they fall back to POST /api/sort {ids}).
   */
  sortScore?: SortScore;
}

// ---------------------------------------------------------------- POST /api/image

export interface ImageRequest {
  id: ElementId;
}

/**
 * Which art budget lane a request was served from (server/game/images.ts). fresh: discovered by
 * this player in the last 20 minutes, or a challenge target that is "today" somewhere.
 */
export type ArtLane = "fresh" | "backlog";

/**
 * Why art was deferred. pace: the day's image budget is ahead of pace for this lane and this
 * player (a player's first images of the day may run further ahead); budget: the
 * day's image budget is spent; player / ip: a per-player or per-IP art limit; gave_up:
 * generation failed too often, check back much later.
 */
export type ArtDeferReason = "pace" | "budget" | "player" | "ip" | "gave_up";

export type ImageResponse =
  | { state: "ready"; img: string }
  | { state: "pending"; retryAfterMs: number }
  // Not now; keep the placeholder (the emoji) and ask again later (src/app/lib/images.ts).
  // `limited`: a rate limit or image budget said no (every reason but gave_up). `lane` and
  // `reason` are optional so older servers and clients keep working.
  | { state: "deferred"; retryAfterMs: number; limited?: true; lane?: ArtLane; reason?: ArtDeferReason }
  | { state: "blocked" }; // safety system refused; keep the placeholder forever

// ---------------------------------------------------------------- POST /api/player

export type PlayerAction =
  | { action: "reset" } // reset library to the starters (keeps firsts & challenge history)
  | { action: "transfer-code" } // get a code to continue on another device
  | { action: "redeem"; code: string } // switch this browser to the player in `code`
  | { action: "lab-key" } // this player's lab key: four words, created on the first request
  // Switch this browser to the player the four words open (any case; one string per word, or all
  // in one). A wrong key is always the same 400 bad_request.
  | { action: "redeem-key"; words: string[] }
  | { action: "school"; clientDate: string } // the "Your school today" wall for this network and local day
  // The Night Jar (JarState below). jar-set: leave the owned element `id` in the empty jar.
  // jar-open: open a jar planted on an earlier local day. Both answer 404 not_found when the
  // player has no jar (the control arm, or the jar is switched off).
  | { action: "jar-set"; id: ElementId; clientDate: string }
  | { action: "jar-open"; clientDate: string }
  // "Keep": count one of its moments in the day's totals (KEEP_EVENTS). 404 not_found for a
  // player outside its treatment arm, and while it is switched off.
  | { action: "keep"; event: KeepEvent }
  // The Ask (server/game/feedback.ts). ask-shown: the card is about to render (the server writes
  // the player's one row; `first` false means it was already there, so nothing is shown).
  // ask-sent: the answer, text and/or chip (text at most ASK_MAX_LEN characters, scrubbed by the
  // server before it is stored). ask-dismiss: closed without answering. All three answer 404
  // not_found while the Ask is off, for a player who may not be asked, and once answered.
  | { action: "ask-shown"; clientDate: string }
  | { action: "ask-sent"; clientDate: string; text?: string; chip?: AskChip }
  | { action: "ask-dismiss"; how: AskDismiss };
// "reset" answers 403 forbidden for 24 hours after a lab key opened the player.

/**
 * The moments of "Keep" that the client counts (server/game/keep.ts), one daily stat
 * "keep:<event>" each: card (the Chromebook card was shown), ctrl_d (Ctrl + D or Cmd + D pressed
 * while it was open, once per card), offer (the install toast was shown), installed (its "Add"
 * button's dialog was accepted). Nothing about the player is stored.
 */
export const KEEP_EVENTS = ["card", "ctrl_d", "offer", "installed"] as const;
export type KeepEvent = (typeof KEEP_EVENTS)[number];

/**
 * The Ask's four wordings (ASK in server/game/arm.ts: the hex digit at ASK.digit of the public
 * id, mod 4). a: plain, b: magic wand, c: their count, d: show a friend (src/app/lib/ask.ts).
 */
export const ASK_ARMS = ["a", "b", "c", "d"] as const;
export type AskArm = (typeof ASK_ARMS)[number];
/** The Ask's one-tap topics, the same in every arm (src/app/lib/ask.ts ASK_CHIP_COPY). */
export const ASK_CHIPS = ["make", "harder", "friends", "show"] as const;
export type AskChip = (typeof ASK_CHIPS)[number];
/** How the Ask was closed without an answer: its Close, its own timeout, or the writing sheet. */
export const ASK_DISMISS = ["close", "timeout", "write"] as const;
export type AskDismiss = (typeof ASK_DISMISS)[number];
/** The longest answer to the Ask, in characters (the textarea's maxLength and the server's check). */
export const ASK_MAX_LEN = 1000;

/**
 * The Night Jar (server/game/jar.ts; NIGHT_JAR in server/game/arm.ts; src/shared/jar.ts). Empty
 * while `planted` is null. Otherwise `planted` is the player's element growing in it and `setDay`
 * the player's local day it was put in ("YYYY-MM-DD"): the jar can be opened on any later local
 * day (jarReady), and it waits without limit.
 */
export interface JarState {
  planted: ElementDTO | null;
  setDay: string | null;
}

export type PlayerResponse =
  | { ok: true; action: "reset" }
  | { ok: true; action: "transfer-code"; code: string }
  | { ok: true; action: "redeem" }
  | { ok: true; action: "lab-key"; words: string[] } // src/shared/labKeyWords.ts
  | { ok: true; action: "redeem-key" }
  | ({ ok: true; action: "school" } & SchoolWall)
  // `granted`: the one new element that comes out at once, now in the library. Empty, with the
  // jar still empty, when nothing can grow from that element (the player is asked to try another).
  | { ok: true; action: "jar-set"; jar: JarState; granted: LibraryEntry[] }
  // `granted`: up to JAR_GROWS new elements, now in the library (fewer when the world has no more
  // to give from that element). The jar is empty again.
  | { ok: true; action: "jar-open"; jar: JarState; granted: LibraryEntry[] }
  | { ok: true; action: "keep" }
  // `first`: this call wrote the player's row, so the card may be shown. False: already asked.
  | { ok: true; action: "ask-shown"; first: boolean }
  | { ok: true; action: "ask-sent" }
  | { ok: true; action: "ask-dismiss" };

/** An element on the school wall, and whether the requesting player already has it. */
export interface SchoolElement extends ElementDTO {
  owned: boolean;
}

/**
 * "Your school today" (action "school"). Answered only while the request's network counts as a
 * school on the player's local day, else 404 not_found. Counts and elements cover every player
 * who combined on that network today; no player is ever named.
 */
export interface SchoolWall {
  /** Alchemists who combined on this network today. */
  players: number;
  /** Elements they added to their libraries by combining today (each player's count, summed). */
  discoveries: number;
  /** Of those, elements nobody in the world had made before. */
  firsts: number;
  /** Up to 36 distinct elements, newest first by when the school first found them today. */
  elements: SchoolElement[];
}

// ---------------------------------------------------------------- POST /api/sort

/**
 * A player-defined library order ("Sort by anything"). The text is plain data: the server
 * passes it to the scoring model as a JSON field, never as instructions.
 */
export type SortSpec =
  | { kind: "rank"; prompt: string } // "spookiest", "things in a kitchen"
  | { kind: "groups"; groups: string[] }; // display order; "Other" is implicit and never sent

export interface SortRequest {
  spec: SortSpec;
  /** Score only these owned elements (new discoveries, retries). Omit to score the whole library. */
  ids?: ElementId[];
}

export interface SortResponse {
  /** Model + rubric, e.g. "jev-1.14.0/r2" or "mock/r2". Informational (logs, e2e). */
  engine: string;
  /** Scored ids; `s`, `g` and `n` are parallel arrays. */
  ids: ElementId[];
  /**
   * 0..1000. rank: match strength. groups: probability of the chosen group, out of the groups
   * plus "None of these groups".
   */
  s: number[];
  /**
   * groups only: index into spec.groups of the chosen group; when the model picks "None of these
   * groups", the most likely real group (never Other).
   */
  g?: number[];
  /**
   * groups only: 0..1000 fit = "clearly belongs in one of the groups" × (1 − P(None of these
   * groups)). Below SORT_FIT_THRESHOLD the element goes to Other while the player keeps Other on.
   */
  n?: number[];
  /** Owned and active but not scored this time (provider hiccup, deadline): retry with `ids`. */
  retry: ElementId[];
  /** Whole-library runs only: the library exceeded SORT_MAX_ELEMENTS; the oldest were not scored. */
  truncated?: boolean;
}

/** One element's score (piggybacked on POST /api/combine). */
export interface SortScore {
  s: number;
  g?: number;
  n?: number;
}

// Requested ids that appear in neither `ids` nor `retry` are not owned/active: never retry them.
/**
 * Bump when question wording/levels or the score parse change (invalidates client score mirrors).
 * r2: rank requests carry a goal `state`; groups add a "None of these groups" option that
 * discounts the fit.
 */
export const SORT_RUBRIC = "r2";
export const SORT_PROMPT_MAX_CHARS = 80;
export const SORT_GROUPS_MIN = 2;
export const SORT_GROUPS_MAX = 8;
export const SORT_GROUP_MAX_CHARS = 32;
/** Max ids in one incremental SortRequest. */
export const SORT_IDS_MAX = 1_000;
/** Max elements one whole-library run scores (a legacy import alone can be MAX_LEGACY_IDS). */
export const SORT_MAX_ELEMENTS = 25_000;
/** rank: scores at or above this are in the "Matches" bucket (≈ level 2.4 of 0..4). */
export const SORT_MATCH_THRESHOLD = 600;
/** groups: fit (`n`) below this → Other. */
export const SORT_FIT_THRESHOLD = 500;

// ---------------------------------------------------------------- errors

export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "pow_required"
  | "forbidden"
  | "not_owned"
  | "not_found"
  | "rate_limited"
  | "budget_exhausted"
  | "fizzled" // the AI could not produce a valid element; nothing was saved
  | "ai_unavailable"
  | "server_error";

export interface ApiError {
  error: ApiErrorCode;
  message: string;
  retryAfterMs?: number;
  pow?: PowChallenge; // with 'pow_required'
  /** With 'rate_limited' / 'budget_exhausted': the rule that said no (e.g. "llm.player"). */
  limit?: string;
}

export const API_HEADER = "x-ia-client";
export const MAX_INGREDIENTS = 4;
export const MIN_INGREDIENTS = 2;
export const MAX_LEGACY_IDS = 20_000;
