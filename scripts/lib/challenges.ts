// Daily-challenge generator "pred-v6" (pure; used by scripts/generate-challenges.ts,
// scripts/check-challenges.ts and scripts/purge-elements.ts).
//
// Each tier is picked inside a band of the reach-and-steps score (scripts/lib/challengeModel.ts:
// an uncalibrated ranking score, not a completion forecast), inside fun and safety constraints:
//   C1  active, not a starter, checkName ok, not the onboarding demo result (Steam), has an emoji
//   C2  solvable over active 2-ingredient recipes (analyzeWorld BFS; the tier value is unused)
//   C3  recognizable === true (no fallback)
//   C4  art not blocked; pool members (every tier) also need art ready, so no target's art is
//       generated live in front of a class
//   C5  schoolSafety (name) and EMOJI_DENY (emoji), not in CHALLENGE_DENY
//   C5b path safety: the shortest route avoiding C5-failing intermediates is at most steps + 1
//       (Cartridge needs Bullet or Ammunition; Excalibur needs Sword)
//   C6  steps inside the tier's range for the day type (BANDS)
//   C7  easy: not in EASY_DENY (EASY_SOFT_DENY too, while the easy pool stays >= MIN_POOL without it)
//   C8  no spelling-twin trap (a twin at least as widely made); per tier (C8b) also none made by
//       >= 25% as many players (or >= 5% of players) for easy, >= 50% for hard/expert
//   C10 in season; on named holidays no hazard/disease emoji
//   C11 120-day no-repeat across tiers (LRU quarter fallback), no emoji / name word / synonym
//       group shared with days within ±6 (dropped word first, emoji last, only if the bag empties)
//   C12 hard/expert: no near-name trap (a name containing the target, "Acid Rain" for "Acid", made
//       by >= 3x as many players and >= 1%), and an aha floor (>= 2 near-optimal recipes, or a
//       name or emoji link to an ingredient)
// Pools per day type are the candidates whose score is inside the band (widened down to a floor
// when too small), disjoint in tier order. Each day: easy, then hard (steps >= easy + 1), then
// expert (steps >= hard + 2 on weekdays, else + 1; score below the tier below; reach <= the tier
// below), then a stable weighted draw (Efraimidis-Spirakis on a per-element hash). Adding or
// removing a candidate never moves another day's pick unless the pick itself becomes ineligible,
// or the bag is in its LRU fallback (pools smaller than the 120-day horizon: easy, Monday hard),
// whose quarter size depends on the pool size; changed picks then propagate through the repeat
// and variety rules. Every planned day carries a short pick record (DayMeta).
import type { Tier } from "../../src/shared/api.ts";
import { addDays, utcDay } from "../../src/shared/dates.ts";
import { checkName, foldKey, nameKey } from "../../src/shared/names.ts";
import { DEMO_RECIPE } from "../../src/shared/starters.ts";
import { computeAha, inSeason, isAbstract, isTwinTrap, nameWords, NearNameIndex, nearNameTrap, topTwin, TwinIndex, type AhaFeatures } from "./challengeFeatures.ts";
import { BAND_FLOOR, BANDS, dayType, EASY_CAPABLE_SCORE, logit, MIN_POOL, namedHoliday, sigmoid, tierScore, u01, WIDEN_STEP, type Band, type DayType } from "./challengeModel.ts";
import { bfsTiers, knuthFixpoint, sortIds, stepsOf, type GraphRecipe } from "./graph.ts";
import { reachOf, type Reach } from "./reach.ts";
import { emojiKey, emojiSafety, isChallengeDenied, schoolSafety } from "./schoolSafety.ts";

export const TIERS: Tier[] = ["easy", "hard", "expert"];
/** Recorded in challenges.generator and in every draw's hash key. */
export const GENERATOR = "pred-v6";
/** A target is not reused (on any tier) within this many days, past or stored future, when the pool allows. */
export const NO_REPEAT_DAYS = 120;
/** No emoji, name word or synonym group is shared with a day within this many days. */
export const VARIETY_DAYS = 6;
/** Weekday expert steps >= hard + this (falls back to + 1); 1 on off days. */
const WEEKDAY_EXPERT_GAP = 2;
/** Lottery weights (hard/expert): exp(AHA_SLOPE · min(aha, AHA_CAP)) × (abstract ? ABSTRACT_WEIGHT : 1). */
const AHA_SLOPE = 0.5;
const AHA_CAP = 4;
const ABSTRACT_WEIGHT = 0.6;
/** Easy targets that lose to their steps-expected completion in legacy data, invisible to reach. */
const EASY_DENY = new Set(["History", "Swamp"].map((n) => foldKey(nameKey(n))));
/**
 * Easy losers like History and Swamp, denied per day type only while the easy pool still reaches
 * MIN_POOL.easy without them (after widening); otherwise kept, so a small pool does not repeat
 * even faster. Applies by itself once more easy names are classified.
 */
