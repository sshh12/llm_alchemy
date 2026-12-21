// POST /api/combine: ownership-checked combination. Known recipes answer from the DB;
// unknown ones (or legacy recipes whose result was quarantined) ask the LLM, then store
// the element + recipe + discovery atomically. With an active custom sort, a new discovery is
// also scored for it (best-effort, capped at SORT_PIGGYBACK_MS) so the client needs no extra call.
// The "never empty-handed" experiment (neverEmpty; its switch is in ./arm.ts) asks the model a
// second time when a never-tried mix answers with something the player already owns.
// Names a teacher would object to (NAME_DENY, src/shared/schoolSafety.ts) are never given: the
// model's answer is refused like any invalid answer, a recipe that makes one is asked again as a
// recipe with a quarantined result is, and such an element in the player's library cannot be used.
import type { Context } from "@netlify/functions";
import type pg from "pg";
import { z } from "zod";
import {
  MAX_INGREDIENTS,
  MIN_INGREDIENTS,
  type CombineResponse,
  type SortScore,
  type SortSpec,
} from "../../src/shared/api.ts";
import { isNameDenied } from "../../src/shared/schoolSafety.ts";
import { questionsPer } from "../../src/shared/sortSpec.ts";
import { q, q1, t, withTx, type Queryable } from "../db.ts";
import {
  AiUnavailable,
  DEADLINE_MS,
  Fizzled,
  NAME_DENIED,
  proposeElement,
  scoreElements,
  type AvoidResult,
  type CombineReport,
  type CombineRun,
  type ElementProposal,
} from "../ai/index.ts";
import { ALREADY_OWNED } from "../ai/prompts.ts";
import { safetyId } from "../crypto.ts";
import { BODY_LIMIT_DEFAULT, checkCsrf, clientIp, errors, ipHash, json, readJson } from "../http.ts";
import { BUDGETS, LIMITS, bumpStat, enforce, hit, statKey } from "../ratelimit.ts";
import { playerForClaims, sessionClaims } from "../session.ts";
import { AVOID_DRAW, NEVER_EMPTY, armOf, drawArm, type Arm } from "./arm.ts";
import { completeTiers, isTodayTarget, resolveDay, type TierCompletions } from "./challenges.ts";
import { ELEMENT_COLS, isElementId, sortIds, toElementDTO, type ElementRow, STEPS_MAX } from "./dto.ts";
import { noteMade } from "./made.ts";
import { countActivity } from "./players.ts";
import { SortSpecSchema } from "./sortSpec.ts";

export const CombineSchema = z.object({
  ids: z.array(z.string().refine(isElementId, "invalid element id")).min(MIN_INGREDIENTS).max(MAX_INGREDIENTS),
  clientDate: z.string().max(32),
  // An invalid spec is dropped rather than rejected: a combine must never fail because of sorting.
  sort: SortSpecSchema.optional().catch(undefined),
});

/** Most a combine waits for its custom-sort score; past it the client asks /api/sort instead. */
const SORT_PIGGYBACK_MS = 800;

/**
 * Score one new discovery for the player's active custom sort, or undefined (budget exhausted,
 * provider error, too slow). Never throws and never takes longer than SORT_PIGGYBACK_MS, even
 * with a scorer that ignores its deadline (the mock's "mock slow" hook) or a slow counter write.
 * Charges only BUDGETS.jev: the combine limits already cap how often this runs.
 *
 * The budget is charged first and Jev is called only once it passes (and only inside the cap): a
 * billed call must never start when JEV_DAILY_CAP is spent or the counter write failed, since a
 * scripted client could otherwise keep spending past the cap through cheap known-recipe
 * discoveries. It costs one small upsert, which runs alongside the challenge check anyway.
 */
