import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailable, Fizzled, type ElementProposal } from "./common.ts";
import { COMBINE_MODEL, DEADLINE_MS, FALLBACK_MODEL, HEDGE_AFTER_MS, MIN_CORRECTIVE_MS, avoidNames, combine, type CombineEvent, type CombineRun, type FallbackGate } from "./llm.ts";
import { ALREADY_OWNED, buildCombineInput } from "./prompts.ts";

// The OpenAI client behind combine(): every call goes to m.create(body, { timeout, signal }).
const m = vi.hoisted(() => {
  /** What the SDK throws when a call's own timeout runs out. */
  class APIConnectionTimeoutError extends Error {
    constructor() {
      super("Request timed out.");
    }
  }
  return { create: vi.fn(), clientOptions: [] as unknown[], APIConnectionTimeoutError };
});
vi.mock("openai", () => ({
  default: class {
    static APIConnectionTimeoutError = m.APIConnectionTimeoutError;
    responses = { create: m.create };
    constructor(opts: unknown) {
      m.clientOptions.push(opts);
    }
  },
}));

interface CallOptions {
  timeout: number;
  signal: AbortSignal;
}

const answer = (o: Record<string, unknown>) => ({ status: "completed", output_text: JSON.stringify(o) });
const STEAM = answer({ name: "Steam", emoji: "♨️", description: "Hot water vapor.", notable: false, icon: "a puff of steam" });
const ECHO = answer({ name: "Fire", emoji: "🔥", description: "Flames.", notable: false, icon: "a flame" });
const httpError = (status?: number) => Object.assign(new Error(status ? `HTTP ${status}` : "Connection error."), { status });

/**
 * A model call on the fake clock, as the SDK behaves: it answers or throws `outcome` after `ms`,
 * throws a timeout error if its `timeout` runs out first, and rejects when its signal is aborted.
 */
const after =
  (ms: number, outcome: unknown) =>
  (_body: unknown, { timeout, signal }: CallOptions) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          if (ms > timeout) reject(new m.APIConnectionTimeoutError());
          else if (outcome instanceof Error) reject(outcome);
          else resolve(outcome);
        },
        Math.min(ms, timeout),
      );
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("Request was aborted."));
      });
    });
/** A call that never answers. */
const hang = after(60_000, STEAM);

interface Run {
  result?: ElementProposal;
  error?: unknown;
  events: CombineEvent[];
  /** Fake-clock time combine() took. */
  ms: number;
  /** Timers still pending (vi.getTimerCount()) at the moment combine() settled. */
  timers: number;
}

/** Run combine() to its end on the fake clock; `ago`: its deadline began that long before (CombineRun.started); `gate`: its mayFallback. */
async function run(ago = 0, gate?: FallbackGate): Promise<Run> {
  const events: CombineEvent[] = [];
  const t0 = Date.now();
  const out: Run = { events, ms: -1, timers: -1 };
  const done = combine(["Fire", "Water"], "sid", [], (e) => events.push(e), { started: t0 - ago }, gate)
    .then(
      (result) => void (out.result = result),
      (error: unknown) => void (out.error = error),
    )
    .then(() => {
      out.ms = Date.now() - t0;
      out.timers = vi.getTimerCount(); // read here: the advance below runs every timer out
    });
  await vi.advanceTimersByTimeAsync(DEADLINE_MS + 5_000);
  await done;
  return out;
}

const options = (call: number) => m.create.mock.calls[call]![1] as CallOptions;
const inputOf = (call: number) => (m.create.mock.calls[call]![0] as { input: { role: string }[] }).input;
const bodyOf = (call: number) => m.create.mock.calls[call]![0] as Record<string, unknown>;
/** The provider error behind a failed combine (AiUnavailable.cause). */
const causeOf = (r: Run) => (r.error as Error).cause;

beforeAll(() => {
  process.env.OPENAI_API_KEY = "test-key";
});

