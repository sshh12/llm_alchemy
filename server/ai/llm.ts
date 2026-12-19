// Live combine via OpenAI gpt-6-luna (Responses API, strict JSON schema, no reasoning).
// ~1.5 s p50 and ~$0.0001 per call (the long system prompt + few-shot turns are ~99% cached).
// A call that is late or has failed is rescued by one call to gpt-5.6-luna (FALLBACK_MODEL), at
// about $0.0005 a call. The caller can cap those calls with a gate (FallbackGate): the game
// allows FALLBACK_DAILY_MAX of them a UTC day (server/game/combine.ts), and the OpenAI budget
// pays for each as five main calls (server/ratelimit.ts imageCapToday).
import OpenAI from "openai";
import type { ResponseCreateParamsNonStreaming, ResponseInputItem } from "openai/resources/responses/responses";
import { env } from "../env.ts";
import {
  AiUnavailable,
  Fizzled,
  correctionKind,
  validateProposal,
  type AiFailureKind,
  type AvoidResult,
  type CorrectionKind,
  type ElementProposal,
} from "./common.ts";
import { ALREADY_OWNED, COMBINE_FEWSHOT, COMBINE_SCHEMA, COMBINE_SYSTEM_PROMPT, buildCombineInput, buildCombineRetry } from "./prompts.ts";

export const COMBINE_MODEL = "gpt-6-luna";
/**
 * The rescue model: the second call of an ask whose first call (COMBINE_MODEL) is late or has
 * failed, and the one call of the corrective retry of an answer it gave (combine). It is another
 * model because, when gpt-6-luna is slow, one more gpt-6-luna call is slow too. Measured on
 * 2026-12-15, when the rescue was an identical call at 3 s and one more at 6 s. Production, that
 * UTC day up to 18:30: 34,444 first asks, 5,993 second calls of which 221 gave the answer used,
 * 1,992 third calls of which 9 did, 2,620 first answers later than 5 s (7.6% of the day's calls,
 * and about a quarter of the calls in the slow window, 16:25 to 18:14 UTC), 416 combines that
 * timed out at the 12 s deadline (43 to 80 on the school days before) and no answer without a
 * prompt-cache hit. A probe from outside the hosting platform, 16:25 to 18:30 UTC (one call
 * every 5 s to each model with the production prompt, 1,498 rounds each): gpt-6-luna p50 3.5 s,
 * p90 7.5 s, 62% over 3 s, 33% over 5 s and 3 timeouts at 15 s, and between 17:00 and 17:40 UTC
 * its median by ten minutes was 5.3 to 6.9 s; gpt-5.6-luna p50 1.4 s, p90 1.7 s, 1.1% over 3 s,
 * 0.2% over 5 s and no failure. On 120 real recent combinations gpt-5.6-luna gave a valid first
 * answer for 109 (the main model needs a corrective retry on about one in five), in 1.5 s at
 * the median, and its names read natural and suitable. It costs about four to five times as
 * much per call (about $0.0005 against about $0.0001), so it is never the first call of a
 * combination, and a caller can cap its rescue calls (FallbackGate).
 */
export const FALLBACK_MODEL = "gpt-5.6-luna";
/** Normal answers are ~75 tokens (incl. the private reasoning fields). */
const MAX_OUTPUT_TOKENS = 180;