export async function scoreDiscovery(spec: SortSpec, el: { id: string; name: string }): Promise<SortScore | undefined> {
  const id = String(el.id);
  const started = Date.now();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve("timeout");
    }, SORT_PIGGYBACK_MS);
  });
  const work = async (): Promise<SortScore | undefined> => {
    const budget = await hit([{ limit: BUDGETS.jev, subject: "all", cost: questionsPer(spec) }]);
    if (!budget.ok || timedOut) return undefined; // never start a billed call whose answer can't be used
    const left = Math.max(0, SORT_PIGGYBACK_MS - (Date.now() - started));
    const out = await scoreElements(spec, [{ id, name: el.name }], { deadlineMs: left, retries: 0, split: false });
    return out.scored.get(id);
  };
  try {
    const r = await Promise.race([work(), cap]);
    if (r === "timeout") {
      console.warn("[combine] sort score skipped", "timeout");
      return undefined;
    }
    return r;
  } catch (e) {
    console.warn("[combine] sort score skipped", e instanceof Error ? e.message : typeof e);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

interface ResultRow extends ElementRow {
  discovered_by: string | null;
}

interface RecipeRow {
  recipe_id: string;
  recipe_status: string;
  protected: boolean;
  /** Result element; null if the row points at a missing element. */
  result: ResultRow | null;
}

const RESULT_COLS = `${ELEMENT_COLS}, e.discovered_by`;

async function findRecipe(key: string[], client?: Queryable): Promise<RecipeRow | undefined> {
  const row = await q1<ResultRow & { recipe_id: string; recipe_status: string; protected: boolean }>(
    `SELECT r.id AS recipe_id, r.status AS recipe_status, r.protected, ${RESULT_COLS}
       FROM ${t("recipes")} r
       LEFT JOIN ${t("elements")} e ON e.id = r.result_id
      WHERE r.ingredient_ids = $1::INT8[]`,
    [key],
    client,
  );
  if (!row) return undefined;
  const { recipe_id, recipe_status, protected: isProtected, ...element } = row;
  return { recipe_id, recipe_status, protected: isProtected, result: element.id ? element : null };
}

/**
 * A recipe can be served as-is only if it and its result are active and the result's name is not
 * on NAME_DENY. Otherwise it is re-rolled like a recipe whose result was quarantined (the heal in
 * storeInvention), unless it is protected. The element itself is untouched.
 */
const usable = (r: RecipeRow): r is RecipeRow & { result: ResultRow } =>
  r.recipe_status === "active" && r.result?.status === "active" && !isNameDenied(r.result.name);

/**
 * The player's active elements among `ids`. One whose name is on NAME_DENY is left out, so it is
 * "not owned" here as it is missing from the library (only a tab opened before the list changed
 * can still send it).
 */
async function ownedIngredients(playerId: string, ids: string[]): Promise<ElementRow[]> {
  const rows = await q<ElementRow>(
    `SELECT ${ELEMENT_COLS}
       FROM ${t("discoveries")} d
       JOIN ${t("elements")} e ON e.id = d.element_id
      WHERE d.player_id = $1 AND d.element_id = ANY($2::INT8[]) AND e.status = 'active'`,
    [playerId, ids],
  );
  return rows.filter((e) => !isNameDenied(e.name));
}

/**
 * Depth/steps a result reached through this recipe: depth = 1 + max ingredient depth,
 * steps = 1 + Σ steps of the distinct ingredients, at most STEPS_MAX. Unknown if any ingredient
 * is unknown or stored negative (corrupt).
 */
export function candidateCost(ingredients: readonly Pick<ElementRow, "id" | "depth" | "steps">[]): {
  depth: number | null;
  steps: number | null;
} {
  const distinct = [...new Map(ingredients.map((e) => [e.id, e])).values()];
  const depths = distinct.map((e) => e.depth);
  const steps = distinct.map((e) => e.steps);
  return {
    depth: depths.every((d) => d != null && d >= 0) ? Math.min(STEPS_MAX, 1 + Math.max(...(depths as number[]))) : null,
    // A negative stored value is corrupt (3,654 found on 2026-12-07), so it counts as unknown.
    steps: steps.every((s) => s != null && s >= 0) ? Math.min(STEPS_MAX, 1 + (steps as number[]).reduce((a, b) => a + b, 0)) : null,
  };
}

async function addDiscovery(playerId: string, elementId: string, recipeId: string, client?: Queryable): Promise<Date | null> {
  const row = await q1<{ discovered_at: Date }>(
    `INSERT INTO ${t("discoveries")} (player_id, element_id, source, recipe_id) VALUES ($1, $2, 'combine', $3)
     ON CONFLICT (player_id, element_id) DO NOTHING
     RETURNING discovered_at`,
    [playerId, elementId, recipeId],
    client,
  );
  return row?.discovered_at ?? null;
}

interface Outcome {
  result: ResultRow;
  recipeNew: boolean;
  firstEver: boolean;
  /** Set when the result was added to the player's library by this request. */
  discoveredAt: Date | null;
}

/** A concurrent request wrote the same recipe or element name; re-run the transaction. */
class Raced extends Error {
  override name = "Raced";
  constructor() {
    super("another request stored this recipe first");
  }
}

/**
 * Reactivate an element that a purge quarantined only because it became unreachable from the
 * starters (quarantine_reason 'orphaned', scripts/purge-elements.ts). Any other quarantined row
 * (legacy spam, review-purged junk) is left alone and undefined is returned.
 */
async function reviveOrphan(c: Queryable, id: string): Promise<ResultRow | undefined> {
  try {
    return await q1<ResultRow>(
      `UPDATE ${t("elements")} AS e SET status = 'active', quarantine_reason = NULL, purge_run = NULL
        WHERE e.id = $1 AND e.status = 'quarantined' AND e.quarantine_reason = 'orphaned'
        RETURNING ${RESULT_COLS}`,
      [id],
      c,
    );
  } catch (e) {
    // undefined_column: migration 0004 is not applied yet, so nothing can be orphaned.
    if ((e as { code?: string }).code === "42703") return undefined;
    throw e;
  }
}

/**
 * Lower an existing element's depth/steps to this recipe's cost. It is bookkeeping, so it never
 * fails the combine: it runs in a savepoint, and an error (other than a transaction retry) is
 * logged with the values and skipped. On 2026-12-07 this write failed thousands of combines with
 * "integer out of range for type int4" (steps is INT4; see STEPS_MAX). The parameters are cast to
 * INT8, never INT4: CockroachDB can silently wrap an out-of-range value cast to INT4 (2,218,275,875
 * became -2,076,691,421, the source of the corrupt negative steps), while an INT8 value too big for
 * the column fails the write, which the savepoint then skips.
 */
async function lowerCost(
  c: pg.PoolClient,
  existing: ResultRow,
  cost: { depth: number | null; steps: number | null },
): Promise<{ depth: number | null; steps: number | null } | undefined> {
  await c.query("SAVEPOINT lower_cost");
  try {
    const lowered = await q1<{ depth: number | null; steps: number | null }>(
      `UPDATE ${t("elements")}
          SET depth = CASE WHEN $2::INT8 IS NOT NULL AND (depth IS NULL OR depth > $2::INT8) THEN $2::INT8 ELSE depth END,
              steps = CASE WHEN $3::INT8 IS NOT NULL AND (steps IS NULL OR steps > $3::INT8) THEN $3::INT8 ELSE steps END
        WHERE id = $1
          AND (($2::INT8 IS NOT NULL AND (depth IS NULL OR depth > $2::INT8))
            OR ($3::INT8 IS NOT NULL AND (steps IS NULL OR steps > $3::INT8)))
        RETURNING depth, steps`,
      [existing.id, cost.depth, cost.steps],
      c,
    );
    await c.query("RELEASE SAVEPOINT lower_cost");
    return lowered;
  } catch (e) {
    if ((e as { code?: string }).code === "40001") throw e;
    console.warn(
      `[combine] lower skipped for ${existing.id} (depth ${existing.depth} -> ${cost.depth}, steps ${existing.steps} -> ${cost.steps}): ${(e as Error).message}`,
    );
    await c.query("ROLLBACK TO SAVEPOINT lower_cost");
    return undefined;
  }
}

/** Resolve the proposal to an element row: exact name, then a near-identical (folded) name, else insert. */
export async function resolveElement(
  c: pg.PoolClient,
  proposal: ElementProposal,
  cost: { depth: number | null; steps: number | null },
  playerId: string,
): Promise<{ element: ResultRow; inserted: boolean }> {
  const byKey = await q1<ResultRow>(`SELECT ${RESULT_COLS} FROM ${t("elements")} e WHERE e.name_key = $1`, [proposal.key], c);
  // Quarantined names (legacy spam / blocklisted / purged junk) are never resurrected; only
  // elements a purge orphaned come back when the model names them again.
  const revived = byKey && byKey.status !== "active" ? await reviveOrphan(c, byKey.id) : undefined;
  if (byKey && byKey.status !== "active" && !revived) throw new Fizzled(`"${proposal.name}" is quarantined`);
  const existing =
    revived ??
    byKey ??
    (await q1<ResultRow>(
      `SELECT ${RESULT_COLS} FROM ${t("elements")} e WHERE e.fold_key = $1 AND e.status = 'active' ORDER BY e.id LIMIT 1`,
      [proposal.foldKey],
      c,
    ));
  if (existing) {
    // A new recipe may be a shorter path: only ever lower depth/steps. Most answers lower nothing,
    // so the write is skipped unless this recipe is shorter.
    const lowerDepth = cost.depth != null && (existing.depth == null || existing.depth > cost.depth);
    const lowerSteps = cost.steps != null && (existing.steps == null || existing.steps > cost.steps);
    const lowered = lowerDepth || lowerSteps ? await lowerCost(c, existing, cost) : undefined;
    return { element: lowered ? { ...existing, ...lowered } : existing, inserted: false };
  }
  const inserted = await q1<ResultRow>(
    `INSERT INTO ${t("elements")} AS e
       (name, name_key, fold_key, emoji, description, notable, art_hint, depth, steps, discovered_by, source, enriched_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'llm', now())
     ON CONFLICT (name_key) DO NOTHING
     RETURNING ${RESULT_COLS}`,
    [
      proposal.name,
      proposal.key,
      proposal.foldKey,
      proposal.emoji,
      proposal.description,
      proposal.notable,
      proposal.artHint,
      cost.depth,
      cost.steps,
      playerId,
    ],
    c,
  );
  if (!inserted) throw new Raced();
  return { element: inserted, inserted: true };
}

/** Store a freshly invented recipe (or heal a quarantined one) plus the discovery, atomically. */
async function storeInvention(
  playerId: string,
  key: string[],
  proposal: ElementProposal,
  cost: { depth: number | null; steps: number | null },
): Promise<Outcome> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await withTx(async (c): Promise<Outcome> => {
        // Another request may have created or healed this recipe while we waited for the model.
        const current = await findRecipe(key, c);
        if (current && usable(current)) {
          const discoveredAt = await addDiscovery(playerId, current.result.id, current.recipe_id, c);
          return { result: current.result, recipeNew: false, firstEver: false, discoveredAt };
        }
        const { element, inserted } = await resolveElement(c, proposal, cost, playerId);
        const recipe = current
          ? await q1<{ id: string }>(
              `UPDATE ${t("recipes")} SET result_id = $2, status = 'active', source = 'llm', created_by = $3
                WHERE id = $1 AND NOT protected RETURNING id`,
              [current.recipe_id, element.id, playerId],
              c,
            )
          : await q1<{ id: string }>(
              `INSERT INTO ${t("recipes")} (ingredient_ids, result_id, arity, status, source, created_by)
               VALUES ($1::INT8[], $2, $3, 'active', 'llm', $4)
               ON CONFLICT (ingredient_ids) DO NOTHING RETURNING id`,
              [key, element.id, key.length, playerId],
              c,
            );
        if (!recipe) throw new Raced();
        const discoveredAt = await addDiscovery(playerId, element.id, recipe.id, c);
        return { result: element, recipeNew: true, firstEver: inserted, discoveredAt };
      });
    } catch (e) {
      if (e instanceof Raced && attempt < 2) continue;
      throw e;
    }
  }
}