beforeEach(() => {
  vi.useFakeTimers();
  m.create.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("combine: one answer", () => {
  it("keeps the worst case under the client's 15 s timeout, and the fallback for answers that are late", () => {
    expect(DEADLINE_MS).toBeLessThan(15_000);
    expect(HEDGE_AFTER_MS).toBe(5_000);
    expect(HEDGE_AFTER_MS).toBeLessThan(DEADLINE_MS - MIN_CORRECTIVE_MS);
    expect(FALLBACK_MODEL).toBe("gpt-5.6-luna");
    expect(FALLBACK_MODEL).not.toBe(COMBINE_MODEL); // another call to a slow model is slow too
  });

  it("answers fast with one call to the main model, SDK retries off, and reports nothing", async () => {
    m.create.mockImplementation(after(1_500, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: [], ms: 1_500, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(bodyOf(0).model).toBe(COMBINE_MODEL);
    expect(options(0)).toEqual({ timeout: DEADLINE_MS, signal: expect.any(AbortSignal) });
    expect(options(0).signal.aborted).toBe(false);
    expect(m.clientOptions.at(-1)).toMatchObject({ timeout: DEADLINE_MS, maxRetries: 0 });
  });

  it("asks the fallback model, with the same request otherwise, when the first call has not answered after 5 s, and uses its answer", async () => {
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(1_200, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged", "hedge_won", "late"], ms: HEDGE_AFTER_MS + 1_200, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(2);
    expect([bodyOf(0).model, bodyOf(1).model]).toEqual([COMBINE_MODEL, FALLBACK_MODEL]);
    expect({ ...bodyOf(1), model: COMBINE_MODEL }).toEqual(bodyOf(0)); // nothing else differs
    expect(options(1).timeout).toBe(DEADLINE_MS - HEDGE_AFTER_MS); // what was left
  });

  it("starts the fallback at 5 s: not at 3 s, and not a millisecond early", async () => {
    m.create.mockImplementation(hang);
    const events: CombineEvent[] = [];
    const failed = combine(["Fire", "Water"], "sid", [], (e) => events.push(e)).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(m.create).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(HEDGE_AFTER_MS - 3_000 - 1);
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(events).toEqual(["hedged"]);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(await failed).toBeInstanceOf(AiUnavailable);
    // An answer 1 ms before it needs no second call.
    m.create.mockReset();
    m.create.mockImplementationOnce(after(HEDGE_AFTER_MS - 1, STEAM)).mockImplementation(hang);
    expect(await run()).toMatchObject({ result: { name: "Steam" }, events: [], ms: HEDGE_AFTER_MS - 1, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(1);
  });

  it("uses the first call when it answers before its fallback", async () => {
    m.create.mockImplementationOnce(after(6_000, STEAM)).mockImplementationOnce(hang);
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged", "late"], ms: 6_000, timers: 0 }); // no hedge_won
    expect(m.create).toHaveBeenCalledTimes(2);
  });

  it("aborts the losing call, never the winner", async () => {
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(1_200, STEAM));
    await run();
    expect([options(0).signal.aborted, options(1).signal.aborted]).toEqual([true, false]);
    m.create.mockReset();
    m.create.mockImplementationOnce(after(6_000, STEAM)).mockImplementationOnce(hang);
    await run();
    expect([options(0).signal.aborted, options(1).signal.aborted]).toEqual([false, true]);
  });

  it("starts the fallback at once when the first call fails with a transient error", async () => {
    for (const status of [500, 502, 429, 408, 409, undefined]) {
      m.create.mockReset();
      m.create.mockImplementationOnce(after(200, httpError(status))).mockImplementationOnce(after(1_000, STEAM));
      const r = await run();
      expect(r.result).toMatchObject({ name: "Steam" });
      expect(r).toMatchObject({ events: ["retried"], ms: 1_200, timers: 0 }); // "hedge_won" is for a fallback the timer started
      expect(m.create).toHaveBeenCalledTimes(2);
      expect([bodyOf(0).model, bodyOf(1).model]).toEqual([COMBINE_MODEL, FALLBACK_MODEL]);
      expect({ ...bodyOf(1), model: COMBINE_MODEL }).toEqual(bodyOf(0));
      expect(options(1).timeout).toBe(DEADLINE_MS - 200);
    }
  });

  it("waits for a running fallback when the first call fails, and uses its answer", async () => {
    m.create.mockImplementationOnce(after(5_500, httpError(502))).mockImplementationOnce(after(1_000, STEAM)).mockImplementation(hang);
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged", "hedge_won", "late"], ms: HEDGE_AFTER_MS + 1_000, timers: 0 }); // no "retried": nothing was started
    expect(m.create).toHaveBeenCalledTimes(2);
  });

  it("fails a 400 from the first call at once, with no second call", async () => {
    m.create.mockImplementation(after(200, httpError(400)));
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "other" }, events: [], ms: 200, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith("[llm] request failed", 400, "", "HTTP 400", "200ms");
  });

  it("fails a 400 from the first call at once while its fallback is running too, and aborts the fallback", async () => {
    const bad = httpError(400);
    m.create.mockImplementationOnce(after(5_500, bad)).mockImplementation(hang);
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "other" }, events: ["hedged"], ms: 5_500, timers: 0 });
    expect(causeOf(r)).toBe(bad);
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(options(1).signal.aborted).toBe(true);
  });
});

describe("combine: a fallback call that fails", () => {
  it("keeps waiting for the first call, whatever the fallback's error, and uses the first call's answer", async () => {
    // 400, 401 and 404 are what a parameter, a key or a model name the fallback does not accept would give.
    for (const status of [400, 401, 404, 429, 500, undefined]) {
      m.create.mockReset();
      vi.mocked(console.warn).mockClear();
      const broken = httpError(status);
      m.create.mockImplementationOnce(after(7_000, STEAM)).mockImplementationOnce(after(300, broken)).mockImplementation(hang);
      const r = await run();
      expect(r.error).toBeUndefined();
      expect(r.result).toMatchObject({ name: "Steam" });
      expect(r).toMatchObject({ events: ["hedged", "late"], ms: 7_000, timers: 0 }); // no hedge_won
      expect(m.create).toHaveBeenCalledTimes(2);
      // Logged apart from the main model's failures, and the only failure there was.
      expect(vi.mocked(console.warn).mock.calls).toEqual([["[llm] fallback request failed", status ?? "", "", broken.message, `${HEDGE_AFTER_MS + 300}ms`]]);
      // The winner is never aborted; the fallback had already failed, so aborting it does nothing.
      expect([options(0).signal.aborted, options(1).signal.aborted]).toEqual([false, true]);
    }
  });

  it("rejects with the first call's error once both have failed, in whichever order", async () => {
    const [main, fallback] = [httpError(502), httpError(429)];
    // The fallback fails first (5.3 s), then the first call (7 s).
    m.create.mockImplementationOnce(after(7_000, main)).mockImplementationOnce(after(300, fallback)).mockImplementation(hang);
    let r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "http_5xx" }, events: ["hedged"], ms: 7_000, timers: 0 });
    expect(causeOf(r)).toBe(main); // the same object, not the fallback's error
    expect(m.create).toHaveBeenCalledTimes(2);
    // The first call fails first (5.5 s), then the fallback (7 s): the last error is not the one thrown.
    m.create.mockReset();
    m.create.mockImplementationOnce(after(5_500, main)).mockImplementationOnce(after(2_000, fallback)).mockImplementation(hang);
    r = await run();
    expect(r).toMatchObject({ error: { kind: "http_5xx" }, events: ["hedged"], ms: 7_000, timers: 0 });
    expect(causeOf(r)).toBe(main); // the same object, not the fallback's error
    expect(m.create).toHaveBeenCalledTimes(2);
    // The same when the fallback was started by the first call's failure, and its own error is not transient.
    m.create.mockReset();
    m.create.mockImplementationOnce(after(200, main)).mockImplementationOnce(after(300, httpError(400))).mockImplementation(hang);
    r = await run();
    expect(r).toMatchObject({ error: { kind: "http_5xx" }, events: ["retried"], ms: 500, timers: 0 });
    expect(causeOf(r)).toBe(main); // the same object, not the fallback's error
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(vi.mocked(console.warn).mock.calls.slice(-2)).toEqual([
      ["[llm] request failed", 502, "", "HTTP 502", "200ms"],
      ["[llm] fallback request failed", 400, "", "HTTP 400", "500ms"],
    ]);
  });

  it("names the first call's failure when both calls fail", async () => {
    for (const [status, kind] of [
      [429, "http_429"],
      [503, "http_5xx"],
      [undefined, "conn"],
      [409, "other"],
    ] as const) {
      m.create.mockReset();
      m.create.mockImplementation(after(300, httpError(status)));
      const r = await run();
      expect(r.error).toBeInstanceOf(AiUnavailable);
      expect(r).toMatchObject({ error: { kind }, events: ["retried"], ms: 600, timers: 0 });
      expect(m.create).toHaveBeenCalledTimes(2);
    }
  });
});