const EASY_SOFT_DENY_NAMES = ["Mountain", "Vapor"] as const;
const EASY_SOFT_DENY = new Set(EASY_SOFT_DENY_NAMES.map((n) => foldKey(nameKey(n))));
/** C8b: a twin with reach >= share x the candidate's drops it (easy also at >= EASY_TWIN_ABS absolute). */
export const TWIN_SHARE: Readonly<Record<"easy" | "upper", number>> = { easy: 0.25, upper: 0.5 };
export const EASY_TWIN_ABS = 0.05;
/** C5b: the shortest route avoiding C5-failing elements may be at most this many steps longer. */
const SAFE_PATH_SLACK = 1;
/** C12 aha floor (hard/expert pools): nearOpt >= this, or a name or emoji link. */
const AHA_FLOOR_NEAR_OPT = 2;
/** C10: hazard and disease emoji kept off named holidays (namedHoliday). */
const HOLIDAY_GLOOM_EMOJI: ReadonlySet<string> = new Set(["🦠", "☢️", "☣️", "☠️", "🚨", "🛢️"].map(emojiKey));
/** Steps range of the candidate universe. */
export const MAX_CANDIDATE_STEPS = 14;

export type DayTargets = Record<Tier, string>;

/** Legacy BFS tier per challenge tier (bfs-v1..v5); still used by scripts/classify-recognizable.ts --tiers. */
export const TIER_LEVEL: Record<Tier, number> = { easy: 2, hard: 4, expert: 6 };

/** Legacy pool shape (bfs-v5), kept for scripts/lib/purge.ts brokenFutureDays. */
export interface TierPool {
  candidates: string[];
  preferred?: readonly ReadonlySet<string>[];
}

export interface PoolElement {
  id: string;
  name: string;
  isStarter: boolean;
  /** scripts/classify-recognizable.ts verdict; null/undefined = not classified yet. */
  recognizable?: boolean | null;
  /** elements.image_status. */
  imageStatus?: string | null;
  /** Current (fresh) steps; undefined = not loaded, null = unknown. */
  steps?: number | null;
  emoji?: string | null;
}

/** Numeric-string id order (shorter first, then lexicographic), the tie-break everywhere. */
export const cmpId = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);

export function dayRange(from: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDays(from, i));
}

/**
 * BFS tiers over the ACTIVE world: 2-ingredient recipes (self-pairs included) whose result and
 * ingredients are all active, from the starters. pred-v6 only uses it for solvability (C2: has a
 * tier); `eligibleAt(level)` (non-starters at that tier whose name passes checkName) feeds
 * scripts/classify-recognizable.ts --tiers.
 */
export function analyzeWorld(elements: readonly PoolElement[], recipes: readonly GraphRecipe[]) {
  const active = new Map(elements.map((e) => [e.id, e]));
  const pairs = recipes.filter((r) => r.ingredients.length === 2 && active.has(r.result) && r.ingredients.every((i) => active.has(i)));
  const starters = elements.filter((e) => e.isStarter).map((e) => e.id);
  const tiers = bfsTiers(starters, pairs);
  const eligibleAt = (level: number) =>
    sortIds(
      [...tiers]
        .filter(([id, t]) => {
          if (t !== level) return false;
          const e = active.get(id)!;
          return !e.isStarter && checkName(e.name).ok;
        })
        .map(([id]) => id),
    );
  return { active, pairs, tiers, eligibleAt };
}

// ---------------------------------------------------------------- context and features

export interface WorldInput {
  /** ACTIVE elements, `steps` = current fresh steps (scripts/lib/world.ts withFreshSteps). */
  elements: readonly PoolElement[];
  /** Active 2-ingredient recipes (more are ignored). */
  recipes: readonly GraphRecipe[];
  /**
   * Active recipes of every arity (the graph `steps` was computed on), for C5b's safe steps.
   * Default: `recipes`.
   */
  allRecipes?: readonly GraphRecipe[];
  reach: Reach;
}

/**
 * What every intermediate of a C5b route must pass: the categorized safety lists (schoolSafety on
 * the name, EMOJI_DENY on the emoji). CHALLENGE_DENY is a judgment about a name as the day's
 * headline (Child, Jedi, Marriage), not about making it along the way.
 */
const routeSafe = (e: Pick<PoolElement, "name" | "emoji">): boolean => schoolSafety(e.name).ok && emojiSafety(e.emoji).ok;

/**
 * C5b: steps from the starters over the active recipes (`all`), and over the recipes whose
 * ingredients and result are all routeSafe (`safe`; Knuth fixpoint, the same metric as
 * elements.steps). Comparing the two on one graph keeps stale stored steps out of the rule.
 */
function pathStepsOf(elements: readonly PoolElement[], recipes: readonly GraphRecipe[]): { all: Map<string, number>; safe: Map<string, number> } {
  const active = new Set(elements.map((e) => e.id));
  const live = recipes.filter((r) => active.has(r.result) && r.ingredients.every((i) => active.has(i)));
  const safeIds = new Set(elements.filter((e) => e.isStarter || routeSafe(e)).map((e) => e.id));
  const starters = elements.filter((e) => e.isStarter).map((e) => e.id);
  return {
    all: knuthFixpoint(starters, live, stepsOf).value,
    safe: knuthFixpoint(
      starters,
      live.filter((r) => safeIds.has(r.result) && r.ingredients.every((i) => safeIds.has(i))),
      stepsOf,
    ).value,
  };
}