/**
 * Smaller combinations inside this one: for A+B the self-pairs A+A and B+B; for 3–4
 * ingredients every sub-multiset of size 2..n-1. Each is a numerically sorted recipe key.
 */
export function subRecipeKeys(key: string[]): string[][] {
  const out = new Map<string, string[]>();
  if (key.length === 2 && key[0] !== key[1]) {
    for (const id of key) out.set(`${id},${id}`, [id, id]);
  }
  if (key.length >= 3) {
    for (let mask = 1; mask < (1 << key.length) - 1; mask++) {
      const sub = key.filter((_, i) => mask & (1 << i));
      if (sub.length >= 2) out.set(sub.join(","), sub);
    }
  }
  return [...out.values()];
}

/**
 * Results that smaller combinations already make: the model must not answer with those.
 * Best-effort (it only improves answer quality), so a failure never blocks the combine.
 */
async function resultsToAvoid(key: string[], owned: ElementRow[]): Promise<AvoidResult[]> {
  const subs = subRecipeKeys(key);
  if (subs.length === 0) return [];
  try {
    // CockroachDB rejects `array IN (array, ...)` (and rewrites OR'd array equalities into it),
    // so look each key up separately; every branch is a unique-index point lookup.
    const rows = await q<{ ingredient_ids: string[]; name_key: string; name: string }>(
      subs
        .map(
          (_, i) => `(SELECT r.ingredient_ids, e.name_key, e.name
               FROM ${t("recipes")} r JOIN ${t("elements")} e ON e.id = r.result_id
              WHERE r.ingredient_ids = $${i + 1}::INT8[] AND r.status = 'active')`,
        )
        .join(" UNION ALL "),
      subs,
    );
    const nameOf = (id: string) => owned.find((e) => e.id === String(id))?.name ?? "those ingredients";
    return rows.map((r) => ({
      key: r.name_key,
      because: `that is what ${r.ingredient_ids.map(nameOf).join(" + ")} already makes`,
      name: r.name,
    }));
  } catch (e) {
    console.warn("[combine] avoid lookup failed", (e as Error).message);
    return [];
  }
}