describe("combine: two calls at most", () => {
  it("fails with kind timeout at the deadline when both calls hang, never later, with no third call", async () => {
    m.create.mockImplementation(hang);
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: ["hedged"], ms: DEADLINE_MS, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(2); // the first and its fallback: nothing at 6 s or later
    expect([options(0).timeout, options(1).timeout]).toEqual([DEADLINE_MS, DEADLINE_MS - HEDGE_AFTER_MS]);
    expect(console.warn).toHaveBeenCalledWith("[llm] request failed", "", "", "Request timed out.", `${DEADLINE_MS}ms`);
    expect(console.warn).toHaveBeenLastCalledWith("[llm] fallback request failed", "", "", "Request timed out.", `${DEADLINE_MS}ms`);
  });

  it("starts nothing more when the fallback fails fast and the first call still hangs", async () => {
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(300, httpError(500))).mockImplementation(after(100, STEAM));
    const r = await run();
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: ["hedged"], ms: DEADLINE_MS, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(2);
  });

  it("starts nothing more when the first call failed and its fallback hangs: no hedge at 5 s", async () => {
    const main = httpError(500);
    m.create.mockImplementationOnce(after(200, main)).mockImplementationOnce(hang).mockImplementation(after(100, STEAM));
    const r = await run();
    // The fallback ran out of time, and the failure named is still the main model's.
    expect(r).toMatchObject({ error: { kind: "http_5xx" }, events: ["retried"], ms: DEADLINE_MS, timers: 0 });
    expect(causeOf(r)).toBe(main); // the same object, not the fallback's error
    expect(m.create).toHaveBeenCalledTimes(2);
  });

  it("hedges while exactly 1 s of the deadline is left, and not a moment later", async () => {
    // The deadline began 6 s before this ask: its fallback would start with 1 s left.
    m.create.mockImplementation(hang);
    let r = await run(DEADLINE_MS - HEDGE_AFTER_MS - 1_000);
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: ["hedged"], ms: HEDGE_AFTER_MS + 1_000, timers: 0 });
    expect([options(0).timeout, options(1).timeout]).toEqual([HEDGE_AFTER_MS + 1_000, 1_000]);
    m.create.mockReset();
    m.create.mockImplementation(hang);
    r = await run(DEADLINE_MS - HEDGE_AFTER_MS - 999);
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: [], ms: HEDGE_AFTER_MS + 999, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(1);
  });

  it("retries a failed first call while exactly 1 s of the deadline is left, and not a moment later", async () => {
    m.create.mockImplementationOnce(after(200, httpError(503))).mockImplementation(after(500, STEAM));
    let r = await run(DEADLINE_MS - 1_200);
    expect(r).toMatchObject({ result: { name: "Steam" }, events: ["retried", "late"], ms: 700, timers: 0 });
    expect(options(1).timeout).toBe(1_000);
    m.create.mockReset();
    m.create.mockImplementationOnce(after(200, httpError(503))).mockImplementation(after(500, STEAM));
    r = await run(DEADLINE_MS - 1_199);
    expect(r).toMatchObject({ error: { kind: "http_5xx" }, events: [], ms: 200, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(1);
  });

  it("reports only the five events there are: no third call, and nothing about the prompt cache", async () => {
    // A compile-time list of CombineEvent: a name added to or removed from the type fails the typecheck here.
    const known: Record<CombineEvent, true> = { hedged: true, hedge_won: true, retried: true, late: true, corrected: true };
    // No cached prompt tokens on a long prompt, on an answer that is used: nothing is reported.
    const usage = { input_tokens: 2_400, input_tokens_details: { cached_tokens: 0 }, output_tokens: 75 };
    m.create.mockImplementation(after(1_000, { ...STEAM, usage }));
    expect(await run()).toMatchObject({ result: { name: "Steam" }, events: [] });
    // Every answer late, invalid and uncached, over four calls: still nothing but the known events.
    m.create.mockReset();
    m.create
      .mockImplementationOnce(after(5_500, { ...ECHO, usage }))
      .mockImplementationOnce(hang)
      .mockImplementationOnce(hang)
      .mockImplementationOnce(after(500, { ...ECHO, usage }));
    const r = await run();
    expect(r.error).toBeInstanceOf(Fizzled);
    expect(r.events).toEqual(["hedged", "late", "corrected", "hedged", "hedge_won"]);
    expect(r.events.filter((e) => !(e in known))).toEqual([]);
    expect(m.create).toHaveBeenCalledTimes(4);
  });
});

