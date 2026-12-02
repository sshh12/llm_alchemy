// Daily challenges, generator "pred-v6" (scripts/lib/challenges.ts; score in
// scripts/lib/challengeModel.ts). Targets are picked inside per-tier bands of a reach-and-steps
// score, inside fun and safety constraints. The schedule is stored through 2031 and needs no
// routine run: re-pick only what `npm run db:check-challenges` reports after a purge or a
// denylist edit. Needs migration 0010 (challenges.meta).
//
// Plan / apply (how humans change stored days):
//   npm run db:challenges -- --dry-run --only=2027-01-07,2027-01-19 --plan-out=plan.json   # read-only: pick, print, save the plan
//   npm run db:challenges -- --apply-plan=plan.json --reason=<code>                        # write exactly those rows
// Other modes:
//   npm run db:challenges -- --replace-generated --reason=<code> [--from=..] [--days=N | --only=d1,d2]   # plan + apply in one go
//   npm run db:challenges                       # insert MISSING days only (never touches a stored row)
//   npm run db:challenges -- --missing-only --dry-run
//
// Days: --from=auto (default for plans) = the first day still unfrozen APPLY_FREEZE_MARGIN_MS from
// now (liveWindow(now + margin).frozenThrough + 1);
// --days=N (default: through the 5-year horizon, CHALLENGE_CUTOVER_DAY + CHALLENGE_GENERATE_YEARS);
// --only=YYYY-MM-DD,... plans exactly those days (check-challenges --fix). A plan re-picks generated
// days in range and fills missing ones; legacy rows are never touched. Every other stored day is a
// fixed neighbour for the repeat and variety rules.
//
// Guards: a write refuses, before loading, inside its transaction AND right before COMMIT, if any
// planned day is frozen or freezes within APPLY_FREEZE_MARGIN_MS (on/before
// liveWindow(now + margin).frozenThrough: live somewhere, or less than a day from it), if any
// planned day has a challenge completion, or (apply) if a stored row changed since the plan was
// made. --allow-frozen overrides only the frozen check, and only for a safety failure (an unsafe
// target players would otherwise see; never because a pick is merely dull): it re-picks the WHOLE
// row. Nothing overrides completions.
// --apply-plan re-validates C1, C2, C4, C5, C5b and C8 for every planned target against the
// current world and refuses (it never re-picks): re-run the dry run.
//
// Inputs are read in ONE read-only transaction: active elements, every active recipe (steps are
// recomputed: min(stored, live graph), as `npm run db:depth -- --run` would leave them), the stored
// days and the reach counts (scripts/lib/reach.ts, asOf = now). Picks are a deterministic function
// of that snapshot and the code (gitSha in meta).
import "./lib/env.ts";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { parseArgs } from "node:util";
import type pg from "pg";
import type { Tier } from "../src/shared/api.ts";
import { addDays, CHALLENGE_CUTOVER_DAY, CHALLENGE_GENERATE_YEARS, isDay, utcDay } from "../src/shared/dates.ts";
import type { DayType } from "./lib/challengeModel.ts";
import {
  APPLY_CHECKS,
  buildCandidates,
  buildPools,
  dayRange,
  EASY_TWIN_ABS,
  GENERATOR,
  hardFailures,
  liveWindow,
  makeContext,
  MAX_CANDIDATE_STEPS,
  NO_REPEAT_DAYS,
  planDays,
  repickDeadline,
  TIERS,
  TWIN_SHARE,
  type CandidateDrops,
  type Ctx,
  type DayMeta,
  type DayTargets,
  type Features,
  type PlannedRow,
  type Pools,
  type StoredRow,
} from "./lib/challenges.ts";
import { isMain, printTable, runMain } from "./lib/cli.ts";
import { chunk, createPool, fmt, resolveSchema, retrying } from "./lib/db.ts";
import type { GraphRecipe } from "./lib/graph.ts";
import { computeReach, loadReachInputs, type Reach, type ReachInputs } from "./lib/reach.ts";
import { compoundHits, EMOJI_REVIEW, emojiKey } from "./lib/schoolSafety.ts";
import { loadWorld, withFreshSteps, type WorldElement } from "./lib/world.ts";

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Days from `from` to the same calendar date `years` later (1826 for 5 years incl. a leap day). */
export function daysForYears(from: string, years: number): number {
  return daysBetween(from, `${Number(from.slice(0, 4)) + years}${from.slice(4)}`);
}