/**
 * Stable name for why a combine fizzled, for the daily "fizzle:<reason>" stats (Fizzled.reason is
 * free text written as feedback for the model's corrective retry, server/ai/llm.ts):
 *   quarantined_collision  the model named a quarantined element (resolveElement; no retry)
 *   denied                 the answer and its corrective retry were names on NAME_DENY
 *   subset_collision       the answer is what a smaller combination of these already makes
 *   truncation / refusal   the answer was cut off (max_output_tokens) / stopped by a filter
 *   empty                  a completed answer with no text
 *   not_json               the answer was not the JSON object the schema asks for
 *   validation             any other game rule (name rules, ingredient echoes, starters)
 *   mock                   the mock AI's "Mock Fizzle" hook (local dev, e2e)
 * protected_unusable is counted where a protected recipe's result is unusable (combineElements),
 * a result whose name is on NAME_DENY among them.
 */
export function fizzleKind(reason: string): string {
  if (/ is quarantined$/.test(reason)) return "quarantined_collision";
  if (reason.includes(NAME_DENIED)) return "denied";
  if (reason.includes("already makes")) return "subset_collision";
  if (reason.startsWith("the answer was incomplete")) return /max_output_tokens/.test(reason) ? "truncation" : "refusal";
  if (reason === "the answer was empty") return "empty";
  if (reason.startsWith("the answer was not a JSON object")) return "not_json";
  if (reason === "mock fizzle hook") return "mock";
  return "validation";
}