// Time bounds. The client gives up on /api/combine at 15 s (src/app/lib/api.ts), and an answer
// stored after that never reaches it (a lost world-first celebration), so combine() as a whole
// stays under DEADLINE_MS and then fails with AiUnavailable (503 ai_unavailable: "try again soon").
//
// Provider failures are latency, in windows just after the top of the hour: on 2026-12-01 all
// 1,554 were calls that timed out (834) or invalid answers that arrived too late to correct
// (720), none a 429 or 5xx, while off-peak every call answers within 2.3 s. Since 2026-12-08 the
// main model is also slow in bursts on US school mornings (15:00-18:00 UTC): about 59 failed
// combines and 33-65 children with an error a school day, and on 2026-12-15, up to 18:30 UTC,
// 416 combines that timed out. So a first call that is late, or that fails with a transient
// error, gets one call to the fallback model (FALLBACK_MODEL has the numbers), and any call may
// use all that is left of the deadline. A corrective retry goes to the model that answered
// before it: after an answer of the fallback model it is one call to the fallback model alone,
// because the main model was unanswered for HEDGE_AFTER_MS, or failed, moments ago, and the
// fallback model answers in about 1.5 s.
/** Total time combine() may take, every call included, and a second ask too (CombineRun); the store and response follow. */
export const DEADLINE_MS = 12_000;
/**
 * A first call still unanswered this long after its ask began gets the fallback call; the first
 * response wins. Not sooner: a fallback call costs several times a main call, so it waits until
 * an answer counts as late (LATE_MS). On 2026-12-15, a slow school day, that was 7.6% of the
 * calls up to 18:30 UTC (2,620 of 34,444 first answers) and about a quarter of the calls in the
 * slow window, 16:25 to 18:14 UTC; 17% of the day's calls (5,993) were still unanswered at 3 s,
 * where the identical call started before.
 */
export const HEDGE_AFTER_MS = 5_000;
/** An invalid answer gets its corrective retry while at least this much of the deadline is left. */
export const MIN_CORRECTIVE_MS = 2_500;
/** A first answer slower than this is reported as "late". */
const LATE_MS = 5_000;
/** Never start the fallback call with less time than this left. */
const MIN_CALL_MS = 1_000;
/** A fallback gate has this long to answer; past it the fallback call starts as if it had said yes. */
const GATE_MS = 300;

/**
 * What a combine() that did not simply answer fast tells its caller, for the daily llm:<event>
 * stats (server/game/combine.ts). hedged: the fallback call was started because the first call
 * was still unanswered after HEDGE_AFTER_MS; hedge_won: that fallback call's response was the one
 * used; retried: the fallback call was started because the first call failed; late: the first
 * answer took more than LATE_MS; corrected: a corrective retry was sent (once per combine(): a
 * model call the llm budget does not count).
 */
export type CombineEvent = "hedged" | "hedge_won" | "retried" | "late" | "corrected";

/**
 * How combine() tells its caller about an event: "corrected" comes with the CorrectionKind of
 * the answer it corrects (./common.ts correctionKind; the daily stats llm:corrected:<kind>), every
 * other event without one.
 */
export type CombineReport = (event: CombineEvent, kind?: CorrectionKind) => void;

/**
 * A caller's say on fallback calls (combine's `mayFallback`): asked each time a rescue call to
 * FALLBACK_MODEL is about to start, and never before. False: that call is not made, and the ask
 * goes on with the main model alone. Throwing, or no answer within GATE_MS, counts as true. The
 * corrective retry that goes straight to FALLBACK_MODEL is not asked about: it stands in for a
 * main-model call, one for one.
 */
export type FallbackGate = () => Promise<boolean>;

/**
 * One combine's clock and accepted answer, kept to ask the same combination a second time ("never
 * empty-handed", server/game/combine.ts). Given the object an earlier combine() filled in,
 * combine() keeps that one's deadline and starts from its answer instead of asking for it again:
 * the answer is checked against this call's longer avoid list, so the one question sent is the
 * corrective retry, and an invalid answer to it is Fizzled.
 */
export interface CombineRun {
  /** Date.now() when the first ask started: DEADLINE_MS runs from here. */
  started: number;
  /** The model's raw answer behind the proposal combine() returned. Set by combine(). */
  answer?: string;
}

let client: OpenAI | null = null;
function openai(): OpenAI {
  client ??= new OpenAI({ apiKey: env.openaiKey, timeout: DEADLINE_MS, maxRetries: 0 });
  return client;
}

/** The errors the SDK itself would retry: connection problems and timeouts, 408, 409, 429, 5xx. */
function transient(e: unknown): boolean {
  const status = (e as { status?: number }).status;
  return status === undefined || status === 408 || status === 409 || status === 429 || status >= 500;
}