/** First day after the generation horizon (exclusive end of the default range). */
export const horizonEnd = () => addDays(CHALLENGE_CUTOVER_DAY, daysForYears(CHALLENGE_CUTOVER_DAY, CHALLENGE_GENERATE_YEARS));

// ---------------------------------------------------------------- snapshot (one read-only transaction)

export interface Snapshot {
  schema: string;
  /** Active elements as stored (steps are freshened in prepareContext). */
  elements: WorldElement[];
  /** Every active recipe (any arity). */
  allRecipes: GraphRecipe[];
  /** Stored days from CHALLENGE_CUTOVER_DAY - NO_REPEAT_DAYS on. */
  stored: StoredRow[];
  reach: ReachInputs;
}

const STORED_COLS = `day::STRING AS day, source, generator, easy_id::STRING AS easy_id, hard_id::STRING AS hard_id, expert_id::STRING AS expert_id,
            easy_steps, hard_steps, expert_steps, meta`;

interface StoredSqlRow {
  day: string;
  source: string;
  generator: string | null;
  easy_id: string;
  hard_id: string;
  expert_id: string;
  easy_steps: number | null;
  hard_steps: number | null;
  expert_steps: number | null;
  meta: StoredRow["meta"];
}

const toStored = (r: StoredSqlRow): StoredRow => ({
  day: r.day,
  source: r.source,
  generator: r.generator,
  targets: { easy: r.easy_id, hard: r.hard_id, expert: r.expert_id },
  steps: { easy: r.easy_steps, hard: r.hard_steps, expert: r.expert_steps },
  meta: r.meta,
});

/**
 * Everything a plan or a check needs, read in ONE read-only transaction (writes are impossible
 * here). Retried as a whole on a serialization restart (40001), which a long read can get under
 * live traffic.
 */
export async function readSnapshot(pool: pg.Pool, schema: string, now = new Date()): Promise<Snapshot> {
  return retrying("read challenge snapshot", async () => {
    const db = await pool.connect();
    try {
      await db.query("BEGIN TRANSACTION READ ONLY");
      const world = await loadWorld(db, schema, { allRecipes: true });
      const stored = (
        await db.query<StoredSqlRow>(`SELECT ${STORED_COLS} FROM ${schema}.challenges WHERE day >= $1::DATE ORDER BY day`, [addDays(CHALLENGE_CUTOVER_DAY, -NO_REPEAT_DAYS)])
      ).rows.map(toStored);
      const reach = await loadReachInputs(db, schema, now);
      await db.query("COMMIT");
      return { schema, elements: world.elements, allRecipes: world.allRecipes!, stored, reach };
    } catch (e) {
      await db.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      db.release();
    }
  });
}

/** Below this cohort size reach is noise and the pools empty out (a fresh schema): refuse to plan. */
const MIN_COHORT = 100;

export interface PreparedContext {
  ctx: Ctx;
  reach: Reach;
  /** Elements whose stored steps are above the live graph. */
  staleSteps: number;
  names: Map<string, string>;
  /** Set when the reach cohort is below MIN_COHORT: reach is noise (checks still run). */
  smallCohort: string | null;
}

export interface Prepared extends Omit<PreparedContext, "smallCohort"> {
  cands: Map<string, Features>;
  drops: CandidateDrops;
  pools: Pools;
  poolWarnings: string[];
}

/**
 * Fresh steps, reach and the context from a snapshot: everything checkDays and revalidate need.
 * Never throws on a small cohort or an empty pool, so check-challenges can still list broken days
 * on a fresh schema or after a classifier rerun empties a pool.
 */
export function prepareContext(snap: Snapshot): PreparedContext {
  const { elements, stale } = withFreshSteps(snap.elements, snap.allRecipes);
  const reach = computeReach(snap.reach);
  const smallCohort =
    reach.cohortN < MIN_COHORT
      ? `reach cohort is ${reach.cohortN} player(s) (< ${MIN_COHORT}): pred-v6 bands candidates by reach and needs v2 players from the last 28 days. ` +
        `A fresh schema has none; seed challenges another way (scripts/seed-e2e.ts) or use bfs-v5 (git show f127142:scripts/lib/challenges.ts).`
      : null;
  const ctx = makeContext({ elements, recipes: snap.allRecipes.filter((r) => r.ingredients.length === 2), allRecipes: snap.allRecipes, reach });
  return { ctx, reach, staleSteps: stale, names: new Map(elements.map((e) => [e.id, e.name])), smallCohort };
}