/** Never empty-handed: no second ask with less than this left of the model deadline. */
const REASK_MIN_MS = 3_500;
/**
 * Never empty-handed: no second ask when the first answer took longer than this. It was the model
 * call's hedge delay (HEDGE_AFTER_MS, server/ai/llm.ts) when the experiment started (2026-12-07).
 * That delay has changed since; this stays fixed while the experiment runs, so that what the
 * treatment arm gets does not change under it.
 */
const REASK_MAX_FIRST_MS = 3_000;

/**
 * The most rescue calls to the fallback model that a UTC day may start: the daily stats
 * "llm:hedged" and "llm:retried" together, which count one such call each. At about $0.0005 a
 * call that is about $6 on the worst day. The OpenAI budget pays for them: the image cap counts
 * each as five model calls (server/ratelimit.ts imageCapToday, FALLBACK_CALL_WEIGHT), so what a
 * day spends here is taken out of the art budget of the 7 days after it. With 12,000 of them on
 * a day of 70,000 calls that cap is about 660 images, still above the floor of 500. Past the
 * ceiling a slow or failed call waits for the main model alone, as it did before the fallback
 * existed. The stats are bumped after each combine, so the ceiling can be passed by the calls in
 * flight when it is reached: a few dozen at most.
 *
 * It was 6,000 (about $3, outside the budget arithmetic) through 2026-12-17, a day when the main
 * model was slow all morning and 6,000 was too low: of 57,932 first asks 8,262 had their first
 * answer later than 5 s, the fallback call started 6,000 times and won 4,994 of them (83%), the
 * ceiling was reached at about 18:00 UTC and 655 combines then timed out (373 of them in the
 * 18:00 UTC hour); 1.3% of the day's calls failed. The fallback worked and its ceiling was what
 * ran out.
 */
export const FALLBACK_DAILY_MAX = 12_000;

/**
 * The gate of the model call's fallback (proposeElement's `mayFallback`): whether today's (UTC)
 * "llm:hedged" and "llm:retried" together are still under FALLBACK_DAILY_MAX. The model call asks
 * only when a fallback call is about to start, so this is one read of the counters table for
 * each of those and none for a combine that answers in time. Never throws: a failed read logs a
 * warning and allows the call (the child comes first), and the model call also takes no answer
 * within 300 ms as yes.
 */
async function fallbackUnderMax(): Promise<boolean> {
  try {
    const now = Date.now();
    const keys = [statKey("llm:hedged", now), statKey("llm:retried", now)];
    const rows = await q<{ count: string }>(`SELECT count FROM ${t("counters")} WHERE key = ANY($1::STRING[])`, [keys]);
    return rows.reduce((used, r) => used + Number(r.count), 0) < FALLBACK_DAILY_MAX;
  } catch (e) {
    console.warn("[combine] fallback ceiling read failed", e instanceof Error ? e.message : typeof e);
    return true;
  }
}

