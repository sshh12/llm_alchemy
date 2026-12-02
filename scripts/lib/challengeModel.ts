// Daily-challenge difficulty score and calendar (generator "pred-v6"; pure, no I/O).
//
// Candidates are ordered and banded per tier by a SCORE of reach (scripts/lib/reach.ts: the share
// of recent players who made the element on their own) and steps (elements.steps, the minimum
// number of combinations):
//
//   score = sigmoid(a + b·ln R + c·ln S)
//
// The score is NOT calibrated: it is not a completion rate. The coefficients come from a logistic
// fit made before pred-v6 shipped and are frozen; on school days since, observed completion ran
// 1.9x the score for hard and 3.3x for expert. It only ranks candidates and cuts the per-tier
// bands below. The stored schedule was picked with these numbers, so changing a coefficient or a
// band changes what a re-pick can draw.
import type { Tier } from "../../src/shared/api.ts";
import { addDays } from "../../src/shared/dates.ts";

/** FROZEN (see the top of the file). */
const SCORE_COEF: Readonly<Record<Tier, { a: number; b: number; c: number }>> = {
  easy: { a: 0.298, b: 0.85, c: -0.02 },
  hard: { a: -0.834, b: 0.399, c: -0.342 },
  expert: { a: -1.4, b: 0.184, c: -0.711 },
};

export const REACH_FLOOR = 4e-4;
const STEPS_CLIP = [1, 40] as const;

export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
export const logit = (p: number) => Math.log(p / (1 - p));

/** The tier's score for `reach` and `steps` (reach floored and capped, steps clipped; unknown steps count as the upper clip). */
export function tierScore(tier: Tier, reach: number, steps: number): number {
  const { a, b, c } = SCORE_COEF[tier];
  const r = Math.min(1, Math.max(REACH_FLOOR, Number.isFinite(reach) ? reach : 0));
  const s = Math.min(STEPS_CLIP[1], Math.max(STEPS_CLIP[0], Number.isFinite(steps) ? steps : STEPS_CLIP[1]));
  return sigmoid(a + b * Math.log(r) + c * Math.log(s));
}

// ---------------------------------------------------------------- calendar

export type DayType = "school" | "mon" | "off";

const dow = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** The n-th `weekday` (0 = Sunday) of month m (1-12) in year y. */
function nthWeekday(y: number, m: number, weekday: number, n: number): string {
  const first = iso(y, m, 1);
  return addDays(first, ((weekday - dow(first) + 7) % 7) + 7 * (n - 1));
}

function lastWeekday(y: number, m: number, weekday: number): string {
  const last = addDays(iso(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1), -1);
  return addDays(last, -((dow(last) - weekday + 7) % 7));
}

const holidayCache = new Map<number, ReadonlySet<string>>();
function usHolidays(y: number): ReadonlySet<string> {
  let h = holidayCache.get(y);
  if (!h) {
    const thanksgiving = nthWeekday(y, 11, 4, 4);
    h = new Set([
      iso(y, 1, 1),
      nthWeekday(y, 1, 1, 3), // MLK Day
      nthWeekday(y, 2, 1, 3), // Presidents' Day
      lastWeekday(y, 5, 1), // Memorial Day
      nthWeekday(y, 9, 1, 1), // Labor Day
      addDays(thanksgiving, -1),
      thanksgiving,
      addDays(thanksgiving, 1),
    ]);
    holidayCache.set(y, h);
  }
  return h;
}

/**
 * US-classroom day type: "off" = weekends, New Year's Day, MLK, Presidents', Memorial and Labor
 * Day, Thanksgiving Wednesday-Friday, Dec 23-Jan 1, Jun 21-Aug 14; otherwise Monday is "mon"
 * (the friendliest bands: a class's first day back) and Tuesday-Friday "school".
 */
export function dayType(day: string): DayType {
  const wd = dow(day);
  if (wd === 0 || wd === 6) return "off";
  const y = Number(day.slice(0, 4));
  const md = day.slice(5);
  if (usHolidays(y).has(day)) return "off";
  if (md >= "12-23" || md <= "01-01") return "off";
  if (md >= "06-21" && md <= "08-14") return "off";
  return wd === 1 ? "mon" : "school";
}

/** Named family holidays (no gloomy hazard/disease targets on them): Thanksgiving, Dec 24-25, Jan 1, Jul 4. */
export function namedHoliday(day: string): string | null {
  const md = day.slice(5);
  if (md === "12-24" || md === "12-25") return "christmas";
  if (md === "01-01") return "new-year";
  if (md === "07-04") return "july-4";
  if (day === nthWeekday(Number(day.slice(0, 4)), 11, 4, 4)) return "thanksgiving";
  return null;
}

// ---------------------------------------------------------------- bands

export interface Band {
  /** Score range (lo widens down to the floor; hi never moves). */
  lo: number;
  hi: number;
  /** Inclusive current-steps range. */
  steps: readonly [number, number];
}

export const BANDS: Readonly<Record<DayType, Readonly<Record<Tier, Band>>>> = {
  school: {
    easy: { lo: 0.3, hi: 1, steps: [1, 3] },
    hard: { lo: 0.07, hi: 0.15, steps: [2, 6] },
    expert: { lo: 0.03, hi: 0.06, steps: [5, 12] },
  },
  mon: {
    easy: { lo: 0.3, hi: 1, steps: [1, 3] },
    hard: { lo: 0.09, hi: 0.15, steps: [2, 6] },
    expert: { lo: 0.035, hi: 0.06, steps: [5, 12] },
  },
  off: {
    easy: { lo: 0.22, hi: 1, steps: [1, 3] },
    hard: { lo: 0.04, hi: 0.1, steps: [3, 7] },
    expert: { lo: 0.015, hi: 0.03, steps: [6, 14] },
  },
};

/** A band below its minimum pool widens lo by WIDEN_STEP logit at a time down to its floor. */
export const MIN_POOL: Readonly<Record<Tier, number>> = { easy: 24, hard: 60, expert: 60 };
export const BAND_FLOOR: Readonly<Record<DayType, Readonly<Record<Tier, number>>>> = {
  school: { easy: 0.27, hard: 0.03, expert: 0.015 },
  mon: { easy: 0.27, hard: 0.03, expert: 0.015 },
  off: { easy: 0.18, hard: 0.02, expert: 0.008 },
};
export const WIDEN_STEP = 0.1;
/** Easy-capable (removed from hard and expert): steps 1-3, art ready, easy score >= this. */
export const EASY_CAPABLE_SCORE = 0.22;

// ---------------------------------------------------------------- the draw's hash

/** 32-bit FNV-1a. */
function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * murmur3's 32-bit finalizer. FNV-1a alone mixes the LAST characters of a key poorly (a change in
 * the final id digit moves mostly the top byte, linearly), so draws keyed by `...:${id}` were
 * correlated across ids: a 10x-weight element won 77% of days instead of 17%. Mixing fixes that.
 */
function mix32(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Uniform (0, 1) from a string key: (mix32(hash32(key)) + 0.5) / 2^32. */
export const u01 = (key: string) => (mix32(hash32(key)) + 0.5) / 4294967296;