/** prepareContext plus candidates and pools, for planning: throws on a small cohort or an empty pool. */
export function prepare(snap: Snapshot): Prepared {
  const { smallCohort, ...base } = prepareContext(snap);
  if (smallCohort) throw new Error(smallCohort);
  const { cands, drops } = buildCandidates(base.ctx);
  const { pools, warnings } = buildPools(cands);
  return { ...base, cands, drops, pools, poolWarnings: warnings };
}

export function gitSha(): string {
  try {
    const head = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "scripts"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return dirty ? `${head}-dirty` : head;
  } catch {
    return "unknown";
  }
}

// ---------------------------------------------------------------- plans

export interface PlanRow extends PlannedRow {
  names: Record<Tier, string>;
  /** The stored row at plan time (null = missing day); --apply-plan refuses if it changed. */
  prev: { source: string; generator: string | null; targets: DayTargets } | null;
}

/** --apply-plan refuses plan files of an earlier format: their rows were picked under rules that are gone. */
const PLAN_VERSION = 2;

export interface PlanFile {
  kind: "challenge-plan";
  v: typeof PLAN_VERSION;
  generator: string;
  schema: string;
  createdAt: string;
  gitSha: string;
  reach: { asOf: string; cohortN: number };
  fallbacks: Record<string, number>;
  rows: PlanRow[];
}

/** Plan `days` from a prepared snapshot (all other stored days are fixed neighbours). */
export function makePlan(snap: Snapshot, prep: Prepared, days: readonly string[], now = new Date()): PlanFile {
  const pickedAt = now.toISOString();
  const git = gitSha();
  const { rows, fallbacks } = planDays(prep.ctx, prep.cands, prep.pools, { days, stored: snap.stored, gitSha: git, pickedAt });
  const byDay = new Map(snap.stored.map((r) => [r.day, r]));
  const name = (id: string) => prep.names.get(id) ?? `#${id}`;
  return {
    kind: "challenge-plan",
    v: PLAN_VERSION,
    generator: GENERATOR,
    schema: snap.schema,
    createdAt: pickedAt,
    gitSha: git,
    reach: { asOf: prep.reach.asOf, cohortN: prep.reach.cohortN },
    fallbacks,
    rows: rows.map((r) => {
      const old = byDay.get(r.day);
      return {
        ...r,
        names: { easy: name(r.targets.easy), hard: name(r.targets.hard), expert: name(r.targets.expert) },
        prev: old ? { source: old.source, generator: old.generator, targets: old.targets } : null,
      };
    }),
  };
}

const pct = (x: number) => `${(100 * x).toFixed(x < 0.01 ? 2 : 1)}%`;

function printPools(prep: Prepared) {
  const d = prep.drops;
  console.log(
    `Candidates (active, solvable, steps 1-${MAX_CANDIDATE_STEPS}, name ok, emoji, art not blocked, recognizable): ${fmt(d.universe)}; ` +
      `dropped: unsafe ${fmt(d.unsafe)} (C5 name/emoji), unsafe route ${fmt(d.unsafePath)} (C5b), CHALLENGE_DENY ${fmt(d.challengeDeny)} (C5), spelling twin ${fmt(d.twinTrap)} (C8); ` +
      `kept ${fmt(prep.cands.size)}. Not recognizable: ${fmt(d.notRecognizable)}; not classified yet: ${fmt(d.unclassified)}.`,
  );
  const u = prep.pools.school.upperDrops;
  console.log(
    `Hard/expert candidates dropped before the bands: twin >= ${100 * TWIN_SHARE.upper}% ${u.twinNear} (C8b), ` +
      `near-name trap ${u.nearName} (C12), aha floor ${u.ahaFloor} (C12), art not ready ${u.artNotReady} (C4). ` +
      `Easy: twin >= ${100 * TWIN_SHARE.easy}% or >= ${100 * EASY_TWIN_ABS}% of players ${prep.pools.school.easyTwinDrops} (C8b).`,
  );
  if (prep.staleSteps) console.log(`Steps: ${fmt(prep.staleSteps)} element(s) have stored steps above the live graph; using min(stored, live) (run npm run db:depth -- --run so the app matches).`);
  console.log(`Reach as of ${prep.reach.asOf}, cohort of ${fmt(prep.reach.cohortN)} player(s).\n`);
  const rows: Record<string, string | number>[] = [];
  for (const dt of ["school", "mon", "off"] as DayType[]) {
    const P = prep.pools[dt];
    for (const tier of TIERS) {
      const pool = P[tier];
      rows.push({
        day_type: dt,
        tier,
        n: pool.ids.length,
        steps: pool.band.steps.join("-"),
        score_band: `${pool.band.lo}-${pool.band.hi}`,
        lo_eff: pool.lo.toFixed(3),
        widened: pool.widened,
        repeats: pool.ids.length < NO_REPEAT_DAYS ? "LRU spacing" : "avoided",
        note: tier === "easy" ? `soft deny ${P.easySoftDeny}` : "",
      });
    }
  }
  printTable(rows);
  for (const w of prep.poolWarnings) console.warn(`WARNING: ${w}`);
}