function failureKind(e: unknown): AiFailureKind {
  if (e instanceof OpenAI.APIConnectionTimeoutError) return "timeout";
  const status = (e as { status?: number }).status;
  if (status === undefined) return "conn";
  if (status === 429) return "http_429";
  return status >= 500 ? "http_5xx" : "other";
}

/**
 * One response from the model within what is left of the deadline, and which model gave it
 * (`fallback`: FALLBACK_MODEL did).
 *
 * With `rescue` it comes from at most two calls: the request as given, and the same request to
 * FALLBACK_MODEL. The fallback call is due when the first is still unanswered HEDGE_AFTER_MS
 * after this ask began, or at once when the first fails with a transient error, and never with
 * less than MIN_CALL_MS of the deadline left. The first response wins and the other call is
 * aborted. Without `rescue` the request as given is the only call, with no timer and no second
 * call: combine() sends a corrective retry to FALLBACK_MODEL itself this way.
 *
 * The gate. `mayFallback` is asked once, at the moment the fallback call is due and never before,
 * and the fallback call starts when it answers true (if MIN_CALL_MS is still left then). The
 * first call runs on while it is asked: an answer of the first call in that time is used at once
 * and no fallback call starts. When it answers false there is no fallback call in this ask, which
 * goes on with the first call alone as an ask without `rescue` does (a first call that has failed
 * rejects). A gate that throws, or has not answered after GATE_MS, counts as true (the child
 * comes first) and logs one warning. No gate means true. "hedged" or "retried" is reported when
 * the fallback call really starts: "retried" when the first call has failed by then.
 *
 * Failures. An error of the first call that is not transient rejects at once, whether or not the
 * fallback call is running: a bad request or a bad key will not get better. A failure of the
 * fallback call, transient or not, never rejects while the first call is still running: the
 * fallback is a rescue, and its own trouble (a parameter that model stops accepting) must not
 * fail a combine the main model can still answer. The ask rejects once no started call is still
 * running and none can start (a call's timeout is the time left when it starts). By then the
 * first call has failed, and the ask rejects with its error, also when the fallback call failed
 * after it: failureKind is about the model the ask began with. A failed call is logged as
 * "[llm] request failed", or as "[llm] fallback request failed" when it was a call to
 * FALLBACK_MODEL.
 */