export interface Ctx {
  byId: ReadonlyMap<string, PoolElement>;
  /** C2: reachable from the starters over active 2-ingredient recipes. */
  solvable(id: string): boolean;
  /** Reach (scripts/lib/reach.ts); starters 1. */
  reach(id: string): number;
  /** C5b: steps over every active recipe, and over routeSafe elements only (null = no route). */
  pathSteps(id: string): { all: number | null; safe: number | null };
  twins: TwinIndex;
  nearNames: NearNameIndex;
  aha: ReadonlyMap<string, AhaFeatures>;
}

export function makeContext(w: WorldInput): Ctx {
  const { active, pairs, tiers } = analyzeWorld(w.elements, w.recipes);
  const reach = (id: string) => (active.get(id)?.isStarter === true ? 1 : reachOf(w.reach.reach, id));
  const steps = new Map(w.elements.map((e) => [e.id, e.steps ?? null]));
  const paths = pathStepsOf(w.elements, w.allRecipes ?? w.recipes);
  return {
    byId: active,
    solvable: (id) => tiers.has(id),
    reach,
    pathSteps: (id) => ({ all: paths.all.get(id) ?? null, safe: paths.safe.get(id) ?? null }),
    twins: new TwinIndex(w.elements),
    nearNames: new NearNameIndex(w.elements, reach),
    aha: computeAha(w.elements, pairs, steps),
  };
}

/** Everything the pools, picker and checks need about one element. */
export interface Features {
  id: string;
  name: string;
  emoji: string | null;
  steps: number | null;
  reach: number;
  art: string;
  words: ReadonlySet<string>;
  aha: number;
  abstract: boolean;
  /** C7. */
  easyOk: boolean;
  /** C7 soft deny (EASY_SOFT_DENY_NAMES). */
  easySoftDenied: boolean;
  /** C8b: the most widely made spelling twin, if any. */
  twin: { id: string; reach: number } | null;
  /** C12 (hard/expert): the containing name that traps it, if any. */
  nearNameTrap: string | null;
  /** C12 aha floor: >= AHA_FLOOR_NEAR_OPT near-optimal recipes, or a name or emoji link. */
  ahaOk: boolean;
  /** C10: a hazard or disease emoji (kept off named holidays). */
  gloomy: boolean;
  /** Score per tier (challengeModel.ts tierScore). */
  score: Record<Tier, number>;
}

export function featuresOf(ctx: Ctx, id: string): Features | null {
  const e = ctx.byId.get(id);
  if (!e) return null;
  const reach = ctx.reach(id);
  const steps = e.steps ?? null;
  const aha = ctx.aha.get(id) ?? { nearOpt: 0, nameLink: false, emojiLink: false, aha: 0 };
  const key = foldKey(nameKey(e.name));
  const score = {} as Record<Tier, number>;
  for (const t of TIERS) score[t] = tierScore(t, reach, steps ?? Number.POSITIVE_INFINITY);
  return {
    id,
    name: e.name,
    emoji: e.emoji ?? null,
    steps,
    reach,
    art: e.imageStatus ?? "none",
    words: nameWords(e.name),
    aha: aha.aha,
    abstract: isAbstract(e.name),
    easyOk: !EASY_DENY.has(key),
    easySoftDenied: EASY_SOFT_DENY.has(key),
    twin: topTwin(e, ctx.twins, ctx.reach),
    nearNameTrap: nearNameTrap(id, e.name, ctx.nearNames, ctx.reach),
    ahaOk: aha.nearOpt >= AHA_FLOOR_NEAR_OPT || aha.nameLink || aha.emojiLink,
    gloomy: e.emoji != null && HOLIDAY_GLOOM_EMOJI.has(emojiKey(e.emoji)),
    score,
  };
}

/** C8b: the per-tier twin rule (null = ok, else why). */
export function twinNear(c: Pick<Features, "reach" | "twin">, tier: Tier): string | null {
  if (!c.twin) return null;
  const share = c.reach > 0 ? c.twin.reach / c.reach : Number.POSITIVE_INFINITY;
  if (tier === "easy" ? share >= TWIN_SHARE.easy || c.twin.reach >= EASY_TWIN_ABS : share >= TWIN_SHARE.upper) {
    return `twin reach ${fmtPct(c.twin.reach)} = ${(100 * share).toFixed(0)}% of ${fmtPct(c.reach)}`;
  }
  return null;
}

// ---------------------------------------------------------------- hard constraints

export type HardFailure =
  | "inactive"
  | "starter"
  | "bad-name"
  | "demo"
  | "unreachable"
  | "not-recognizable"
  | "art-blocked"
  | "unsafe"
  | "unsafe-path"
  | "challenge-deny"
  | "twin-trap"
  | "no-emoji"
  | "no-steps";

/** C1, C2, C4, C5, C5b, C8: what --apply-plan re-validates. */
export const APPLY_CHECKS: ReadonlySet<HardFailure> = new Set<HardFailure>([
  "inactive",
  "starter",
  "bad-name",
  "demo",
  "unreachable",
  "art-blocked",
  "unsafe",
  "unsafe-path",
  "challenge-deny",
  "twin-trap",
]);

const DEMO_KEY = foldKey(nameKey(DEMO_RECIPE.result));