/** Where a proposal would land for a player (standing), with the element's id when it exists. */
interface Standing {
  where: "new" | "lacked" | "owned" | "quarantined";
  id?: string;
}

/**
 * Where a proposal would land for this player, found the way resolveElement finds it (the exact
 * name, else the lowest active element with the folded name): "new" when no such element exists
 * yet, "lacked" or "owned" for an active element, "quarantined" for a name that is not active
 * (the store refuses it, or revives an orphan). Read-only.
 */
async function standing(playerId: string, proposal: ElementProposal): Promise<Standing> {
  const found = (via: string, where: string) =>
    `(SELECT '${via}' AS via, e.id, e.status, d.element_id IS NOT NULL AS owned
        FROM ${t("elements")} e LEFT JOIN ${t("discoveries")} d ON d.player_id = $1 AND d.element_id = e.id
       WHERE ${where})`;
  // Two index lookups in one round trip.
  const rows = await q<{ via: string; id: string; status: string; owned: boolean }>(
    `${found("name", "e.name_key = $2")} UNION ALL ${found("fold", "e.fold_key = $3 AND e.status = 'active' ORDER BY e.id LIMIT 1")}`,
    [playerId, proposal.key, proposal.foldKey],
  );
  const row = rows.find((r) => r.via === "name") ?? rows[0];
  if (!row) return { where: "new" };
  return { where: row.status !== "active" ? "quarantined" : row.owned ? "owned" : "lacked", id: String(row.id) };
}

/**
 * Never empty-handed (NEVER_EMPTY, ./arm.ts), for a treatment-arm player's never-tried mix: when
 * the model's answer is an element the player already owns, ask once more with that answer on the
 * avoid list (as ALREADY_OWNED, which has its own retry wording), and use the second answer if the
 * player does not own it (an element they lack, or a brand-new one). Otherwise the first answer
 * stands, exactly as without the experiment:
 *   - it is a current challenge target: making a target completes its tier even for a player who
 *     owns it (completeTiers), so it is never replaced, and nothing is counted;
 *   - it took longer than REASK_MAX_FIRST_MS, or less than REASK_MIN_MS is left of the one
 *     deadline both asks share (`run`): with a slow provider a second ask could hold the player
 *     to the deadline for an answer they would have had already;
 *   - the second answer is owned too, quarantined, invalid or failed.
 * Never throws and never asks a third time.
 *
 * Daily stats pushed onto `stats`: "neh:reask" (a second ask was made), then "neh:converted" (its
 * answer is used; with "neh:new" when that answer is a brand-new element, a world-first that
 * draws on the art budget) or "neh:kept" (the first answer stands). "neh:kept" is also counted
 * when no second ask was made for lack of time, so owned first answers other than a current
 * challenge target = converted + kept. The second ask charges no limit or budget and reports
 * nothing to the llm:* stats. A fallback call of its own passes the same gate as the first ask's
 * (fallbackUnderMax), but is not in the two stats that gate reads. Each second ask logs a line
 * with both names, for a review of the naming.
 */
async function neverEmpty(
  playerId: string,
  names: string[],
  avoid: AvoidResult[],
  first: ElementProposal,
  run: CombineRun,
  stats: string[],
): Promise<ElementProposal> {
  const answeredIn = Date.now() - run.started; // the first ask alone, before the lookups below
  try {
    const at = await standing(playerId, first);
    if (at.where !== "owned") return first;
    // isTodayTarget covers every day that is "today" somewhere, the player's own day among them
    // (cached challenge rows). A failed lookup keeps the first answer too.
    if (at.id !== undefined && (await isTodayTarget(at.id))) return first;
  } catch (e) {
    console.warn("[combine] reask lookup failed", e instanceof Error ? e.message : typeof e);
    return first;
  }
  if (answeredIn > REASK_MAX_FIRST_MS || DEADLINE_MS - (Date.now() - run.started) < REASK_MIN_MS) {
    stats.push("neh:kept");
    return first;
  }
  stats.push("neh:reask");
  let second: ElementProposal | undefined;
  let where: Standing["where"] | undefined;
  let kept: string | undefined;
  try {
    second = await proposeElement(names, safetyId(playerId), [...avoid, { key: first.key, because: ALREADY_OWNED }], undefined, run, fallbackUnderMax);
    ({ where } = await standing(playerId, second));
    if (where === "owned" || where === "quarantined") kept = where;
  } catch (e) {
    kept = e instanceof Fizzled ? `fizzled: ${e.reason}` : e instanceof AiUnavailable ? `failed: ${e.kind}` : `failed: ${e instanceof Error ? e.message : typeof e}`;
  }
  const used = second !== undefined && kept === undefined ? second : first;
  stats.push(used === first ? "neh:kept" : "neh:converted");
  if (used !== first && where === "new") stats.push("neh:new");
  console.info("[combine] reask", `${names.join(" + ")}: ${first.name} -> ${second?.name ?? "nothing"}, ${kept === undefined ? "converted" : `kept (${kept})`}`);
  return used;
}