function ask(
  body: ResponseCreateParamsNonStreaming,
  started: number,
  report: CombineReport,
  rescue = true,
  mayFallback?: FallbackGate,
): Promise<{ res: OpenAI.Responses.Response; fallback: boolean }> {
  const elapsed = () => Date.now() - started;
  return new Promise((resolve, reject) => {
    const calls: AbortController[] = [];
    let running = 0;
    let settled = false;
    let hedged = false;
    let firstError: unknown;
    /** The gate is being asked: a fallback call may yet start. */
    let gating = false;
    let gateTimer: ReturnType<typeof setTimeout> | undefined;
    /** The gate said no, or left no time: the first call is all this ask has. */
    let refused = false;
    const settle = (winner?: AbortController) => {
      settled = true;
      clearTimeout(hedgeTimer);
      clearTimeout(gateTimer);
      for (const call of calls) if (call !== winner) call.abort();
    };
    /** Only ever reached once the first call has failed (running counts it until then). */
    const fail = () => {
      settle();
      reject(firstError);
    };
    const start = (request: ResponseCreateParamsNonStreaming) => {
      const call = new AbortController();
      const first = calls.push(call) === 1;
      const fallback = request.model === FALLBACK_MODEL;
      running++;
      // async, so a throw before the request is sent (a missing key) is handled as a failed call.
      const send = async () => openai().responses.create(request, { timeout: DEADLINE_MS - elapsed(), signal: call.signal });
      send().then(
        (res) => {
          if (settled) return;
          settle(call);
          if (!first && hedged) report("hedge_won");
          resolve({ res, fallback });
        },
        (e: unknown) => {
          if (settled) return; // an aborted loser
          running--;
          const err = e as { status?: number; code?: string | null; message?: string };
          console.warn(fallback ? "[llm] fallback request failed" : "[llm] request failed", err.status ?? "", err.code ?? "", err.message ?? "", `${elapsed()}ms`);
          if (first) firstError = e;
          if (first && !transient(e)) return fail();
          // A first call that failed is due its fallback call at once. False: this ask will have none.
          if (first && fallbackDue()) return;
          if (running === 0) fail(); // otherwise the other call is still running: wait for it
        },
      );
    };
    /** A fallback call can still start: this ask has one, none has started or been refused, and time is left. */
    const open = () => rescue && !refused && calls.length === 1 && DEADLINE_MS - elapsed() >= MIN_CALL_MS;
    const startFallback = () => {
      const retry = running === 0; // the first call has failed
      start({ ...body, model: FALLBACK_MODEL });
      if (!retry) hedged = true;
      report(retry ? "retried" : "hedged");
    };
    /**
     * The gate's answer, or its failure (`why`), which counts as yes. Once: the later answer of a
     * gate that ran out of time is dropped.
     */
    const decide = (ok: boolean, why?: string) => {
      if (!gating) return;
      gating = false;
      clearTimeout(gateTimer);
      if (settled) return; // the first call answered, or failed for good, while the gate was asked
      if (why !== undefined) console.warn("[llm] fallback gate", why, `${elapsed()}ms`);
      if (ok && open()) return startFallback();
      refused = true;
      if (running === 0) fail();
    };
    /**
     * The fallback call is due (the timer, or the first call's transient failure): start it, after
     * asking the gate if there is one. False when this ask will have no fallback call.
     */
    const fallbackDue = (): boolean => {
      if (gating) return true;
      if (!open()) return false;
      clearTimeout(hedgeTimer);
      if (!mayFallback) {
        startFallback();
        return true;
      }
      gating = true;
      gateTimer = setTimeout(() => decide(true, `unanswered after ${GATE_MS}ms`), GATE_MS);
      // async, so a gate that throws before it returns a promise counts as one that rejects.
      const asked = async () => mayFallback();
      asked().then(
        (ok) => decide(ok),
        (e: unknown) => decide(true, `failed: ${e instanceof Error ? e.message : typeof e}`),
      );
      return true;
    };
    const hedgeTimer = rescue ? setTimeout(fallbackDue, HEDGE_AFTER_MS) : undefined;
    start(body);
  });
}

/**
 * Ask the model what `ingredientNames` make. Invalid answers (bad name, an ingredient
 * echoed back, a result a subset already makes, truncation, refusal) get ONE corrective
 * retry, then throw Fizzled. Provider failures, and running out of time (see the time bounds
 * above), throw AiUnavailable with the `kind` of failure.
 *
 * Model calls (ask). The first question is one call to COMBINE_MODEL and at most one to
 * FALLBACK_MODEL. The corrective retry goes to the model that answered the first question. After
 * an answer of the main model it is asked the same way: COMBINE_MODEL, then FALLBACK_MODEL after
 * HEDGE_AFTER_MS or on a transient failure. After an answer of the fallback model it is one call
 * to FALLBACK_MODEL and nothing else: the main model was unanswered for HEDGE_AFTER_MS, or
 * failed, moments ago, and the fallback model answers in about 1.5 s; a failure of that call is
 * the combine's failure. So one combine() makes at most four model calls: the first, its
 * fallback, the corrective retry, its fallback. A second ask (`run` with an answer) makes no
 * first call here, so its one question, the corrective retry, starts on COMBINE_MODEL.
 *
 * `mayFallback` (FallbackGate) is asked before each call to FALLBACK_MODEL that rescues a late or
 * failed main-model call, and can refuse it; the corrective retry sent straight to
 * FALLBACK_MODEL is not asked about. Without it every rescue call is made.
 *
 * `report` hears about fallback calls (hedges and retries), late answers and the corrective retry
 * ("corrected" once, whichever model gets it, with the CorrectionKind of the answer it corrects;
 * CombineEvent, CombineReport); an ordinary fast answer reports nothing. `run` is given only to
 * ask the same combination a second time (CombineRun).
 *
 * `avoidFirst` (the treatment half of the avoid-list draw, AVOID_DRAW in server/game/arm.ts):
 * the first question also names the results on `avoid` that smaller mixes already make
 * (buildCombineInput), not only the check afterwards. Its fallback call is the same request,
 * so it carries the names too, and so does the question repeated in the corrective retry. A
 * second ask (`run` with an answer) sends no first question, so it changes nothing there.
 */