/** Tier-independent constraint failures of `id` (first failure per constraint). An inactive id gets only "inactive". */
export function hardFailures(ctx: Ctx, id: string): { code: HardFailure; detail: string }[] {
  const e = ctx.byId.get(id);
  if (!e) return [{ code: "inactive", detail: "not an active element" }];
  const out: { code: HardFailure; detail: string }[] = [];
  if (e.isStarter) out.push({ code: "starter", detail: "starter" });
  if (!checkName(e.name).ok) out.push({ code: "bad-name", detail: "fails checkName" });
  if (foldKey(nameKey(e.name)) === DEMO_KEY) out.push({ code: "demo", detail: "the onboarding demo result" });
  if (!ctx.solvable(id)) out.push({ code: "unreachable", detail: "no path from the starters over active 2-ingredient recipes" });
  if (e.recognizable !== true) out.push({ code: "not-recognizable", detail: `recognizable=${e.recognizable ?? null}` });
  if (e.imageStatus === "blocked") out.push({ code: "art-blocked", detail: "image_status blocked" });
  const safety = schoolSafety(e.name);
  const emoji = emojiSafety(e.emoji);
  if (!safety.ok) out.push({ code: "unsafe", detail: `${safety.category}: "${safety.match}"` });
  else if (!emoji.ok) out.push({ code: "unsafe", detail: `${emoji.category}: emoji ${emoji.match}` });
  if (isChallengeDenied(e.name)) out.push({ code: "challenge-deny", detail: "in CHALLENGE_DENY" });
  // C5b: only meaningful for a safe target (an unsafe one already fails above).
  if (safety.ok && emoji.ok && !e.isStarter) {
    const { all, safe } = ctx.pathSteps(id);
    if (all !== null && (safe === null || safe > all + SAFE_PATH_SLACK)) {
      out.push({ code: "unsafe-path", detail: safe === null ? `every route goes through a denied element (${all} step(s))` : `${safe} step(s) avoiding denied elements vs ${all}` });
    }
  }
  const twin = isTwinTrap(e, ctx.twins, ctx.reach);
  if (twin) out.push({ code: "twin-trap", detail: `twin "${ctx.byId.get(twin)?.name ?? twin}" reach ${fmtPct(ctx.reach(twin))} >= ${fmtPct(ctx.reach(id))}` });
  if (!e.emoji) out.push({ code: "no-emoji", detail: "no emoji (the tile would show the fallback)" });
  if (e.steps == null) out.push({ code: "no-steps", detail: "steps unknown" });
  return out;
}

const fmtPct = (x: number) => `${(100 * x).toFixed(2)}%`;

export interface CandidateDrops {
  /** Elements in the candidate universe (active, non-starter, solvable, steps 1-14, recognizable, art not blocked, name ok, has an emoji). */
  universe: number;
  unsafe: number;
  /** C5b: safe name, but every short route goes through a denied element. */
  unsafePath: number;
  challengeDeny: number;
  twinTrap: number;
  /** Not-yet-classified elements with steps 1-14 (would enter after a classifier run). */
  unclassified: number;
  notRecognizable: number;
}

/** Candidates: active elements passing C1-C5 and C8 with steps 1..MAX_CANDIDATE_STEPS, plus their features. */
export function buildCandidates(ctx: Ctx): { cands: Map<string, Features>; drops: CandidateDrops } {
  const cands = new Map<string, Features>();
  const drops: CandidateDrops = { universe: 0, unsafe: 0, unsafePath: 0, challengeDeny: 0, twinTrap: 0, unclassified: 0, notRecognizable: 0 };
  for (const id of [...ctx.byId.keys()].sort(cmpId)) {
    const e = ctx.byId.get(id)!;
    if (e.steps == null || e.steps < 1 || e.steps > MAX_CANDIDATE_STEPS) continue;
    const fails = new Set(hardFailures(ctx, id).map((f) => f.code));
    if (fails.has("starter") || fails.has("bad-name") || fails.has("demo") || fails.has("unreachable") || fails.has("art-blocked") || fails.has("no-emoji")) continue;
    if (fails.has("not-recognizable")) {
      if (e.recognizable == null) drops.unclassified++;
      else drops.notRecognizable++;
      continue;
    }
    drops.universe++;
    if (fails.has("unsafe")) drops.unsafe++;
    else if (fails.has("unsafe-path")) drops.unsafePath++;
    else if (fails.has("challenge-deny")) drops.challengeDeny++;
    else if (fails.has("twin-trap")) drops.twinTrap++;
    else cands.set(id, featuresOf(ctx, id)!);
  }
  return { cands, drops };
}

// ---------------------------------------------------------------- pools

export interface BandPool {
  /** Member ids, sorted with cmpId. */
  ids: string[];
  band: Band;
  /** Effective lower score bound after widening. */
  lo: number;
  widened: number;
  atFloor: boolean;
}

/** Hard/expert candidates the per-tier rules drop before the bands (each counted once, in this order). */
export interface UpperDrops {
  /** C8b at the hard/expert share. */
  twinNear: number;
  /** C12 near-name trap. */
  nearName: number;
  /** C12 aha floor. */
  ahaFloor: number;
  /** C4: art not ready. */
  artNotReady: number;
}