function printPlan(plan: PlanFile, prep: Prepared, show: number) {
  const rows = plan.rows;
  const fb = Object.entries(plan.fallbacks).sort();
  if (fb.length) console.log(`\nFallbacks: ${fb.map(([k, v]) => `${k} ${v}`).join(", ")}`);
  const name = (id: string) => prep.names.get(id) ?? `#${id}`;
  console.log(`\nFirst ${Math.min(show, rows.length)} planned days (name, steps, reach; was = the stored targets):`);
  printTable(
    rows.slice(0, show).map((r) => {
      const cell = (t: Tier) => `${r.names[t]} ${r.meta.tiers[t].steps ?? "?"} ${pct(r.meta.tiers[t].reach)}`;
      return {
        day: r.day,
        type: r.meta.dayType,
        easy: cell("easy"),
        hard: cell("hard"),
        expert: cell("expert"),
        was: r.prev ? TIERS.map((t) => name(r.prev!.targets[t])).join(", ") : "missing",
      };
    }),
  );
  // What a human should eyeball besides the names by day.
  const poolIds = new Set(Object.values(prep.pools).flatMap((P) => TIERS.flatMap((t) => P[t].ids)));
  const compounds = [...poolIds].map((id) => prep.names.get(id)!).filter((n) => compoundHits(n).length > 0).sort();
  console.log(`\nReview: pool names with a denied word inside a longer word (${compounds.length}; add a real hit to DENYLIST): ${compounds.join(", ") || "-"}`);
  const planned = new Set(rows.flatMap((r) => TIERS.map((t) => r.targets[t])));
  const emo = [...planned]
    .map((id) => prep.ctx.byId.get(id)!)
    .filter((e) => e.emoji && EMOJI_REVIEW.has(emojiKey(e.emoji)))
    .map((e) => `${e.name} ${e.emoji}`)
    .sort();
  console.log(`Review: planned names with a review emoji (${emo.length}; deny a real hit by name): ${emo.join(", ") || "-"}`);
}

// ---------------------------------------------------------------- writes

export async function completionsOn(db: pg.Pool | pg.PoolClient, schema: string, days: readonly string[]): Promise<Map<string, number>> {
  if (days.length === 0) return new Map();
  const res = await db.query<{ day: string; n: string }>(
    `SELECT day::STRING AS day, count(*) AS n FROM ${schema}.challenge_completions WHERE day = ANY($1::DATE[]) GROUP BY day`,
    [[...days]],
  );
  return new Map(res.rows.map((r) => [r.day, Number(r.n)]));
}

const REPLACED_KEPT = 4;

/** meta.replaced after replacing `old`: the earlier entries plus `old`, the last REPLACED_KEPT. */
export function nextReplaced(old: StoredRow | null, reason: string, at: string): DayMeta["replaced"] {
  if (!old) return undefined;
  return [...(old.meta?.replaced ?? []), { generator: old.generator, targets: old.targets, reason, at }].slice(-REPLACED_KEPT);
}

