// Load the active element/recipe world that the challenge pools are built from
// (shared by scripts/generate-challenges.ts, scripts/check-challenges.ts,
// scripts/classify-recognizable.ts and scripts/build-pages.ts).
// Needs migration 0003 (elements.recognizable).
import type pg from "pg";
import type { PoolElement } from "./challenges.ts";
import { computeDepthSteps, type GraphRecipe } from "./graph.ts";

export interface WorldElement extends PoolElement {
  steps: number | null;
  imageStatus: string;
  emoji: string | null;
}

export interface LoadedWorld {
  elements: WorldElement[];
  /** Active 2-ingredient recipes. */
  recipes: GraphRecipe[];
  /** Every active recipe (any arity), only with { allRecipes: true }: for fresh steps (withFreshSteps). */
  allRecipes?: GraphRecipe[];
}

/** `db` may be a client inside a (read-only) transaction, so a check sees one snapshot. */
export async function loadWorld(db: pg.Pool | pg.PoolClient, schema: string, opts: { allRecipes?: boolean } = {}): Promise<LoadedWorld> {
  const elements = (
    await db.query<{
      id: string;
      name: string;
      is_starter: boolean;
      steps: number | null;
      image_status: string;
      recognizable: boolean | null;
      emoji: string | null;
    }>(`SELECT id, name, is_starter, steps, image_status, recognizable, emoji FROM ${schema}.elements WHERE status = 'active'`)
  ).rows.map((e) => ({
    id: e.id,
    name: e.name,
    isStarter: e.is_starter,
    steps: e.steps,
    imageStatus: e.image_status,
    recognizable: e.recognizable,
    emoji: e.emoji,
  }));
  const rows = (
    await db.query<{ ingredient_ids: string[]; result_id: string }>(
      `SELECT ingredient_ids, result_id FROM ${schema}.recipes WHERE status = 'active'${opts.allRecipes ? "" : " AND arity = 2"}`,
    )
  ).rows.map((r) => ({ ingredients: r.ingredient_ids, result: r.result_id }));
  const recipes = opts.allRecipes ? rows.filter((r) => r.ingredients.length === 2) : rows;
  return { elements, recipes, ...(opts.allRecipes ? { allRecipes: rows } : {}) };
}

/**
 * Current steps as `npm run db:depth -- --run` would leave them: min(stored, recomputed over the
 * live graph of every arity), so a plan or check never depends on whether db:depth ran first.
 * Unreachable elements keep their stored value. `stale` = elements whose stored steps are higher.
 */
export function withFreshSteps<E extends { id: string; isStarter: boolean; steps: number | null }>(
  elements: readonly E[],
  allRecipes: readonly GraphRecipe[],
): { elements: E[]; stale: number } {
  const active = new Set(elements.map((e) => e.id));
  const live = allRecipes.filter((r) => active.has(r.result) && r.ingredients.every((i) => active.has(i)));
  const { steps } = computeDepthSteps(
    elements.filter((e) => e.isStarter).map((e) => e.id),
    live,
  );
  let stale = 0;
  const out = elements.map((e) => {
    const s = steps.value.get(e.id);
    if (s === undefined) return e;
    const fresh = e.steps === null ? s : Math.min(e.steps, s);
    if (fresh !== e.steps) stale++;
    return fresh === e.steps ? e : { ...e, steps: fresh };
  });
  return { elements: out, stale };
}