export interface DayPools {
  easy: BandPool;
  hard: BandPool;
  expert: BandPool;
  /** C7 soft deny (EASY_SOFT_DENY_NAMES): applied, dropped (the easy pool would stay < MIN_POOL.easy), or n/a (none in range). */
  easySoftDeny: "applied" | "dropped" | "n/a";
  upperDrops: UpperDrops;
  /** Easy candidates dropped by C8b at the easy share. */
  easyTwinDrops: number;
}

export type Pools = Record<DayType, DayPools>;

const DAY_TYPES: DayType[] = ["school", "mon", "off"];

function bandPool(tier: Tier, base: readonly Features[], band: Band, min: number, floor: number): BandPool {
  let lo = band.lo;
  let widened = 0;
  let members: Features[];
  for (;;) {
    members = base.filter((c) => c.score[tier] >= lo && c.score[tier] <= band.hi);
    if (members.length >= min || lo <= floor) break;
    lo = Math.max(floor, sigmoid(logit(lo) - WIDEN_STEP));
    widened++;
  }
  return { ids: members.map((c) => c.id).sort(cmpId), band, lo, widened, atFloor: lo <= floor && members.length < min };
}

const inSteps = (c: Features, [a, b]: readonly [number, number]) => c.steps != null && c.steps >= a && c.steps <= b;

/** The first per-tier rule a hard/expert candidate fails, or null. */
function upperFailure(c: Features): keyof UpperDrops | null {
  if (twinNear(c, "hard") !== null) return "twinNear";
  if (c.nearNameTrap !== null) return "nearName";
  if (!c.ahaOk) return "ahaFloor";
  if (c.art !== "ready") return "artNotReady";
  return null;
}

/** Whether an easy candidate passes the easy-only rules (C4 art ready, C7, C8b at the easy share). */
const easyEligible = (c: Features): boolean => c.art === "ready" && c.easyOk && twinNear(c, "easy") === null;

/**
 * Pools per day type: easy, hard, expert in tier order, each disjoint from the tiers before it
 * (easy-capable elements never enter hard or expert), widened down to their floors. Throws when a
 * tier is empty at its floor (never falls back to unclassified names).
 */
export function buildPools(cands: ReadonlyMap<string, Features>): { pools: Pools; warnings: string[] } {
  const all = [...cands.values()];
  const warnings: string[] = [];
  const easyCapable = new Set(all.filter((c) => c.steps != null && c.steps <= 3 && c.art === "ready" && c.score.easy >= EASY_CAPABLE_SCORE).map((c) => c.id));
  const upperDrops: UpperDrops = { twinNear: 0, nearName: 0, ahaFloor: 0, artNotReady: 0 };
  const upper: Features[] = [];
  for (const c of all) {
    if (easyCapable.has(c.id)) continue;
    const f = upperFailure(c);
    if (f) upperDrops[f]++;
    else upper.push(c);
  }
  const pools = {} as Pools;
  for (const dt of DAY_TYPES) {
    const bands = BANDS[dt];
    const floors = BAND_FLOOR[dt];
    const easyRange = all.filter((c) => inSteps(c, bands.easy.steps));
    const easyTwinDrops = easyRange.filter((c) => c.art === "ready" && c.easyOk && twinNear(c, "easy") !== null).length;
    const easyBase = easyRange.filter(easyEligible);
    let easy = bandPool("easy", easyBase.filter((c) => !c.easySoftDenied), bands.easy, MIN_POOL.easy, floors.easy);
    let easySoftDeny: DayPools["easySoftDeny"] = "applied";
    if (!easyBase.some((c) => c.easySoftDenied)) easySoftDeny = "n/a";
    else if (easy.ids.length < MIN_POOL.easy) {
      easySoftDeny = "dropped";
      easy = bandPool("easy", easyBase, bands.easy, MIN_POOL.easy, floors.easy);
    }
    const hard = bandPool("hard", upper.filter((c) => inSteps(c, bands.hard.steps)), bands.hard, MIN_POOL.hard, floors.hard);
    const inHard = new Set(hard.ids);
    const expert = bandPool("expert", upper.filter((c) => !inHard.has(c.id) && inSteps(c, bands.expert.steps)), bands.expert, MIN_POOL.expert, floors.expert);
    for (const [t, p] of [["easy", easy], ["hard", hard], ["expert", expert]] as const) {
      if (p.ids.length === 0) throw new Error(`${dt} ${t} pool is empty at its floor (${p.lo.toFixed(3)}); classify more names (npm run db:classify)`);
      if (p.atFloor) warnings.push(`${dt} ${t}: ${p.ids.length} < ${MIN_POOL[t]} candidates even at the floor ${p.lo.toFixed(3)}`);
      else if (p.widened > 0) warnings.push(`${dt} ${t}: widened ${p.widened} step(s) to lo ${p.lo.toFixed(3)} to reach ${MIN_POOL[t]} candidates`);
    }
    if (easySoftDeny === "dropped") warnings.push(`${dt} easy: EASY_SOFT_DENY (${EASY_SOFT_DENY_NAMES.join(", ")}) kept: without them the pool stays below ${MIN_POOL.easy}`);
    pools[dt] = { easy, hard, expert, easySoftDeny, upperDrops, easyTwinDrops };
  }
  return { pools, warnings };
}

// ---------------------------------------------------------------- planning