/** Insert rows (source 'generated', GENERATOR, meta). `onConflict` = "nothing" keeps stored rows. */
export async function insertRows(db: pg.Pool | pg.PoolClient, schema: string, rows: readonly PlannedRow[], onConflict: "nothing" | "error"): Promise<number> {
  let inserted = 0;
  for (const batch of chunk([...rows], 200)) {
    const res = await db.query(
      `INSERT INTO ${schema}.challenges (day, easy_id, hard_id, expert_id, easy_steps, hard_steps, expert_steps, source, generator, meta)
       SELECT u.day, u.e, u.h, u.x, u.es, u.hs, u.xs, 'generated', $8, u.m::JSONB
       FROM unnest($1::DATE[], $2::INT8[], $3::INT8[], $4::INT8[], $5::INT4[], $6::INT4[], $7::INT4[], $9::STRING[])
         AS u(day, e, h, x, es, hs, xs, m)
       ${onConflict === "nothing" ? "ON CONFLICT (day) DO NOTHING" : ""}`,
      [
        batch.map((r) => r.day),
        batch.map((r) => r.targets.easy),
        batch.map((r) => r.targets.hard),
        batch.map((r) => r.targets.expert),
        batch.map((r) => r.steps.easy),
        batch.map((r) => r.steps.hard),
        batch.map((r) => r.steps.expert),
        GENERATOR,
        batch.map((r) => JSON.stringify(r.meta)),
      ],
    );
    inserted += res.rowCount ?? 0;
  }
  return inserted;
}

/** The plan's targets that fail C1, C2, C4, C5, C5b or C8 in `ctx` (apply re-validation). */
export function revalidate(plan: PlanFile, ctx: Ctx): string[] {
  const out: string[] = [];
  for (const r of plan.rows) {
    for (const t of TIERS) {
      const fails = hardFailures(ctx, r.targets[t]).filter((f) => APPLY_CHECKS.has(f.code));
      if (fails.length) out.push(`${r.day} ${t} ${r.names[t]}: ${fails.map((f) => `${f.code} (${f.detail})`).join("; ")}`);
    }
  }
  return out;
}

/**
 * A write treats a day as frozen this long before its freeze instant (D-2 10:00 UTC), so a
 * transaction cannot commit after a planned day froze. --from=auto uses the same margin.
 */
export const APPLY_FREEZE_MARGIN_MS = 30 * 60_000;

/** frozenThrough as a write sees it at `now` (APPLY_FREEZE_MARGIN_MS ahead). */
export const writeFrozenThrough = (now: Date) => liveWindow(new Date(now.getTime() + APPLY_FREEZE_MARGIN_MS)).frozenThrough;

export function refuseFrozen(days: readonly string[], now: Date, allowFrozen: boolean, when: string) {
  const frozenThrough = writeFrozenThrough(now);
  const frozen = days.filter((d) => d <= frozenThrough);
  if (frozen.length === 0) return;
  if (allowFrozen) {
    console.warn(`WARNING: --allow-frozen: writing ${frozen.length} frozen day(s) players may have seen: ${frozen.join(", ")}`);
    return;
  }
  throw new Error(
    `refused: ${frozen.length} planned day(s) on/before ${frozenThrough} are frozen or freeze within ${APPLY_FREEZE_MARGIN_MS / 60_000} min ` +
      `(${when}): ${frozen.slice(0, 10).join(", ")}${frozen.length > 10 ? ", ..." : ""}. Re-plan with --from=auto.`,
  );
}

/**
 * Write exactly the plan's rows in ONE transaction: refuse frozen days, completions on planned
 * days and rows that changed since the plan; delete the generated rows on those days and insert
 * the planned ones with meta.replaced. Never touches a non-generated row.
 */