/**
 * The avoid-list draw's arm for one model call (AVOID_DRAW in ./arm.ts): drawn afresh for each
 * call whose avoid list is not empty, undefined when it is empty or the draw is off.
 */
export function avoidArm(avoid: AvoidResult[], random: () => number = Math.random): Arm | undefined {
  return AVOID_DRAW.enabled && avoid.length > 0 ? drawArm(AVOID_DRAW.share, random) : undefined;
}

/**
 * Ask the model what a new combination makes and store the answer. Daily stats, besides
 * "fizzle:<reason>": "llm:hedged", "llm:hedge_won", "llm:retried", "llm:late" and "llm:corrected"
 * (what the model call reported, server/ai/llm.ts CombineEvent), "llm:corrected:<kind>" with
 * each "llm:corrected" (the rule the corrected answer broke, CorrectionKind in
 * server/ai/common.ts, so the kinds add up to "llm:corrected") and "llm:fail:<kind>"
 * (AiFailureKind) when it gave no usable answer in time. The avoid-list draw (avoidArm) adds,
 * for a call with an avoid list, "llm:avoid:first:<arm>", and with it
 * "llm:avoid:corrected:<arm>" when the first answer got a corrective retry and
 * "llm:avoid:fizzle:<arm>" when the combine fizzled; a new recipe from such a call logs one
 * "[combine] avoid-draw arm=<arm>" line with the ingredient names and the result's name. An
 * ordinary fast answer counts nothing else: budget.llm counts the first call of each combination. "llm:hedged" and "llm:retried" each
 * count one more call that it does not, to the fallback model (FALLBACK_MODEL, at several times
 * the price of a main call), and "llm:corrected" one more, to the model that answered the first
 * question (the main model, or the fallback model when that one answered). The model call is
 * handed the gate fallbackUnderMax, so a day starts at most FALLBACK_DAILY_MAX of the calls that
 * "llm:hedged" and "llm:retried" count (and a few dozen in flight).
 * `reask`: the answer goes through neverEmpty first (its "neh:*" stats are counted here too).
 */
async function invent(playerId: string, ip: string, key: string[], owned: ElementRow[], reask: boolean): Promise<Outcome> {
  await enforce([
    { limit: LIMITS.llmPlayer, subject: playerId },
    { limit: LIMITS.llmPlayerHour, subject: playerId },
    { limit: LIMITS.llmPlayerDay, subject: playerId },
    { limit: LIMITS.llmIpHour, subject: ip },
    { limit: LIMITS.llmIpDay, subject: ip },
    { limit: BUDGETS.llm, subject: "all" },
  ]);
  // Names in recipe-key order (with duplicates) so the prompt is stable for a given multiset.
  const names = key.map((id) => owned.find((e) => e.id === id)!.name);
  const stats: string[] = [];
  /** Bump the stats gathered so far (and `more`), each once; bumpStat never throws. */
  const count = (...more: string[]) => Promise.all([...stats.splice(0), ...more].map((name) => bumpStat(name)));
  let arm: Arm | undefined;
  try {
    const avoid = await resultsToAvoid(key, owned);
    arm = avoidArm(avoid);
    if (arm) stats.push(`llm:avoid:first:${arm}`);
    const report: CombineReport = (event, kind) => {
      stats.push(`llm:${event}`);
      if (event === "corrected") {
        if (kind) stats.push(`llm:corrected:${kind}`);
        if (arm) stats.push(`llm:avoid:corrected:${arm}`);
      }
    };
    const run: CombineRun = { started: Date.now() };
    const answer = await proposeElement(names, safetyId(playerId), avoid, report, run, fallbackUnderMax, arm === "treatment");
    const proposal = reask ? await neverEmpty(playerId, names, avoid, answer, run, stats) : answer;
    const counted = count(); // alongside the store, so it adds no round trip
    try {
      const outcome = await storeInvention(playerId, key, proposal, candidateCost(owned));
      if (arm && outcome.recipeNew) console.info(`[combine] avoid-draw arm=${arm}`, `${names.join(" + ")} = ${outcome.result.name}`);
      return outcome;
    } finally {
      await counted;
    }
  } catch (e) {
    if (e instanceof Fizzled) {
      console.info("[combine] fizzled", e.reason);
      await count(`fizzle:${fizzleKind(e.reason)}`, ...(arm ? [`llm:avoid:fizzle:${arm}`] : []));
      throw errors.fizzled();
    }
    if (e instanceof AiUnavailable) {
      await count(`llm:fail:${e.kind}`);
      throw errors.aiUnavailable();
    }
    throw e;
  }
}