/** What a pick records about one tier. */
export interface TierMeta {
  id: string;
  reach: number;
  steps: number | null;
  /** Size of the pool the pick was drawn from. */
  pool: number;
  /** The rules the pick had to relax, e.g. ["gap", "reach-order", "emoji", "lru"]. */
  fallback: string[];
}

/** challenges.meta as written now. Rows picked before 2026-12-02 carry a longer record; only `replaced` is read back. */
export interface DayMeta {
  generator: string;
  pickedAt: string;
  gitSha: string;
  dayType: DayType;
  tiers: Record<Tier, TierMeta>;
  /** The rows this one replaced, oldest first (generate-challenges nextReplaced). Written by --apply-plan. */
  replaced?: { generator: string | null; targets: DayTargets; reason: string; at: string }[];
}

export interface StoredRow {
  day: string;
  source: string;
  generator: string | null;
  targets: DayTargets;
  /** The steps stored on the row, which is what players see; absent = not loaded. */
  steps?: Record<Tier, number | null>;
  meta?: Pick<DayMeta, "replaced"> | null;
}

export interface PlannedRow {
  day: string;
  targets: DayTargets;
  steps: Record<Tier, number | null>;
  meta: DayMeta;
}

/** Day numbers each target is used on (stored rows outside the plan, plus picks so far), for the repeat rule. */
class Uses {
  private m = new Map<string, number[]>();
  add(id: string, n: number) {
    const a = this.m.get(id);
    if (!a) {
      this.m.set(id, [n]);
      return;
    }
    let i = a.length;
    while (i > 0 && a[i - 1]! > n) i--;
    a.splice(i, 0, n);
  }
  /** Days to the nearest use other than day n itself (Infinity if none). */
  distance(id: string, n: number): number {
    const a = this.m.get(id);
    if (!a?.length) return Number.POSITIVE_INFINITY;
    let lo = 0;
    let hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (a[mid]! < n) lo = mid + 1;
      else hi = mid;
    }
    let hiIdx = lo;
    while (hiIdx < a.length && a[hiIdx] === n) hiIdx++;
    const before = lo > 0 ? n - a[lo - 1]! : Number.POSITIVE_INFINITY;
    const after = hiIdx < a.length ? a[hiIdx]! - n : Number.POSITIVE_INFINITY;
    return Math.min(before, after);
  }
}

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** Lottery weight (easy is flat). */
export function drawWeight(tier: Tier, c: Pick<Features, "aha" | "abstract">): number {
  if (tier === "easy") return 1;
  return Math.exp(AHA_SLOPE * Math.min(c.aha, AHA_CAP)) * (c.abstract ? ABSTRACT_WEIGHT : 1);
}

/** Efraimidis-Spirakis: argmin of -ln u / w, u from a hash of generator:day:tier:id; ties by id. */
export function stableDraw<T extends { id: string }>(day: string, tier: Tier, bag: readonly T[], weight: (c: T) => number): T {
  let best: T | null = null;
  let bestKey = Number.POSITIVE_INFINITY;
  for (const c of bag) {
    const key = -Math.log(u01(`${GENERATOR}:${day}:${tier}:${c.id}`)) / weight(c);
    if (best === null || key < bestKey || (key === bestKey && cmpId(c.id, best.id) < 0)) {
      best = c;
      bestKey = key;
    }
  }
  if (!best) throw new Error(`${day} ${tier}: empty bag`);
  return best;
}

export interface PlanResult {
  rows: PlannedRow[];
  /** Counts of "tier:fallback" over the plan. */
  fallbacks: Record<string, number>;
}

/**
 * Pick every day in `days` (ascending; need not be contiguous). Stored rows on other days are
 * fixed neighbours: they count toward the 120-day repeat rule in both directions and the ±6-day
 * variety rule. A pure function of its arguments; `gitSha` and `pickedAt` only go into the meta.
 */
