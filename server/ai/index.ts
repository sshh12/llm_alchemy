// Entry points used by game code; picks the live or mock backend from AI_MODE.
import type { SortSpec } from "../../src/shared/api.ts";
import { env } from "../env.ts";
import type { AvoidResult, ElementProposal, GeneratedImage } from "./common.ts";
import { generate } from "./image.ts";
import { engineId, jevScore, type ScoreItem, type ScoreOpts, type ScoreOutcome } from "./jev.ts";
import { combine, type CombineEvent, type CombineRun } from "./llm.ts";
import { MOCK_SORT_ENGINE, mockCombine, mockImage, mockScore } from "./mock.ts";

export { AiUnavailable, Blocked, Fizzled } from "./common.ts";
export type { AvoidResult, ElementProposal, GeneratedImage } from "./common.ts";
export type { ScoreItem, ScoreOpts, ScoreOutcome } from "./jev.ts";
export { DEADLINE_MS } from "./llm.ts";
export type { CombineRun } from "./llm.ts";

/**
 * `report` hears the live model's hedges, third calls, retries, corrective retries, late and
 * uncached answers (CombineEvent in ./llm.ts); the mock has none. `run`
 * carries one combine's deadline and answer into a second ask (CombineRun); the mock ignores it
 * and `avoid`, so it gives the same answer again.
 */
export async function proposeElement(
  ingredientNames: string[],
  safetyIdentifier: string,
  avoid: AvoidResult[] = [],
  report?: (event: CombineEvent) => void,
  run?: CombineRun,
): Promise<ElementProposal> {
  return env.aiMode === "mock" ? mockCombine(ingredientNames) : combine(ingredientNames, safetyIdentifier, avoid, report, run);
}

/**
 * `hint`: the element's art hint (or description) to disambiguate the subject. `notable`: a proper
 * noun, drawn as the famous thing; everything else is drawn as the everyday thing it names.
 */
export async function paintElement(name: string, hint: string | null, notable: boolean, safetyIdentifier: string): Promise<GeneratedImage> {
  return env.aiMode === "mock" ? mockImage(name) : generate(name, hint, notable, safetyIdentifier);
}

/**
 * Custom-sort scores for owned elements. This branch is the only thing keeping e2e (which runs
 * netlify dev with the repo's .env, real TYPESAFE_API_KEY included) off the live Jev API.
 */
export async function scoreElements(spec: SortSpec, items: readonly ScoreItem[], opts: ScoreOpts): Promise<ScoreOutcome> {
  return env.aiMode === "mock" ? mockScore(spec, items, opts) : jevScore(spec, items, opts);
}

/** The engine a sort would report right now (for responses that scored nothing). */
export const sortEngineId = (): string => (env.aiMode === "mock" ? MOCK_SORT_ENGINE : engineId());