export async function applyPlan(pool: pg.Pool, schema: string, plan: PlanFile, { reason, allowFrozen }: { reason: string; allowFrozen: boolean }) {
  const days = plan.rows.map((r) => r.day);
  return retrying("apply challenge plan", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const now = new Date();
      refuseFrozen(days, now, allowFrozen, "checked in the transaction");
      const done = await completionsOn(client, schema, days);
      if (done.size) throw new Error(`refused: challenge completions exist on planned day(s) ${[...done.keys()].sort().join(", ")} (checked in the transaction)`);
      const current = new Map(
        (await client.query<StoredSqlRow>(`SELECT ${STORED_COLS} FROM ${schema}.challenges WHERE day = ANY($1::DATE[]) FOR UPDATE`, [days])).rows.map((r) => [r.day, toStored(r)]),
      );
      const changed: string[] = [];
      for (const r of plan.rows) {
        const cur = current.get(r.day) ?? null;
        const same =
          (cur === null && r.prev === null) ||
          (cur !== null &&
            r.prev !== null &&
            cur.source === r.prev.source &&
            cur.generator === r.prev.generator &&
            TIERS.every((t) => cur.targets[t] === r.prev!.targets[t]));
        if (!same) changed.push(r.day);
        if (cur && cur.source !== "generated") changed.push(`${r.day} (source ${cur.source}: never replaced)`);
      }
      if (changed.length) throw new Error(`refused: stored row(s) changed since the plan was made: ${changed.slice(0, 10).join(", ")}; re-run the dry run`);
      const at = now.toISOString();
      const toWrite = plan.rows.map((r) => ({ ...r, meta: { ...r.meta, replaced: nextReplaced(current.get(r.day) ?? null, reason, at) } }));
      const del = await client.query(`DELETE FROM ${schema}.challenges WHERE source = 'generated' AND day = ANY($1::DATE[])`, [days]);
      const ins = await insertRows(client, schema, toWrite, "error");
      if (ins !== plan.rows.length) throw new Error(`expected to insert ${plan.rows.length} day(s), inserted ${ins}; rolled back`);
      refuseFrozen(days, new Date(), allowFrozen, "re-checked right before COMMIT; rolled back");
      await client.query("COMMIT");
      return { deleted: del.rowCount ?? 0, inserted: ins };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });
}

// ---------------------------------------------------------------- CLI

function resolveDays(
  values: { from?: string; days?: string; only?: string },
  stored: readonly StoredRow[],
  mode: "replace" | "missing",
  now: Date,
): string[] {
  const byDay = new Map(stored.map((r) => [r.day, r]));
  let range: string[];
  if (values.only) {
    range = [...new Set(values.only.split(",").map((s) => s.trim()))].sort();
    for (const d of range) if (!isDay(d)) throw new Error(`--only: bad day ${d}`);
  } else {
    const fromFlag = values.from ?? (mode === "missing" ? CHALLENGE_CUTOVER_DAY : "auto");
    const from = fromFlag === "auto" ? addDays(writeFrozenThrough(now), 1) : fromFlag;
    if (!isDay(from) || from < CHALLENGE_CUTOVER_DAY) throw new Error(`--from must be auto or a day on/after ${CHALLENGE_CUTOVER_DAY}`);
    const end = values.days ? addDays(from, Number.parseInt(values.days, 10)) : horizonEnd();
    if (!(end > from)) throw new Error("--days must be positive (and --from before the horizon)");
    range = dayRange(from, daysBetween(from, end));
  }
  if (mode === "missing") return range.filter((d) => !byDay.has(d));
  const legacy = range.filter((d) => byDay.get(d) && byDay.get(d)!.source !== "generated");
  if (legacy.length) throw new Error(`refused: ${legacy.length} day(s) in range are not generated rows (never replaced): ${legacy.slice(0, 5).join(", ")}`);
  return range;
}