export function planDays(
  ctx: Ctx,
  cands: ReadonlyMap<string, Features>,
  pools: Pools,
  { days, stored, gitSha, pickedAt }: { days: readonly string[]; stored: readonly StoredRow[]; gitSha: string; pickedAt: string },
): PlanResult {
  const planSet = new Set(days);
  if (planSet.size !== days.length) throw new Error("planDays: duplicate days");
  for (let i = 1; i < days.length; i++) if (days[i]! <= days[i - 1]!) throw new Error("planDays: days must be ascending");
  const uses = new Uses();
  // Variety features per day number: emojis and words of every target on that day.
  const variety = new Map<number, { emojis: Set<string>; words: Set<string> }>();
  const addVariety = (n: number, ids: readonly string[]) => {
    const v = variety.get(n) ?? { emojis: new Set<string>(), words: new Set<string>() };
    for (const id of ids) {
      const e = ctx.byId.get(id);
      if (!e) continue;
      if (e.emoji) v.emojis.add(e.emoji);
      for (const w of nameWords(e.name)) v.words.add(w);
    }
    variety.set(n, v);
  };
  for (const r of stored) {
    if (planSet.has(r.day)) continue;
    const n = dayNumber(r.day);
    for (const t of TIERS) uses.add(r.targets[t], n);
    addVariety(n, TIERS.map((t) => r.targets[t]));
  }

  const fallbacks: Record<string, number> = {};
  const rows: PlannedRow[] = [];
  for (const day of days) {
    const n = dayNumber(day);
    const dt = dayType(day);
    const holiday = namedHoliday(day) !== null;
    const nearEmojis = new Set<string>();
    const nearWords = new Set<string>();
    for (let k = n - VARIETY_DAYS; k <= n + VARIETY_DAYS; k++) {
      if (k === n) continue;
      const v = variety.get(k);
      if (!v) continue;
      for (const e of v.emojis) nearEmojis.add(e);
      for (const w of v.words) nearWords.add(w);
    }
    const chosen = {} as Record<Tier, Features>;
    const tierMeta = {} as Record<Tier, TierMeta>;
    const today = new Set<string>();

    for (const tier of TIERS) {
      const prevTier: Tier | null = tier === "easy" ? null : tier === "hard" ? "easy" : "hard";
      const prev = prevTier ? chosen[prevTier] : null;
      const pool = pools[dt][tier];
      const fb: string[] = [];
      let open = pool.ids.map((id) => cands.get(id)!).filter((c) => !today.has(c.id) && inSeason(c.name, day, dt));
      if (open.length === 0) throw new Error(`${day} ${tier}: no in-season candidate left in the ${dt} ${tier} pool`);
      if (holiday) {
        const cheerful = open.filter((c) => !c.gloomy);
        if (cheerful.length > 0) open = cheerful;
        else fb.push("holiday");
      }
      if (prev) {
        const gap = tier === "expert" && dt !== "off" ? WEEKDAY_EXPERT_GAP : 1;
        let next = open.filter((c) => c.steps! >= prev.steps! + gap);
        if (next.length === 0 && gap > 1) {
          next = open.filter((c) => c.steps! > prev.steps!);
          fb.push("gap");
        }
        if (next.length > 0) open = next;
        else fb.push("tier-order");
        const lower = open.filter((c) => c.score[tier] < prev.score[prevTier!]);
        if (lower.length > 0) open = lower;
        else fb.push("score-order");
        const dom = open.filter((c) => c.reach <= prev.reach);
        if (dom.length > 0) open = dom;
        else fb.push("reach-order");
      }
      const dist = (c: Features) => uses.distance(c.id, n);
      let bag = open.filter((c) => dist(c) >= NO_REPEAT_DAYS);
      if (bag.length === 0) {
        const byDistance = [...open].sort((a, b) => {
          const da = dist(a);
          const db = dist(b);
          return da === db ? cmpId(a.id, b.id) : da > db ? -1 : 1;
        });
        bag = byDistance.slice(0, Math.max(1, Math.ceil(byDistance.length / 4)));
        fb.push("lru");
      }
      const noEmoji = bag.filter((c) => c.emoji === null || !nearEmojis.has(c.emoji));
      if (noEmoji.length > 0) bag = noEmoji;
      else fb.push("emoji");
      const noWord = bag.filter((c) => ![...c.words].some((w) => nearWords.has(w)));
      if (noWord.length > 0) bag = noWord;
      else fb.push("word");
      const pick = stableDraw(day, tier, bag, (c) => drawWeight(tier, c));
      chosen[tier] = pick;
      today.add(pick.id);
      for (const f of fb) fallbacks[`${tier}:${f}`] = (fallbacks[`${tier}:${f}`] ?? 0) + 1;
      tierMeta[tier] = { id: pick.id, reach: r6(pick.reach), steps: pick.steps, pool: pool.ids.length, fallback: fb };
    }

    for (const t of TIERS) uses.add(chosen[t].id, n);
    addVariety(n, TIERS.map((t) => chosen[t].id));
    rows.push({
      day,
      targets: { easy: chosen.easy.id, hard: chosen.hard.id, expert: chosen.expert.id },
      steps: { easy: chosen.easy.steps, hard: chosen.hard.steps, expert: chosen.expert.steps },
      meta: { generator: GENERATOR, pickedAt, gitSha, dayType: dt, tiers: tierMeta },
    });
  }
  return { rows, fallbacks };
}

// ---------------------------------------------------------------- the frozen window

/**
 * At `now`: the days that are "today" somewhere on Earth (UTC-12 .. UTC+14), and the last day
 * that must not be re-picked any more. A day goes live when it starts in UTC+14: players ahead of
 * UTC already play the next UTC day. `frozenThrough` = lastLive + 1 keeps one more day of margin,
 * so a day D freezes at D-2 10:00 UTC (repickDeadline), 24 h before its first player.
 */
export function liveWindow(now: Date): { firstLive: string; lastLive: string; frozenThrough: string } {
  const firstLive = utcDay(new Date(now.getTime() - 12 * 3_600_000));
  const lastLive = utcDay(new Date(now.getTime() + 14 * 3_600_000));
  return { firstLive, lastLive, frozenThrough: addDays(lastLive, 1) };
}

/** The first instant at which `day` is frozen (liveWindow(t).frozenThrough >= day). */
export function repickDeadline(day: string): Date {
  return new Date(`${addDays(day, -2)}T10:00:00Z`);
}

/** Split days into those a re-pick may still touch at `now` (strictly after frozenThrough) and the frozen rest. */
export function splitRepickable(days: readonly string[], now: Date): { fixable: string[]; frozen: string[] } {
  const { frozenThrough } = liveWindow(now);
  return { fixable: days.filter((d) => d > frozenThrough), frozen: days.filter((d) => d <= frozenThrough) };
}

