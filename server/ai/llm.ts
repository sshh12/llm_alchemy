// Live combine via OpenAI gpt-6-luna (Responses API, strict JSON schema, no reasoning).
// ~1.5 s p50 and ~$0.0001 per call (the long system prompt + few-shot turns are ~99% cached).
import OpenAI from "openai";
import type { ResponseCreateParamsNonStreaming, ResponseInputItem } from "openai/resources/responses/responses";
import { env } from "../env.ts";
import { AiUnavailable, Fizzled, validateProposal, type AiFailureKind, type AvoidResult, type ElementProposal } from "./common.ts";
import { COMBINE_FEWSHOT, COMBINE_SCHEMA, COMBINE_SYSTEM_PROMPT, buildCombineInput, buildCombineRetry } from "./prompts.ts";

export const COMBINE_MODEL = "gpt-6-luna";
/** Normal answers are ~75 tokens (incl. the private reasoning fields). */
const MAX_OUTPUT_TOKENS = 180;

// Time bounds. The client gives up on /api/combine at 15 s (src/app/lib/api.ts), and an answer
// stored after that never reaches it (a lost world-first celebration), so combine() as a whole
// stays under DEADLINE_MS and then fails with AiUnavailable (503 ai_unavailable: "try again soon").
//
// Provider failures are latency, in windows just after the top of the hour: on 2026-12-01 all
// 1,554 were calls that timed out (834) or invalid answers that arrived too late to correct
// (720), none a 429 or 5xx, while off-peak every call answers within 2.3 s. So a slow call is
// raced by a second, identical one (a hedge), and any call may use all that is left of the deadline.
//
// Since 2026-12-08 the provider also stalls in bursts on US school mornings (15:00-18:00 UTC),
// where a call and its hedge both hang to the deadline: about 59 failed combines and 33-65
// children with an error a school day. Of calls stalled past 5 s the hedge rescues about nine in
// ten, so an ask that two calls have not answered gets one more fresh, identical call (the third).
/** Total time combine() may take, every call included, and a second ask too (CombineRun); the store and response follow. */
export const DEADLINE_MS = 12_000;
/** A call still unanswered after this gets a second, identical call; the first response wins. */
export const HEDGE_AFTER_MS = 3_000;
/** An ask still unanswered this long after its first call started, with two calls started, gets a third, identical call. */
export const THIRD_AFTER_MS = 6_000;
/** An invalid answer gets its corrective retry while at least this much of the deadline is left. */
export const MIN_CORRECTIVE_MS = 2_500;
/** A first answer slower than this is reported as "late". */
const LATE_MS = 5_000;
/** Never start a second or third call with less time than this left. */
const MIN_CALL_MS = 1_000;
/** The provider never caches a prompt of fewer input tokens than this. */
const MIN_CACHED_PROMPT_TOKENS = 1_024;

/**
 * What a combine() that did not simply answer fast tells its caller, for the daily llm:<event>
 * stats (server/game/combine.ts). hedged: a second call was started because the first was slow;
 * hedge_won: that second call's response was the one used; retried: a second call was started
 * because the first failed; third: a third call was started because the ask was still unanswered
 * after THIRD_AFTER_MS; third_won: that third call's response was the one used; late: the first
 * answer took more than LATE_MS; corrected: a corrective retry was sent (once per combine(): model
 * calls the llm budget does not count); uncached: a response that was used shows no prompt-cache
 * hit (cacheMiss; once per such response, so at most twice per combine()), to see whether cache
 * misses go with the slow windows.
 */