if (isMain(import.meta.url)) {
  runMain(async () => {
    const { values } = parseArgs({
      options: {
        schema: { type: "string" },
        from: { type: "string" },
        days: { type: "string" },
        only: { type: "string" },
        show: { type: "string" },
        reason: { type: "string" },
        "dry-run": { type: "boolean" },
        "missing-only": { type: "boolean" },
        "replace-generated": { type: "boolean" },
        "plan-out": { type: "string" },
        "apply-plan": { type: "string" },
        "allow-frozen": { type: "boolean" },
      },
    });
    const schema = resolveSchema(values.schema);
    const show = values.show ? Number.parseInt(values.show, 10) : 21;
    const allowFrozen = values["allow-frozen"] ?? false;
    const now = new Date();
    const frozenThrough = writeFrozenThrough(now);

    // ---- apply a reviewed plan
    if (values["apply-plan"]) {
      const reason = values.reason;
      if (!reason) throw new Error("--apply-plan needs --reason=<code> (e.g. check-fix, safety)");
      const plan = JSON.parse(fs.readFileSync(values["apply-plan"], "utf8")) as PlanFile;
      if (plan.kind !== "challenge-plan" || plan.generator !== GENERATOR || plan.v !== PLAN_VERSION) throw new Error(`not a current ${GENERATOR} plan file; re-run the dry run`);
      if (plan.schema !== schema) throw new Error(`plan is for schema ${plan.schema}, not ${schema}`);
      const days = plan.rows.map((r) => r.day);
      console.log(
        `Plan of ${days.length} day(s) ${days[0]}..${days.at(-1)}, made ${plan.createdAt} (git ${plan.gitSha}); ` +
          `frozen through ${frozenThrough} now (incl. the ${APPLY_FREEZE_MARGIN_MS / 60_000} min write margin).`,
      );
      refuseFrozen(days, now, allowFrozen, "checked at start");
      const pool = createPool(2);
      try {
        const failures = revalidate(plan, prepareContext(await readSnapshot(pool, schema, now)).ctx);
        if (failures.length) throw new Error(`refused: ${failures.length} planned target(s) fail C1/C2/C4/C5/C5b/C8 now; nothing written. Re-run the dry run.\n  ${failures.join("\n  ")}`);
        const { deleted, inserted } = await applyPlan(pool, schema, plan, { reason, allowFrozen });
        console.log(`Applied: deleted ${fmt(deleted)} generated day(s), inserted ${fmt(inserted)} (one transaction; reason ${reason}).`);
        console.log(`Next: npm run db:check-challenges -- --days=${Math.max(9, daysBetween(utcDay(now), days.at(-1)!) + 1)}`);
      } finally {
        await pool.end();
      }
      return;
    }

    const replace = values["replace-generated"] ?? false;
    const missingOnly = values["missing-only"] ?? (!replace && !values["dry-run"] && !values["plan-out"]);
    const mode = missingOnly ? "missing" : "replace";
    const dryRun = (values["dry-run"] ?? false) || (!replace && !missingOnly);

    const pool = createPool(2);
    try {
      const snap = await readSnapshot(pool, schema, now);
      const t0 = performance.now();
      const prep = prepare(snap);
      console.log(`Schema "${snap.schema}": ${fmt(snap.elements.length)} active elements, ${fmt(snap.allRecipes.length)} active recipes.\n`);
      printPools(prep);

      const days = resolveDays(values, snap.stored, mode, now);
      if (days.length === 0) {
        console.log(`\nNothing to plan (${mode === "missing" ? "no missing days in range" : "empty range"}).`);
        return;
      }
      const frozenDays = days.filter((d) => d <= frozenThrough);
      console.log(
        `\nPlanning ${fmt(days.length)} day(s) ${days[0]}..${days.at(-1)} (${mode === "missing" ? "missing days only" : "re-pick generated + fill missing"}); ` +
          `frozen through ${frozenThrough} now; the first day freezes at ${repickDeadline(days[0]!).toISOString().slice(0, 16).replace("T", " ")} UTC.`,
      );
      if (frozenDays.length && mode === "replace") {
        if (dryRun) console.warn(`WARNING: ${frozenDays.length} planned day(s) are already frozen (${frozenDays.slice(0, 5).join(", ")}): an apply would refuse them.`);
        else refuseFrozen(days, now, allowFrozen, "checked at start");
      }
      const plan = makePlan(snap, prep, days, now);
      console.log(`Planned in ${Math.round(performance.now() - t0)} ms (git ${plan.gitSha}).`);
      printPlan(plan, prep, show);
      if (values["plan-out"]) {
        fs.writeFileSync(values["plan-out"], JSON.stringify(plan, null, 1));
        console.log(`\nWrote the plan to ${values["plan-out"]} (${plan.rows.length} rows). Apply with: npm run db:challenges -- --apply-plan=${values["plan-out"]} --reason=<code>`);
      }
      if (dryRun) {
        console.log("\nDry run: nothing written.");
        return;
      }

      if (mode === "missing") {
        const inserted = await insertRows(pool, schema, plan.rows, "nothing");
        console.log(`\nInserted ${fmt(inserted)} missing challenge day(s) into ${schema}.challenges (existing days untouched).`);
        return;
      }
      const reason = values.reason ?? "replace-generated";
      const done = await completionsOn(pool, schema, days);
      if (done.size) throw new Error(`refused: challenge completions exist on planned day(s) ${[...done.keys()].sort().join(", ")}`);
      const { deleted, inserted } = await applyPlan(pool, schema, plan, { reason, allowFrozen });
      console.log(`\nReplaced: deleted ${fmt(deleted)} generated day(s) and inserted ${fmt(inserted)} into ${schema}.challenges (one transaction; reason ${reason}).`);
    } finally {
      await pool.end();
    }
  });
}