export async function combine(
  ingredientNames: string[],
  safetyIdentifier: string,
  avoid: AvoidResult[] = [],
  report: CombineReport = () => {},
  run: CombineRun = { started: Date.now() },
  mayFallback?: FallbackGate,
  avoidFirst = false,
): Promise<ElementProposal> {
  const { started } = run;
  const elapsed = () => Date.now() - started;
  const userMessage = buildCombineInput(ingredientNames, avoidFirst ? avoidNames(avoid) : []);
  let input: ResponseInputItem[] = [...COMBINE_FEWSHOT, { role: "user", content: userMessage }];
  let reason = "no answer";
  /** The answer being corrected came from FALLBACK_MODEL: its corrective retry goes there alone. */
  let fromFallback = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    // A second ask starts from the first one's answer instead of asking for it again.
    let text = attempt === 0 ? run.answer : undefined;
    if (text === undefined) {
      let res: OpenAI.Responses.Response;
      try {
        ({ res, fallback: fromFallback } = await ask(
          {
            model: fromFallback ? FALLBACK_MODEL : COMBINE_MODEL,
            instructions: COMBINE_SYSTEM_PROMPT,
            input,
            text: {
              format: { type: "json_schema", name: "alchemy_element", schema: COMBINE_SCHEMA, strict: true },
              verbosity: "low",
            },
            reasoning: { effort: "none" },
            temperature: 0,
            max_output_tokens: MAX_OUTPUT_TOKENS,
            store: false,
            safety_identifier: safetyIdentifier,
          },
          started,
          report,
          !fromFallback,
          mayFallback,
        ));
      } catch (e) {
        throw new AiUnavailable("combine request failed", { cause: e, kind: failureKind(e) });
      }
      if (attempt === 0 && elapsed() > LATE_MS) report("late");
      text = res.status === "completed" ? res.output_text : "";
      if (!text) reason = `the answer was ${res.status === "completed" ? "empty" : `incomplete (${res.incomplete_details?.reason ?? res.status})`}`;
    }
    if (text) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      const check = validateProposal(parsed, ingredientNames, avoid);
      if (check.ok) {
        run.answer = text;
        return check.proposal;
      }
      reason = check.reason;
    }
    if (attempt > 0) break;
    if (DEADLINE_MS - elapsed() < MIN_CORRECTIVE_MS) {
      console.warn("[llm] no time for a corrective retry", reason, `${elapsed()}ms`);
      throw new AiUnavailable("combine ran out of time for a corrective retry", { kind: "late_invalid" });
    }
    report("corrected", correctionKind(reason)); // reached on the first attempt only, so once per combine()
    // An empty or cut-off answer is asked again as-is; an invalid one gets feedback.
    if (text) input = [...input, { role: "assistant", content: text }, { role: "user", content: buildCombineRetry([reason], userMessage) }];
  }
  throw new Fizzled(reason);
}

/**
 * The names a first question may carry from `avoid`: results smaller mixes already make. An
 * answer the player owns (ALREADY_OWNED, a second ask's) broke no rule and is left out.
 */
export function avoidNames(avoid: AvoidResult[]): string[] {
  return avoid.filter((a) => a.because !== ALREADY_OWNED).map((a) => a.name ?? a.key);
}