// ---------------------------------------------------------------- checking stored days

export type Problem =
  | "inactive"
  | "unreachable"
  | "unsafe"
  | "unsafe-path"
  | "art-blocked"
  | "challenge-deny"
  | "twin-trap"
  | "not-recognizable"
  | "out-of-season"
  | "steps-raised"
  | "tier-order"
  | "score-order"
  | "reach-order"
  | "gap"
  | "steps-range"
  | "art-not-ready"
  | "twin-near"
  | "near-name";

export type Severity = "broken" | "warning";

/**
 * Problems that make a day worth re-picking (check-challenges --fix, a purge): the target cannot
 * be made or must not be shown. Every other problem is a warning: the day drifted from a picking
 * rule (steps and reach move as the world grows) but is still fine to play.
 */
export const BROKEN_PROBLEMS: ReadonlySet<Problem> = new Set<Problem>([
  "inactive",
  "unreachable",
  "unsafe",
  "unsafe-path",
  "art-blocked",
  "challenge-deny",
  "twin-trap",
  "not-recognizable",
  "out-of-season",
]);
const ART_READY_DAYS: Record<Tier, number> = { easy: 3, hard: 7, expert: 7 };

export interface Issue {
  day: string;
  tier: Tier;
  id: string;
  problem: Problem;
  severity: Severity;
  detail: string;
}

/**
 * Everything wrong with stored days under the current rules, in the current world. An inactive
 * target gets no further checks. `today` (UTC) sets the art-not-ready horizon. "steps-raised"
 * needs the rows' stored steps (StoredRow.steps): a purge can raise a target's steps above the
 * number the app shows.
 */
export function checkDays(rows: readonly StoredRow[], ctx: Ctx, { today }: { today: string }): Issue[] {
  const issues: Issue[] = [];
  for (const r of rows) {
    const dt = dayType(r.day);
    const add = (tier: Tier, problem: Problem, detail: string) =>
      issues.push({ day: r.day, tier, id: r.targets[tier], problem, severity: BROKEN_PROBLEMS.has(problem) ? "broken" : "warning", detail });
    const feats = {} as Record<Tier, Features | null>;
    for (const tier of TIERS) {
      const id = r.targets[tier];
      const f = featuresOf(ctx, id);
      feats[tier] = f;
      if (!f) {
        add(tier, "inactive", "not an active element");
        continue;
      }
      for (const h of hardFailures(ctx, id)) if (BROKEN_PROBLEMS.has(h.code as Problem)) add(tier, h.code as Problem, h.detail);
      if (!inSeason(f.name, r.day, dt)) add(tier, "out-of-season", `seasonal name on ${r.day} (${dt})`);
      const stored = r.steps?.[tier];
      if (stored != null && f.steps != null && f.steps > stored) add(tier, "steps-raised", `${f.steps} step(s) now, the row says ${stored}`);
      const band = BANDS[dt][tier];
      if (f.steps != null && (f.steps < band.steps[0] || f.steps > band.steps[1])) add(tier, "steps-range", `${f.steps} step(s), range ${band.steps.join("-")}`);
      if (f.art !== "ready" && f.art !== "blocked" && r.day <= addDays(today, ART_READY_DAYS[tier])) add(tier, "art-not-ready", `image_status ${f.art}`);
      const twin = twinNear(f, tier);
      if (twin) add(tier, "twin-near", `${twin} ("${ctx.byId.get(f.twin!.id)?.name ?? f.twin!.id}")`);
      if (tier !== "easy" && f.nearNameTrap) add(tier, "near-name", `"${ctx.byId.get(f.nearNameTrap)?.name ?? f.nearNameTrap}" reach ${fmtPct(ctx.reach(f.nearNameTrap))} vs ${fmtPct(f.reach)}`);
    }
    for (const [lower, upper] of [["easy", "hard"], ["hard", "expert"]] as const) {
      const a = feats[lower];
      const b = feats[upper];
      if (!a || !b) continue;
      if (a.steps != null && b.steps != null && b.steps <= a.steps) add(upper, "tier-order", `${upper} ${b.steps} step(s) <= ${lower} ${a.steps}`);
      if (!(b.score[upper] < a.score[lower])) add(upper, "score-order", `${upper} score ${b.score[upper].toFixed(3)} >= ${lower} score ${a.score[lower].toFixed(3)}`);
      if (b.reach > a.reach) add(upper, "reach-order", `${upper} reach ${fmtPct(b.reach)} > ${lower} ${fmtPct(a.reach)}`);
      if (upper === "expert" && dt !== "off" && a.steps != null && b.steps != null && b.steps > a.steps && b.steps < a.steps + WEEKDAY_EXPERT_GAP) {
        add(upper, "gap", `weekday expert ${b.steps} step(s) < hard ${a.steps} + ${WEEKDAY_EXPERT_GAP}`);
      }
    }
  }
  return issues;
}

/** Days with at least one broken issue, ascending. */
export const brokenDays = (issues: readonly Issue[]): string[] => [...new Set(issues.filter((i) => i.severity === "broken").map((i) => i.day))].sort();