describe("combine: invalid answers", () => {
  it("gives an invalid answer one corrective retry with feedback, then fizzles", async () => {
    m.create.mockImplementation(after(1_500, ECHO));
    const r = await run();
    expect(r.error).toBeInstanceOf(Fizzled);
    expect(r).toMatchObject({ events: ["corrected"], ms: 3_000 }); // once: the second invalid answer gets no retry
    expect(m.create).toHaveBeenCalledTimes(2);
    expect([bodyOf(0).model, bodyOf(1).model]).toEqual([COMBINE_MODEL, COMBINE_MODEL]); // the retry is no fallback
    expect(inputOf(1).slice(0, -2)).toEqual(inputOf(0));
    expect(inputOf(1).slice(-2).map((i) => i.role)).toEqual(["assistant", "user"]);
  });

  it("asks an empty or cut-off answer again as it is, and reports that as corrected too", async () => {
    const CUT_OFF = { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output_text: '{"name":"Ste' };
    for (const first of [CUT_OFF, { status: "completed", output_text: "" }]) {
      m.create.mockReset();
      m.create.mockImplementationOnce(after(1_000, first)).mockImplementationOnce(after(1_000, STEAM));
      const r = await run();
      expect(r.result).toMatchObject({ name: "Steam" });
      expect(r).toMatchObject({ events: ["corrected"], ms: 2_000 });
      expect(inputOf(1)).toEqual(inputOf(0));
    }
  });

  it("still corrects an invalid answer that came at 8 s", async () => {
    m.create.mockImplementationOnce(after(8_000, ECHO)).mockImplementationOnce(hang).mockImplementationOnce(after(1_000, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged", "late", "corrected"], ms: 9_000 });
    expect(m.create).toHaveBeenCalledTimes(3); // first, its fallback, the corrective call
    expect([0, 1, 2].map((call) => bodyOf(call).model)).toEqual([COMBINE_MODEL, FALLBACK_MODEL, COMBINE_MODEL]);
    expect(options(2).timeout).toBe(DEADLINE_MS - 8_000);
  });

  it("gives the corrective retry its own fallback, 5 s after the retry was asked", async () => {
    m.create.mockImplementationOnce(after(1_000, ECHO)).mockImplementationOnce(hang).mockImplementationOnce(after(500, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    // Not at 5 s of the combine: the timer is the corrective ask's own.
    expect(r).toMatchObject({ events: ["corrected", "hedged", "hedge_won"], ms: 1_000 + HEDGE_AFTER_MS + 500, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(3);
    expect([0, 1, 2].map((call) => bodyOf(call).model)).toEqual([COMBINE_MODEL, COMBINE_MODEL, FALLBACK_MODEL]);
    expect({ ...bodyOf(2), model: COMBINE_MODEL }).toEqual(bodyOf(1)); // the corrective request, feedback included
    expect(options(2).timeout).toBe(DEADLINE_MS - 1_000 - HEDGE_AFTER_MS);
  });

  it("fails with kind late_invalid when an invalid answer came at 10.5 s", async () => {
    m.create.mockImplementationOnce(after(10_500, ECHO)).mockImplementation(hang);
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "late_invalid" }, events: ["hedged", "late"], ms: 10_500 }); // no "corrected": nothing was sent
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledWith("[llm] no time for a corrective retry", expect.stringContaining("one of the ingredients"), "10500ms");
  });

  it("corrects while exactly MIN_CORRECTIVE_MS is left, and not a moment later", async () => {
    const last = DEADLINE_MS - MIN_CORRECTIVE_MS;
    m.create.mockImplementationOnce(after(last, ECHO)).mockImplementationOnce(hang).mockImplementationOnce(after(1_000, STEAM));
    expect(await run()).toMatchObject({ result: { name: "Steam" }, events: ["hedged", "late", "corrected"] });
    m.create.mockReset();
    m.create.mockImplementationOnce(after(last + 1, ECHO)).mockImplementation(hang);
    expect(await run()).toMatchObject({ error: { kind: "late_invalid" }, events: ["hedged", "late"] });
  });

  it("fails with kind timeout at the deadline when the corrective call hangs", async () => {
    m.create.mockImplementationOnce(after(9_000, ECHO)).mockImplementation(hang);
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: ["hedged", "late", "corrected"], ms: DEADLINE_MS, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(3); // first, its fallback, the corrective call (too late for a fallback of its own)
    expect(options(2).timeout).toBe(DEADLINE_MS - 9_000);
    expect([0, 1, 2].map((call) => options(call).signal.aborted)).toEqual([false, true, true]);
  });

  it("makes four calls at most: the first, its fallback, the corrective retry, its fallback, and fails with kind timeout at the deadline", async () => {
    // An invalid answer at 5.5 s, after its fallback started: the corrective call has time for a fallback too (at 10.5 s).
    m.create.mockImplementationOnce(after(5_500, ECHO)).mockImplementation(hang);
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: ["hedged", "late", "corrected", "hedged"], ms: DEADLINE_MS, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(4);
    expect([0, 1, 2, 3].map((call) => bodyOf(call).model)).toEqual([COMBINE_MODEL, FALLBACK_MODEL, COMBINE_MODEL, FALLBACK_MODEL]);
    expect({ ...bodyOf(3), model: COMBINE_MODEL }).toEqual(bodyOf(2));
    expect([1, 2, 3].map((call) => options(call).timeout)).toEqual([DEADLINE_MS - HEDGE_AFTER_MS, DEADLINE_MS - 5_500, DEADLINE_MS - 5_500 - HEDGE_AFTER_MS]);
    expect([0, 1, 2, 3].map((call) => options(call).signal.aborted)).toEqual([false, true, true, true]);
  });
});

describe("combine: the corrective retry goes to the model that answered", () => {
  /**
   * A first attempt that the fallback wins at 5.5 s with an invalid answer, then `corrective` for
   * the retry. Any call after those three would answer Steam at once, and be counted.
   */
  const afterFallbackAnswer = (corrective: ReturnType<typeof after>) =>
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(500, ECHO)).mockImplementationOnce(corrective).mockImplementation(after(100, STEAM));
  const WON = ["hedged", "hedge_won", "late", "corrected"]; // "corrected" once, whichever model gets the retry

  it("sends it straight to the fallback model after a fallback answer, and returns its valid answer", async () => {
    afterFallbackAnswer(after(1_000, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: WON, ms: HEDGE_AFTER_MS + 500 + 1_000, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(3);
    expect([0, 1, 2].map((call) => bodyOf(call).model)).toEqual([COMBINE_MODEL, FALLBACK_MODEL, FALLBACK_MODEL]);
    // The fallback's own request again, with its invalid answer and the feedback added.
    expect({ ...bodyOf(2), input: inputOf(2).slice(0, -2) }).toEqual(bodyOf(1));
    expect(inputOf(2).slice(-2).map((i) => i.role)).toEqual(["assistant", "user"]);
    expect(options(2).timeout).toBe(DEADLINE_MS - HEDGE_AFTER_MS - 500); // what was left
    expect(options(2).signal.aborted).toBe(false);
  });

  it("makes that the only call of the retry: no timer and no second call, even 5 s later", async () => {
    // It answers 5.5 s after it was asked. A main-model retry would have got its fallback call at 5 s (1.5 s were left).
    afterFallbackAnswer(after(5_500, STEAM));
    const events: CombineEvent[] = [];
    const answer = combine(["Fire", "Water"], "sid", [], (e) => events.push(e));
    await vi.advanceTimersByTimeAsync(HEDGE_AFTER_MS + 500);
    expect(m.create).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1); // the pending call itself: no fallback timer beside it
    await vi.advanceTimersByTimeAsync(HEDGE_AFTER_MS);
    expect(m.create).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(500);
    expect(await answer).toMatchObject({ name: "Steam" });
    expect(m.create).toHaveBeenCalledTimes(3);
    expect(events).toEqual(WON); // no second "hedged"
  });

  it("fails with AiUnavailable when that one call fails, whatever the error, with no other call", async () => {
    const cases: [outcome: ReturnType<typeof after>, kind: string, ms: number][] = [
      [after(300, httpError(500)), "http_5xx", HEDGE_AFTER_MS + 800],
      [after(300, httpError(429)), "http_429", HEDGE_AFTER_MS + 800],
      [after(300, httpError(undefined)), "conn", HEDGE_AFTER_MS + 800],
      [after(300, httpError(400)), "other", HEDGE_AFTER_MS + 800],
      [hang, "timeout", DEADLINE_MS],
    ];
    for (const [outcome, kind, ms] of cases) {
      m.create.mockReset();
      afterFallbackAnswer(outcome);
      const r = await run();
      expect(r.error).toBeInstanceOf(AiUnavailable);
      expect(r).toMatchObject({ error: { kind }, events: WON, ms, timers: 0 }); // no "retried": a transient error is not retried either
      expect(m.create).toHaveBeenCalledTimes(3);
      expect(vi.mocked(console.warn).mock.calls.at(-1)![0]).toBe("[llm] fallback request failed");
    }
  });

  it("does the same after a fallback answer that a failed first call started", async () => {
    m.create
      .mockImplementationOnce(after(200, httpError(503)))
      .mockImplementationOnce(after(1_000, ECHO))
      .mockImplementationOnce(after(5_500, STEAM))
      .mockImplementation(after(100, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["retried", "corrected"], ms: 1_200 + 5_500, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(3);
    expect([0, 1, 2].map((call) => bodyOf(call).model)).toEqual([COMBINE_MODEL, FALLBACK_MODEL, FALLBACK_MODEL]);
  });

  it("starts on the main model, with its own fallback timer, after a main-model answer, also one that came while its fallback was running", async () => {
    m.create
      .mockImplementationOnce(after(5_500, ECHO)) // the main model answers after its fallback call started
      .mockImplementationOnce(hang)
      .mockImplementationOnce(hang) // the corrective call
      .mockImplementationOnce(after(500, STEAM)); // its fallback, 5 s after it
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged", "late", "corrected", "hedged", "hedge_won"], ms: 5_500 + HEDGE_AFTER_MS + 500, timers: 0 });
    expect([0, 1, 2, 3].map((call) => bodyOf(call).model)).toEqual([COMBINE_MODEL, FALLBACK_MODEL, COMBINE_MODEL, FALLBACK_MODEL]);
    expect(options(3).timeout).toBe(DEADLINE_MS - 5_500 - HEDGE_AFTER_MS);
  });
});

describe("combine: the fallback gate", () => {
  const yes = () => vi.fn(async () => true);
  const no = () => vi.fn(async () => false);
  /** A gate that answers `ok` after `ms`. */
  const slowly = (ok: boolean, ms: number) => vi.fn(() => new Promise<boolean>((resolve) => setTimeout(() => resolve(ok), ms)));
  /** A gate the test answers by hand, with no timer of its own. */
  function held() {
    let answer!: (ok: boolean) => void;
    const gate = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
    return { gate, answer: (ok: boolean) => answer(ok) };
  }
  const gateWarnings = () => vi.mocked(console.warn).mock.calls.filter((c) => c[0] === "[llm] fallback gate");
  /** combine() with a gate, left running for the test to step the clock. */
  const ask = (gate: FallbackGate, events: CombineEvent[] = []) => ({
    events,
    done: combine(["Fire", "Water"], "sid", [], (e) => events.push(e), undefined, gate).catch((e: unknown) => e),
  });

  it("is asked only when a fallback call is about to start: never for an answer in time, at 5 s for a slow one, at once for a failed one", async () => {
    const gate = yes();
    m.create.mockImplementation(after(HEDGE_AFTER_MS - 1, STEAM));
    expect(await run(0, gate)).toMatchObject({ result: { name: "Steam" }, events: [], timers: 0 });
    expect(gate).not.toHaveBeenCalled();
    // A slow first call: asked at 5 s and not a millisecond before, and the fallback call starts in that moment.
    m.create.mockReset();
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(1_200, STEAM));
    const slow = ask(gate);
    await vi.advanceTimersByTimeAsync(HEDGE_AFTER_MS - 1);
    expect(gate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(options(1).timeout).toBe(DEADLINE_MS - HEDGE_AFTER_MS);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(await slow.done).toMatchObject({ name: "Steam" });
    expect(slow.events).toEqual(["hedged", "hedge_won", "late"]);
    expect(gate).toHaveBeenCalledTimes(1);
    // A first call that fails with a transient error: asked then.
    m.create.mockReset();
    gate.mockClear();
    m.create.mockImplementationOnce(after(200, httpError(500))).mockImplementationOnce(after(1_000, STEAM));
    expect(await run(0, gate)).toMatchObject({ result: { name: "Steam" }, events: ["retried"], ms: 1_200, timers: 0 });
    expect(gate).toHaveBeenCalledTimes(1);
    // A 400 is final, and with under 1 s left no call could start: nothing to ask about.
    m.create.mockReset();
    gate.mockClear();
    m.create.mockImplementation(after(200, httpError(400)));
    expect(await run(0, gate)).toMatchObject({ error: { kind: "other" }, events: [] });
    m.create.mockReset();
    m.create.mockImplementation(hang);
    expect(await run(DEADLINE_MS - HEDGE_AFTER_MS - 999, gate)).toMatchObject({ error: { kind: "timeout" }, events: [] });
    expect(gate).not.toHaveBeenCalled();
    expect(gateWarnings()).toEqual([]);
  });

  it("starts no second call when it says no at 5 s, and still uses the first call's late answer", async () => {
    const gate = no();
    m.create.mockImplementationOnce(after(7_000, STEAM)).mockImplementation(after(100, STEAM));
    const r = await run(0, gate);
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["late"], ms: 7_000, timers: 0 }); // no "hedged": no fallback call started
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(bodyOf(0).model).toBe(COMBINE_MODEL);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(gateWarnings()).toEqual([]);
  });

  it("goes on with the first call alone after a no: its later failure or timeout fails the ask, and the gate is not asked again", async () => {
    const cases: [first: ReturnType<typeof after>, kind: string, ms: number][] = [
      [after(7_000, httpError(503)), "http_5xx", 7_000],
      [hang, "timeout", DEADLINE_MS],
    ];
    for (const [first, kind, ms] of cases) {
      const gate = no();
      m.create.mockReset();
      m.create.mockImplementationOnce(first).mockImplementation(after(100, STEAM));
      const r = await run(0, gate);
      expect(r.error).toBeInstanceOf(AiUnavailable);
      expect(r).toMatchObject({ error: { kind }, events: [], ms, timers: 0 }); // no "retried"
      expect(m.create).toHaveBeenCalledTimes(1);
      expect(gate).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects with the first call's error when it says no after a transient failure", async () => {
    const gate = no();
    const failed = httpError(500);
    m.create.mockImplementationOnce(after(200, failed)).mockImplementation(after(100, STEAM));
    const r = await run(0, gate);
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "http_5xx" }, events: [], ms: 200, timers: 0 }); // no "retried"
    expect(causeOf(r)).toBe(failed);
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(gate).toHaveBeenCalledTimes(1);
  });

  it("lets the fallback call start when the gate throws, with one warning", async () => {
    const rejects = vi.fn(async (): Promise<boolean> => Promise.reject(new Error("db down")));
    const throws = vi.fn((): Promise<boolean> => {
      throw new Error("db down"); // before it returns any promise
    });
    for (const gate of [rejects, throws]) {
      m.create.mockReset();
      vi.mocked(console.warn).mockClear();
      m.create.mockImplementationOnce(hang).mockImplementationOnce(after(1_200, STEAM));
      const r = await run(0, gate);
      expect(r).toMatchObject({ result: { name: "Steam" }, events: ["hedged", "hedge_won", "late"], ms: HEDGE_AFTER_MS + 1_200, timers: 0 });
      expect(gate).toHaveBeenCalledTimes(1);
      expect(gateWarnings()).toEqual([["[llm] fallback gate", "failed: db down", `${HEDGE_AFTER_MS}ms`]]);
    }
    // The same for the fallback call of a failed first call.
    m.create.mockReset();
    vi.mocked(console.warn).mockClear();
    m.create.mockImplementationOnce(after(200, httpError(500))).mockImplementationOnce(after(1_000, STEAM));
    expect(await run(0, rejects)).toMatchObject({ result: { name: "Steam" }, events: ["retried"], ms: 1_200, timers: 0 });
    expect(gateWarnings()).toEqual([["[llm] fallback gate", "failed: db down", "200ms"]]);
  });

  it("lets the fallback call start 300 ms on when the gate has not answered, with one warning, whatever it says later", async () => {
    const late: FallbackGate[] = [
      slowly(false, 1_000), // a no that comes too late to count
      () => new Promise<boolean>((_, reject) => setTimeout(() => reject(new Error("db down")), 1_000)),
      () => new Promise<boolean>(() => {}), // never
    ];
    for (const gate of late) {
      m.create.mockReset();
      vi.mocked(console.warn).mockClear();
      m.create.mockImplementationOnce(hang).mockImplementationOnce(after(1_200, STEAM));
      const r = await run(0, gate);
      expect(r).toMatchObject({ result: { name: "Steam" }, events: ["hedged", "hedge_won", "late"], ms: HEDGE_AFTER_MS + 300 + 1_200 });
      expect(m.create).toHaveBeenCalledTimes(2);
      expect(options(1).timeout).toBe(DEADLINE_MS - HEDGE_AFTER_MS - 300);
      expect(gateWarnings()).toEqual([["[llm] fallback gate", "unanswered after 300ms", `${HEDGE_AFTER_MS + 300}ms`]]);
    }
  });

  it("obeys an answer that comes within 300 ms: yes starts the fallback call then, no starts none", async () => {
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(1_200, STEAM));
    let r = await run(0, slowly(true, 299));
    expect(r).toMatchObject({ result: { name: "Steam" }, events: ["hedged", "hedge_won", "late"], ms: HEDGE_AFTER_MS + 299 + 1_200, timers: 0 });
    expect(options(1).timeout).toBe(DEADLINE_MS - HEDGE_AFTER_MS - 299);
    m.create.mockReset();
    m.create.mockImplementationOnce(after(7_000, STEAM)).mockImplementation(after(100, STEAM));
    r = await run(0, slowly(false, 299));
    expect(r).toMatchObject({ result: { name: "Steam" }, events: ["late"], ms: 7_000, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(gateWarnings()).toEqual([]);
  });

  it("uses an answer of the first call that comes while the gate is asked, no later for it, and starts no fallback call", async () => {
    const h = held();
    const t0 = Date.now();
    m.create.mockImplementationOnce(after(HEDGE_AFTER_MS + 100, STEAM)).mockImplementation(after(100, STEAM));
    const a = ask(h.gate);
    await vi.advanceTimersByTimeAsync(HEDGE_AFTER_MS + 100);
    expect(await a.done).toMatchObject({ name: "Steam" });
    expect(Date.now() - t0).toBe(HEDGE_AFTER_MS + 100); // answered the moment the first call did
    expect(vi.getTimerCount()).toBe(0); // the gate's 300 ms limit is dropped with the ask
    expect(h.gate).toHaveBeenCalledTimes(1);
    h.answer(true); // too late to matter, with most of the deadline left
    await vi.advanceTimersByTimeAsync(1_000);
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(a.events).toEqual(["late"]);
    expect(gateWarnings()).toEqual([]);
    // A 400 of the first call in that time fails the ask at once, as ever, and a yes after it starts nothing.
    const h2 = held();
    m.create.mockReset();
    m.create.mockImplementationOnce(after(HEDGE_AFTER_MS + 100, httpError(400))).mockImplementation(after(100, STEAM));
    const b = ask(h2.gate);
    await vi.advanceTimersByTimeAsync(HEDGE_AFTER_MS + 100);
    expect(await b.done).toMatchObject({ name: "AiUnavailable", kind: "other" });
    expect(vi.getTimerCount()).toBe(0);
    h2.answer(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(b.events).toEqual([]);
    // A gate that throws after the answer is not worth a warning.
    const throwsLate = vi.fn(() => new Promise<boolean>((_, reject) => setTimeout(() => reject(new Error("db down")), 200)));
    m.create.mockReset();
    m.create.mockImplementationOnce(after(HEDGE_AFTER_MS + 100, STEAM)).mockImplementation(after(100, STEAM));
    expect(await run(0, throwsLate)).toMatchObject({ result: { name: "Steam" }, events: ["late"], ms: HEDGE_AFTER_MS + 100 });
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(gateWarnings()).toEqual([]);
  });

  it("waits for the gate when the first call fails while it is asked: yes starts the fallback call as a retry, no rejects", async () => {
    let h = held();
    m.create.mockImplementationOnce(after(HEDGE_AFTER_MS + 100, httpError(503))).mockImplementationOnce(after(1_000, STEAM));
    let a = ask(h.gate);
    await vi.advanceTimersByTimeAsync(HEDGE_AFTER_MS + 200);
    expect(m.create).toHaveBeenCalledTimes(1); // the first call failed at 5.1 s and nothing has started
    h.answer(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await a.done).toMatchObject({ name: "Steam" });
    expect(a.events).toEqual(["retried", "late"]); // the first call had failed when the fallback call started: not "hedged", no "hedge_won"
    expect(h.gate).toHaveBeenCalledTimes(1); // by the timer; the failure did not ask again
    expect(options(1).timeout).toBe(DEADLINE_MS - HEDGE_AFTER_MS - 200);
    // No: the first call's error.
    h = held();
    const failed = httpError(503);
    m.create.mockReset();
    m.create.mockImplementationOnce(after(HEDGE_AFTER_MS + 100, failed)).mockImplementation(after(100, STEAM));
    a = ask(h.gate);
    await vi.advanceTimersByTimeAsync(HEDGE_AFTER_MS + 200);
    h.answer(false);
    const error = await a.done;
    expect(error).toBeInstanceOf(AiUnavailable);
    expect(error).toMatchObject({ kind: "http_5xx" });
    expect((error as Error).cause).toBe(failed);
    expect(a.events).toEqual([]);
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is asked once when the 5 s timer falls while a failed first call's fallback is being asked about", async () => {
    const h = held();
    m.create.mockImplementationOnce(after(HEDGE_AFTER_MS - 100, httpError(503))).mockImplementationOnce(after(1_000, STEAM));
    const a = ask(h.gate);
    await vi.advanceTimersByTimeAsync(HEDGE_AFTER_MS + 100);
    expect(h.gate).toHaveBeenCalledTimes(1);
    expect(m.create).toHaveBeenCalledTimes(1);
    h.answer(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await a.done).toMatchObject({ name: "Steam" });
    expect(a.events).toEqual(["retried", "late"]);
    expect(m.create).toHaveBeenCalledTimes(2);
  });

  it("starts no fallback call when the gate's answer comes with under 1 s of the deadline left", async () => {
    // The deadline began 5.9 s before this ask: 1.1 s are left when the call is due, 0.9 s when the gate has said yes.
    const gate = slowly(true, 200);
    m.create.mockImplementation(hang);
    const r = await run(DEADLINE_MS - HEDGE_AFTER_MS - 1_100, gate);
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: [], ms: HEDGE_AFTER_MS + 1_100, timers: 0 });
    expect(gate).toHaveBeenCalledTimes(1);
    expect(m.create).toHaveBeenCalledTimes(1);
  });

  it("is not asked about the corrective retry that goes straight to the fallback model", async () => {
    const gate = vi.fn<FallbackGate>().mockResolvedValueOnce(true).mockResolvedValue(false);
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(500, ECHO)).mockImplementationOnce(after(1_000, STEAM));
    const r = await run(0, gate);
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged", "hedge_won", "late", "corrected"], ms: HEDGE_AFTER_MS + 1_500, timers: 0 });
    expect([0, 1, 2].map((call) => bodyOf(call).model)).toEqual([COMBINE_MODEL, FALLBACK_MODEL, FALLBACK_MODEL]);
    expect(gate).toHaveBeenCalledTimes(1); // for the rescue call at 5 s; asked again it would have said no
  });

  it("is asked again for the fallback call of a corrective retry on the main model, and of a second ask", async () => {
    const gate = vi.fn<FallbackGate>().mockResolvedValueOnce(true).mockResolvedValue(false);
    m.create.mockImplementationOnce(after(5_500, ECHO)).mockImplementation(hang);
    const r = await run(0, gate);
    // Yes to the first question's fallback call; no to the corrective retry's, due at 10.5 s.
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: ["hedged", "late", "corrected"], ms: DEADLINE_MS, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(3);
    expect(gate).toHaveBeenCalledTimes(2);
    // A second ask (CombineRun): its one question is gated like any other.
    const refuse = no();
    m.create.mockReset();
    m.create.mockImplementation(hang);
    const owned = [{ key: "steam", because: "the player already has that; give the next most natural result" }];
    const second = combine(["Fire", "Water"], "sid", owned, () => {}, { started: Date.now(), answer: STEAM.output_text }, refuse).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(await second).toMatchObject({ kind: "timeout" });
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(refuse).toHaveBeenCalledTimes(1);
  });
});