export async function combineElements(req: Request, context: Context): Promise<Response> {
  checkCsrf(req);
  const body = await readJson(req, CombineSchema, BODY_LIMIT_DEFAULT);
  // The signed cookie already proves the player id, so the revocation check, the limiter
  // and the lookups run concurrently (this is the hot path).
  const claims = sessionClaims(req);
  if (!claims) throw errors.unauthorized();
  const ip = ipHash(clientIp(req, context));
  const key = sortIds(body.ids);
  const distinct = [...new Set(key)];
  const [player, , owned, recipe] = await Promise.all([
    playerForClaims(claims),
    enforce([
      { limit: LIMITS.combinePlayer, subject: claims.p },
      { limit: LIMITS.combinePlayerHour, subject: claims.p },
      { limit: LIMITS.combineIpHour, subject: ip },
    ]),
    ownedIngredients(claims.p, distinct),
    findRecipe(key),
  ]);
  if (!player) throw errors.unauthorized();
  if (owned.length !== distinct.length) throw errors.notOwned();

  let outcome: Outcome;
  if (recipe && usable(recipe)) {
    const discoveredAt = await addDiscovery(player.id, recipe.result.id, recipe.recipe_id);
    outcome = { result: recipe.result, recipeNew: false, firstEver: false, discoveredAt };
  } else if (recipe?.protected) {
    // Protected recipes (challenge paths) are never re-rolled; the backfill keeps their results
    // active. Three of them (old challenge days) make a NAME_DENY name: those mixes make nothing,
    // which is expected and logged as such.
    if (recipe.result && isNameDenied(recipe.result.name)) console.info("[combine] protected recipe makes a denied name", recipe.recipe_id);
    else console.error("[combine] protected recipe has an unusable result", recipe.recipe_id);
    await bumpStat("fizzle:protected_unusable");
    throw errors.fizzled();
  } else {
    // Never empty-handed: the treatment arm, and only a mix with no recipe row at all (a recipe
    // being healed keeps its one ask).
    const reask = NEVER_EMPTY.enabled && !recipe && armOf(player.public_id, NEVER_EMPTY.digit) === "treatment";
    outcome = await invent(player.id, ip, key, owned, reask);
  }

  // The sort score runs alongside the challenge check, so it adds at most SORT_PIGGYBACK_MS.
  const scoring =
    body.sort && outcome.discoveredAt ? scoreDiscovery(body.sort, outcome.result) : Promise.resolve(undefined);
  const day = resolveDay(body.clientDate);
  const [tiers, sortScore] = await Promise.all([
    // The discovery is already stored: a failed completion must not turn it into an error (the
    // tier completes on the next make). Nothing is known to be done then, so `done` is empty too.
    completeTiers(player.id, day, outcome.result.id).catch((e: unknown): TierCompletions => {
      console.error(`[combine] challenge completion failed: ${(e as Error).message}`);
      return { completed: [], done: [] };
    }),
    scoring,
    countActivity(player.id, "combines", day, undefined, ip),
  ]);
  // "Others made yours" (./made.ts): someone else's world first joined this library. After the
  // response where the platform allows it; never throws.
  if (outcome.discoveredAt) {
    const counted = noteMade(player.id, outcome.result.id, outcome.result.discovered_by);
    if (typeof context?.waitUntil === "function") context.waitUntil(counted);
  }
  const result = toElementDTO(outcome.result);
  const response: CombineResponse = {
    result,
    newForPlayer: outcome.discoveredAt != null,
    firstEver: outcome.firstEver,
    recipeNew: outcome.recipeNew,
    completed: tiers.completed,
    done: tiers.done,
    first: outcome.result.discovered_by === player.id,
    ...(outcome.discoveredAt
      ? {
          entry: {
            ...result,
            discoveredAt: outcome.discoveredAt.toISOString(),
            first: outcome.result.discovered_by === player.id,
          },
        }
      : {}),
    ...(sortScore ? { sortScore } : {}),
  };
  return json(response);
}