export type CombineEvent = "hedged" | "hedge_won" | "retried" | "third" | "third_won" | "late" | "corrected" | "uncached";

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
 * One response from the model within what is left of the deadline, from at most three identical
 * calls. The second starts when the first is still unanswered after HEDGE_AFTER_MS, or at once
 * when the first fails with a transient error. The third starts when the ask is still unanswered
 * THIRD_AFTER_MS after it began and exactly two calls have been started, whether both still run
 * or one has failed (a hedge that failed fast, or a first call that failed and whose retry now
 * hangs). The first response wins and the other calls are aborted. A call that fails with a
 * transient error while another is still running does not reject: the ask rejects with the last
 * error once every started call has failed (a call's timeout is the time left when it starts), or
 * at once on an error that is not transient. No second or third call starts with less than
 * MIN_CALL_MS of the deadline left.
 */
function ask(body: ResponseCreateParamsNonStreaming, started: number, report: (event: CombineEvent) => void): Promise<OpenAI.Responses.Response> {
  const elapsed = () => Date.now() - started;
  return new Promise((resolve, reject) => {
    const calls: AbortController[] = [];
    let running = 0;
    let settled = false;
    let hedged = false;
    const settle = (winner?: AbortController) => {
      settled = true;
      clearTimeout(hedgeTimer);
      clearTimeout(thirdTimer);
      for (const call of calls) if (call !== winner) call.abort();
    };
    const start = () => {
      const call = new AbortController();
      const nth = calls.push(call);
      running++;
      // async, so a throw before the request is sent (a missing key) is handled as a failed call.
      const request = async () => openai().responses.create(body, { timeout: DEADLINE_MS - elapsed(), signal: call.signal });
      request().then(
        (res) => {
          if (settled) return;
          settle(call);
          if (nth === 2 && hedged) report("hedge_won");
          if (nth === 3) report("third_won");
          resolve(res);
        },
        (e: unknown) => {
          if (settled) return; // an aborted loser
          running--;
          const err = e as { status?: number; code?: string | null; message?: string };
          console.warn("[llm] request failed", err.status ?? "", err.code ?? "", err.message ?? "", `${elapsed()}ms`);
          if (transient(e) && startSecond()) report("retried");
          else if (running === 0 || !transient(e)) {
            settle();
            reject(e);
          }
        },
      );
    };
    const startSecond = (): boolean => {
      if (calls.length !== 1 || DEADLINE_MS - elapsed() < MIN_CALL_MS) return false;
      clearTimeout(hedgeTimer);
      start();
      return true;
    };
    const hedgeTimer = setTimeout(() => {
      if (!startSecond()) return;
      hedged = true;
      report("hedged");
    }, HEDGE_AFTER_MS);
    // Exactly two: an ask with one call started had no time left for a second, so has none for a third.
    const thirdTimer = setTimeout(() => {
      if (calls.length !== 2 || DEADLINE_MS - elapsed() < MIN_CALL_MS) return;
      start();
      report("third");
    }, THIRD_AFTER_MS);
    start();
  });
}

/**
 * Whether a response shows no prompt-cache hit: no cached input tokens (0, or the field is
 * missing) on a prompt long enough to be cached (MIN_CACHED_PROMPT_TOKENS). A response without
 * usage or its token count (the mock, older SDK shapes) is not a miss: nothing can be told from it.
 */
function cacheMiss(res: OpenAI.Responses.Response): boolean {
  const usage = (res as { usage?: { input_tokens?: unknown; input_tokens_details?: { cached_tokens?: unknown } | null } | null }).usage;
  const input = usage?.input_tokens;
  if (typeof input !== "number" || input < MIN_CACHED_PROMPT_TOKENS) return false;
  const cached = usage?.input_tokens_details?.cached_tokens;
  return !(typeof cached === "number" && cached > 0);
}

/**
 * Ask the model what `ingredientNames` make. Invalid answers (bad name, an ingredient
 * echoed back, a result a subset already makes, truncation, refusal) get ONE corrective
 * retry, then throw Fizzled. Provider failures, and running out of time (see the time bounds
 * above), throw AiUnavailable with the `kind` of failure. `report` hears about hedges, third
 * calls, retries, late answers, the corrective retry and responses with no prompt-cache hit
 * (CombineEvent); an ordinary fast, cached answer reports nothing. `run` is given only to ask the
 * same combination a second time (CombineRun).
 */
export async function combine(
  ingredientNames: string[],
  safetyIdentifier: string,
  avoid: AvoidResult[] = [],
  report: (event: CombineEvent) => void = () => {},
  run: CombineRun = { started: Date.now() },
): Promise<ElementProposal> {
  const { started } = run;
  const elapsed = () => Date.now() - started;
  const userMessage = buildCombineInput(ingredientNames);
  let input: ResponseInputItem[] = [...COMBINE_FEWSHOT, { role: "user", content: userMessage }];
  let reason = "no answer";
  for (let attempt = 0; attempt < 2; attempt++) {
    // A second ask starts from the first one's answer instead of asking for it again.
    let text = attempt === 0 ? run.answer : undefined;
    if (text === undefined) {
      let res: OpenAI.Responses.Response;
      try {
        res = await ask(
          {
            model: COMBINE_MODEL,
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
        );
      } catch (e) {
        throw new AiUnavailable("combine request failed", { cause: e, kind: failureKind(e) });
      }
      if (attempt === 0 && elapsed() > LATE_MS) report("late");
      if (cacheMiss(res)) report("uncached");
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
    report("corrected"); // reached on the first attempt only, so once per combine()
    // An empty or cut-off answer is asked again as-is; an invalid one gets feedback.
    if (text) input = [...input, { role: "assistant", content: text }, { role: "user", content: buildCombineRetry([reason], userMessage) }];
  }
  throw new Fizzled(reason);
}