describe("combine: a second ask (CombineRun)", () => {
  const GEYSER = answer({ name: "Geyser", emoji: "⛲", description: "Hot water bursting up.", notable: false, icon: "a geyser" });
  const OWNED = [{ key: "steam", because: "the player already has that; give the next most natural result" }];
  const turns = (call: number) => inputOf(call) as { role: string; content: string }[];

  /** The first ask: Steam after `ms` (a fallback call, if it gets one, never answers). */
  async function firstAsk(ms: number): Promise<CombineRun> {
    const run: CombineRun = { started: Date.now() };
    m.create.mockImplementationOnce(after(ms, STEAM)).mockImplementation(hang);
    const first = combine(["Fire", "Water"], "sid", [], () => {}, run);
    await vi.advanceTimersByTimeAsync(ms);
    expect(await first).toMatchObject({ name: "Steam" });
    return run;
  }

  it("starts from the first answer: one corrective call, inside the first ask's deadline", async () => {
    const run = await firstAsk(1_500);
    expect(run.answer).toBe(STEAM.output_text);
    m.create.mockImplementationOnce(after(1_000, GEYSER));
    const events: CombineEvent[] = [];
    const second = combine(["Fire", "Water"], "sid", OWNED, (e) => events.push(e), run);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await second).toMatchObject({ name: "Geyser", key: "geyser" });
    expect(m.create).toHaveBeenCalledTimes(2); // Steam was not asked for again
    expect(bodyOf(1).model).toBe(COMBINE_MODEL); // a second ask starts on the main model
    expect(options(1).timeout).toBe(DEADLINE_MS - 1_500);
    expect(turns(1).slice(0, -2)).toEqual(turns(0));
    expect(turns(1).at(-2)).toEqual({ role: "assistant", content: STEAM.output_text });
    expect(turns(1).at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("the player already has that; give the next most natural result") });
    expect(events).toEqual(["corrected"]); // the one question of a second ask is the corrective retry
    expect(run.answer).toBe(GEYSER.output_text);
  });

  it("fizzles on an invalid second answer, or the same one again, without another call", async () => {
    for (const again of [ECHO, STEAM]) {
      m.create.mockReset();
      const run = await firstAsk(1_500);
      m.create.mockImplementationOnce(after(1_000, again)).mockImplementation(hang);
      const second = combine(["Fire", "Water"], "sid", OWNED, () => {}, run).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await second).toBeInstanceOf(Fizzled);
      expect(m.create).toHaveBeenCalledTimes(2);
    }
  });

  it("gives the second ask its fallback call and fails at the one deadline, measured from the first ask", async () => {
    const run = await firstAsk(2_000);
    m.create.mockImplementation(hang);
    const events: CombineEvent[] = [];
    let failed: unknown;
    void combine(["Fire", "Water"], "sid", OWNED, (e) => events.push(e), run).catch((e: unknown) => (failed = e));
    await vi.advanceTimersByTimeAsync(DEADLINE_MS - 2_000 - 1);
    expect(failed).toBeUndefined(); // still waiting 1 ms before the deadline
    await vi.advanceTimersByTimeAsync(1);
    expect(failed).toBeInstanceOf(AiUnavailable);
    expect(failed).toMatchObject({ kind: "timeout" });
    expect(Date.now() - run.started).toBe(DEADLINE_MS);
    expect(events).toEqual(["corrected", "hedged"]); // never "late": that is about the first answer
    expect(m.create).toHaveBeenCalledTimes(3); // the first ask's one call, then the corrective call and its fallback
    expect([1, 2].map((call) => bodyOf(call).model)).toEqual([COMBINE_MODEL, FALLBACK_MODEL]);
    expect([1, 2].map((call) => options(call).timeout)).toEqual([DEADLINE_MS - 2_000, DEADLINE_MS - 2_000 - HEDGE_AFTER_MS]);
  });

  it("starts the second ask on the main model, with its fallback timer, also when the fallback gave the first answer", async () => {
    const run: CombineRun = { started: Date.now() };
    m.create.mockImplementationOnce(after(200, httpError(500))).mockImplementationOnce(after(1_000, STEAM));
    const first = combine(["Fire", "Water"], "sid", [], () => {}, run);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(await first).toMatchObject({ name: "Steam" });
    expect(bodyOf(1).model).toBe(FALLBACK_MODEL); // run.answer is the fallback model's
    // This combine() made no first call, so its corrective retry is asked like any first question.
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(500, GEYSER));
    const events: CombineEvent[] = [];
    const second = combine(["Fire", "Water"], "sid", OWNED, (e) => events.push(e), run);
    await vi.advanceTimersByTimeAsync(HEDGE_AFTER_MS + 500);
    expect(await second).toMatchObject({ name: "Geyser" });
    expect(m.create).toHaveBeenCalledTimes(4);
    expect([2, 3].map((call) => bodyOf(call).model)).toEqual([COMBINE_MODEL, FALLBACK_MODEL]);
    expect(options(3).timeout).toBe(DEADLINE_MS - 1_200 - HEDGE_AFTER_MS);
    expect(events).toEqual(["corrected", "hedged", "hedge_won"]);
  });

  it("makes no call when too little of the deadline is left to correct", async () => {
    const run = await firstAsk(DEADLINE_MS - MIN_CORRECTIVE_MS + 1);
    m.create.mockClear();
    await expect(combine(["Fire", "Water"], "sid", OWNED, () => {}, run)).rejects.toMatchObject({ kind: "late_invalid" });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("measures the deadline from a given start, and gives a still-valid answer back unasked", async () => {
    m.create.mockImplementation(after(1_000, STEAM));
    const late = combine(["Fire", "Water"], "sid", [], () => {}, { started: Date.now() - 4_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await late).toMatchObject({ name: "Steam" });
    expect(options(0).timeout).toBe(DEADLINE_MS - 4_000);
    m.create.mockClear();
    await expect(combine(["Fire", "Water"], "sid", [], () => {}, { started: Date.now(), answer: STEAM.output_text })).resolves.toMatchObject({ name: "Steam" });
    expect(m.create).not.toHaveBeenCalled();
  });
});

describe("combine: the avoid names in the first question (avoidFirst)", () => {
  const LAKE = { key: "lake", because: "that is what Water + Water already makes", name: "Lake" };
  const LAVA = { key: "lava", because: "that is what Fire + Fire already makes" }; // no display name: the key stands in
  const AVOID = [LAKE, LAVA];
  const WITH = buildCombineInput(["Fire", "Water"], ["Lake", "lava"]);
  const WITHOUT = buildCombineInput(["Fire", "Water"]);
  /** The text of the user turn at `index` of a call's input (negative from the end). */
  const userText = (call: number, index: number) => (inputOf(call).at(index) as unknown as { content: string }).content;
  /** `p` run to its end on the fake clock. */
  const settled = async <T>(p: Promise<T>) => {
    await vi.advanceTimersByTimeAsync(DEADLINE_MS + 5_000);
    return p;
  };
  /** One combine() on the fake clock, with `events` and their kinds. */
  async function ask(avoidFirst: boolean) {
    const events: [CombineEvent, string | undefined][] = [];
    const done = combine(["Fire", "Water"], "sid", AVOID, (e, kind) => events.push([e, kind]), { started: Date.now() }, undefined, avoidFirst).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS + 5_000);
    return { out: await done, events };
  }

  it("names the avoid list in the treatment half's first question, and not in the control half's", async () => {
    expect(WITH).toContain('already make ["Lake","lava"]');
    m.create.mockImplementation(after(1_000, STEAM));
    await ask(true);
    expect(userText(0, -1)).toBe(WITH);
    m.create.mockClear();
    await ask(false);
    expect(userText(0, -1)).toBe(WITHOUT);
    m.create.mockClear();
    await settled(combine(["Fire", "Water"], "sid", AVOID)); // the default is control
    expect(userText(0, -1)).toBe(WITHOUT);
  });

  it("gives the fallback call of a late first question the same names", async () => {
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(500, STEAM));
    const { out, events } = await ask(true);
    expect(out).toMatchObject({ name: "Steam" });
    expect(events.map(([e]) => e)).toEqual(["hedged", "hedge_won", "late"]);
    expect([bodyOf(0).model, bodyOf(1).model]).toEqual([COMBINE_MODEL, FALLBACK_MODEL]);
    expect(userText(1, -1)).toBe(WITH);
    expect({ ...bodyOf(1), model: COMBINE_MODEL }).toEqual(bodyOf(0));
  });

  it("keeps the names in the question the corrective retry repeats, and reports the retry's reason", async () => {
    m.create.mockImplementationOnce(after(1_000, answer({ name: "Lake", emoji: "🏞️", description: "A lake.", notable: false, icon: "a lake" }))).mockImplementationOnce(after(1_000, STEAM));
    const { out, events } = await ask(true);
    expect(out).toMatchObject({ name: "Steam" });
    expect(events).toEqual([["corrected", "subset_collision"]]);
    expect(userText(1, -1)).toMatch(/^Rejected by the game's checker: that is what Water \+ Water already makes; the result must need every ingredient\./);
    expect(userText(1, -1).endsWith(`:\n${WITH}`)).toBe(true);
  });

  it("reports the kind of every correction, in either half, and none with other events", async () => {
    m.create.mockImplementationOnce(after(1_000, ECHO)).mockImplementationOnce(after(1_000, STEAM));
    expect((await ask(false)).events).toEqual([["corrected", "ingredient"]]);
    m.create.mockReset();
    m.create.mockImplementationOnce(after(1_000, { status: "completed", output_text: "" })).mockImplementationOnce(after(1_000, STEAM));
    expect((await ask(true)).events).toEqual([["corrected", "empty"]]);
    m.create.mockReset();
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(500, STEAM));
    expect((await ask(false)).events).toEqual([["hedged", undefined], ["hedge_won", undefined], ["late", undefined]]);
  });

  it("never names an answer the player owns (a second ask's), and a second ask sends no first question", async () => {
    const owned = { key: "steam", because: ALREADY_OWNED, name: "Steam" };
    expect(avoidNames([LAKE, owned, LAVA])).toEqual(["Lake", "lava"]);
    expect(avoidNames([owned])).toEqual([]);
    // A second ask starts from the first answer: its one call is the corrective retry, whose question has no names.
    m.create.mockImplementation(after(1_000, GEYSER_ANSWER));
    await settled(combine(["Fire", "Water"], "sid", [...AVOID, owned], () => {}, { started: Date.now(), answer: STEAM.output_text }));
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(userText(0, 0 - 3)).toBe(WITHOUT);
  });
});

const GEYSER_ANSWER = answer({ name: "Geyser", emoji: "⛲", description: "Hot spring.", notable: false, icon: "a geyser" });
