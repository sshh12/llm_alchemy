// Optional Google Analytics events (gtag is installed by the page head when configured).
// Params stay compact and bounded: never element names or other generated text.
// What each event counts: docs/ARCHITECTURE.md "Analytics".
import { deviceClassOf, type DeviceClass } from "../../shared/ua.ts";

type EventName =
  | "app_ready"
  | "load_failed"
  | "combine"
  // A combine the server refused or could not answer: code (the ApiFailure code, or "network"),
  // limit and retry_s (features/workbench/limitCopy.ts combineFailedParams).
  | "combine_failed"
  | "first_combine"
  | "discovery"
  | "first_discovery"
  | "challenge_complete"
  | "share"
  // Custom library sort applied or activated (kind, group count, from = where it was picked,
  // library size bucket, cached, outcome). Never the prompt or group text.
  | "custom_sort"
  // First-run welcome sheet: action = shown | start | dismiss | link (target), secs = time open.
  | "onboarding"
  // First tile placed on the workbench this session: via = tap | drag.
  | "first_tile"
  // A sheet opened: sheet = challenges | stats | settings | about | customSort | school | saveLab | ask.
  | "sheet_open"
  // The lab key was used: action = show (the player's own four words came up) | redeem (typed
  // words opened a lab on this browser). Never the words.
  | "lab_key"
  // "Your school today": action = open (the top-bar chip was tapped). The chip shows only on
  // school networks, so this counts players who looked at their school's wall.
  | "school"
  // "Not saved" (lib/saveLab.ts), names only, no params, and never the lab key. All five come
  // only from the treatment arm on a computer that forgets its player.
  // The welcome sheet showed its notice and its two buttons.
  | "save_door"
  // The Save card was opened (from the pill or a goal tip).
  | "save_card"
  // The four words were shown in the Save card.
  | "save_words"
  // The child typed the four words back correctly: the lab counts as saved on this browser.
  | "save_checked"
  // The typed words were not the four shown.
  | "save_wrong"
  // The Night Jar (lib/nightJar.ts), treatment arm only: action = shown (the jar was on the
  // workbench, once per browser session) | set (an element was planted) | refused (nothing can
  // grow from the element offered) | open (a ready jar was opened). Never an element name.
  | "jar"
  // "Keep" (lib/keep.ts), treatment arm only, no params unless named. keep_card_shown: the
  // Chromebook card came up (once per player). keep_card_ctrl_d: Ctrl + D (or Cmd + D) was
  // pressed while it was open (once per card). install_offer_shown: the install toast came up
  // (once per player). install_offer_accepted: its Add button was pressed; outcome = accepted |
  // dismissed | failed (what the browser's dialog came to).
  | "keep_card_shown"
  | "keep_card_ctrl_d"
  | "install_offer_shown"
  | "install_offer_accepted"
  // The Night Jar again, by device (device = deviceClass()), to read planting on phones and
  // iPads: jar_shown once per page load, when the jar is drawn on the workbench; jar_planted when
  // a planting succeeded (the same moment as "jar" set). Their one param is `device`.
  | "jar_shown"
  | "jar_planted"
  // The Ask (lib/ask.ts, state/ask.ts): action = shown (its card was on screen) | open (the
  // writing sheet opened from "Tell us") | chip (the sheet opened from a chip; chip = 0-3) | sent
  // (an answer was stored; chip = 0-3 when it had one, len_band = ASK_LEN_BANDS) | dismiss |
  // timeout, with arm (a-d) and device (deviceClass()). Never the text.
  | "feedback"
  // A lab secret played (lib/secrets.ts): effect, fresh (first time on this browser) and then
  // found = how many this browser has found. Never the element's name.
  | "lab_secret"
  // "Others made yours" (lib/made.ts): action = shown (the day's line) | open (it was tapped),
  // with n = how many others made it.
  | "made_news"
  // The world-first card closed: secs = whole seconds it was open.
  | "first_card_closed";

export type EventParams = Record<string, string | number | boolean>;

type Gtag = (command: "event" | "set", ...args: unknown[]) => void;

function gtag(): Gtag | undefined {
  return (window as Window & { gtag?: Gtag }).gtag;
}

/**
 * Event param names GA4 does not treat as plain event data: traffic-source fields (an event
 * param named `source` re-attributes the session to that "source"), page and identity fields,
 * and Google's reserved prefixes. track() drops them so a param name can never corrupt reports.
 */
const RESERVED_PARAM = /^(?:source|medium|campaign|term|content|campaign_\w*|page_\w*|user_id|client_id|session_id|(?:ga|google|firebase|gtm)_\w*)$/i;

/** `params` without GA4-reserved names (see RESERVED_PARAM). Exported for tests. */
export function safeParams(params?: EventParams): EventParams | undefined {
  if (!params) return undefined;
  const out: EventParams = {};
  for (const [k, v] of Object.entries(params)) {
    if (RESERVED_PARAM.test(k)) {
      if (import.meta.env?.DEV) console.warn(`[analytics] dropped reserved param "${k}"; rename it`);
      continue;
    }
    out[k] = v;
  }
  return out;
}

export function track(name: EventName, params?: EventParams): void {
  try {
    gtag()?.("event", name, safeParams(params));
  } catch {
    // Analytics must never affect gameplay.
  }
}

/**
 * The device class an event carries as `device`: the user-agent class with an iPad told from a
 * Mac by its touch screen (src/shared/ua.ts deviceClassOf), the way the check-in reads a
 * player's device from players.acq_ua_class and acq_touch. GA's own device category cannot do
 * that: it files an iPad under "desktop". Never the User-Agent itself.
 */
export function deviceClass(): DeviceClass {
  try {
    return deviceClassOf(navigator.userAgent, navigator.maxTouchPoints > 1);
  } catch {
    return "unknown";
  }
}

/** `track`, at most once per browser session (e.g. the first successful combine = activation). */
export function trackOncePerSession(name: EventName, params?: EventParams): void {
  try {
    const key = `ia:tracked:${name}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
  } catch {
    // Storage unavailable: still send it.
  }
  track(name, params);
}

/**
 * Tie this browser's GA events to the player: `user_id` is the player's random public id (the
 * same id the database has as players.public_id, so GA exports join to server data; no PII).
 * Call before the session's first event so every event carries it.
 */
export function identify(playerPublicId: string, props: { legacy: boolean }): void {
  try {
    const g = gtag();
    g?.("set", { user_id: playerPublicId });
    g?.("set", "user_properties", { legacy_player: props.legacy });
  } catch {
    // Analytics must never affect gameplay.
  }
}
