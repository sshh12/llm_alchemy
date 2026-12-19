// Entry points used by game code; picks the live or mock backend from AI_MODE.
import type { SortSpec } from "../../src/shared/api.ts";
import { env } from "../env.ts";
import type { AvoidResult, ElementProposal, GeneratedImage } from "./common.ts";
import { generate } from "./image.ts";
import { engineId, jevScore, type ScoreItem, type ScoreOpts, type ScoreOutcome } from "./jev.ts";
import { combine, type CombineReport, type CombineRun, type FallbackGate } from "./llm.ts";
import { MOCK_SORT_ENGINE, mockCombine, mockImage, mockScore } from "./mock.ts";

export { AiUnavailable, Blocked, Fizzled, NAME_DENIED } from "./common.ts";
export type { AvoidResult, ElementProposal, GeneratedImage } from "./common.ts";
export type { ScoreItem, ScoreOpts, ScoreOutcome } from "./jev.ts";
export { DEADLINE_MS } from "./llm.ts";
export type { CombineReport, CombineRun, FallbackGate } from "./llm.ts";

/**
 * One answer from the live model takes up to four model calls: the first, its fallback, the
 * corrective retry, its fallback (./llm.ts). `report` hears its hedges, retries, corrective
 * retries and late answers (CombineEvent in ./llm.ts); the mock has none. `run` carries one
 * combine's deadline and answer into a second ask (CombineRun, for never empty-handed), which
 * adds its own calls; the mock ignores it and `avoid`, so it gives the same answer again.
 * `mayFallback` is asked each time a call to the fallback model is about to rescue a late or
 * failed main-model call, and can refuse it (FallbackGate in ./llm.ts: the caller's ceiling on
 * those calls, which cost about five times a main call); the mock makes no such call and never
 * asks. `avoidFirst`: the first question also names the avoid list (the treatment half of the
 * avoid-list draw, AVOID_DRAW in server/game/arm.ts); the mock ignores it.
 */
export async function proposeElement(
  ingredientNames: string[],
  safetyIdentifier: string,
  avoid: AvoidResult[] = [],
  report?: CombineReport,
  run?: CombineRun,
  mayFallback?: FallbackGate,
  avoidFirst = false,
): Promise<ElementProposal> {
  return env.aiMode === "mock" ? mockCombine(ingredientNames) : combine(ingredientNames, safetyIdentifier, avoid, report, run, mayFallback, avoidFirst);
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
