import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailable, Fizzled, type ElementProposal } from "./common.ts";
import { DEADLINE_MS, HEDGE_AFTER_MS, MIN_CORRECTIVE_MS, combine, type CombineEvent, type CombineRun } from "./llm.ts";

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

/** Run combine() to its end on the fake clock. */
async function run(): Promise<Run> {
  const events: CombineEvent[] = [];
  const t0 = Date.now();
  const out: Run = { events, ms: -1, timers: -1 };
  const done = combine(["Fire", "Water"], "sid", [], (e) => events.push(e))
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
  it("keeps the worst case under the client's 15 s timeout", () => {
    expect(DEADLINE_MS).toBeLessThan(15_000);
    expect(HEDGE_AFTER_MS).toBeLessThan(DEADLINE_MS - MIN_CORRECTIVE_MS);
  });

  it("answers fast with one call, SDK retries off, and reports nothing", async () => {
    m.create.mockImplementation(after(1_500, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: [], ms: 1_500 });
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(options(0)).toEqual({ timeout: DEADLINE_MS, signal: expect.any(AbortSignal) });
    expect(options(0).signal.aborted).toBe(false);
    expect(m.clientOptions.at(-1)).toMatchObject({ timeout: DEADLINE_MS, maxRetries: 0 });
  });

  it("hedges a call that has not answered after 3 s and uses the hedge's answer", async () => {
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(1_200, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged", "hedge_won"], ms: HEDGE_AFTER_MS + 1_200, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(m.create.mock.calls[1]![0]).toEqual(m.create.mock.calls[0]![0]); // identical request
    expect(options(1).timeout).toBe(DEADLINE_MS - HEDGE_AFTER_MS); // what was left
  });

  it("uses the first call when it answers before its hedge", async () => {
    m.create.mockImplementationOnce(after(4_000, STEAM)).mockImplementationOnce(hang);
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged"], ms: 4_000 });
    expect(m.create).toHaveBeenCalledTimes(2);
  });

  it("aborts the losing call, never the winner", async () => {
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(1_200, STEAM));
    await run();
    expect([options(0).signal.aborted, options(1).signal.aborted]).toEqual([true, false]);
    m.create.mockReset();
    m.create.mockImplementationOnce(after(4_000, STEAM)).mockImplementationOnce(hang);
    await run();
    expect([options(0).signal.aborted, options(1).signal.aborted]).toEqual([false, true]);
  });

  it("starts the second call at once when the first fails with a transient error", async () => {
    m.create.mockImplementationOnce(after(200, httpError(500))).mockImplementationOnce(after(1_000, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["retried"], ms: 1_200 });
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(options(1).timeout).toBe(DEADLINE_MS - 200);
  });

  it("waits for a running hedge when the first call fails, and never starts a third", async () => {
    m.create.mockImplementationOnce(after(3_500, httpError(502))).mockImplementationOnce(after(1_000, STEAM)).mockImplementation(hang);
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged", "hedge_won"], ms: 4_000 });
    expect(m.create).toHaveBeenCalledTimes(2);
  });

  it("keeps waiting for the first call when its hedge fails, and uses its answer", async () => {
    m.create.mockImplementationOnce(after(5_000, STEAM)).mockImplementationOnce(after(300, httpError(500))).mockImplementation(hang);
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged"], ms: 5_000, timers: 0 }); // no hedge_won
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledWith("[llm] request failed", 500, "", "HTTP 500", `${HEDGE_AFTER_MS + 300}ms`);
    // The winner is never aborted; the hedge had already failed, so aborting it does nothing.
    expect([options(0).signal.aborted, options(1).signal.aborted]).toEqual([false, true]);
  });

  it("fails at once when the hedge gets a 400, and aborts the first call", async () => {
    m.create.mockImplementationOnce(hang).mockImplementationOnce(after(300, httpError(400))).mockImplementation(hang);
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "other" }, events: ["hedged"], ms: HEDGE_AFTER_MS + 300, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(2);
    expect([options(0).signal.aborted, options(1).signal.aborted]).toEqual([true, true]);
  });

  it("fails a 400 at once, with no second call", async () => {
    m.create.mockImplementation(after(200, httpError(400)));
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "other" }, events: [], ms: 200 });
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith("[llm] request failed", 400, "", "HTTP 400", "200ms");
  });

  it("fails with kind timeout at the deadline when both calls hang, never later", async () => {
    m.create.mockImplementation(hang);
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: ["hedged"], ms: DEADLINE_MS });
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenLastCalledWith("[llm] request failed", "", "", "Request timed out.", `${DEADLINE_MS}ms`);
  });

  it("names the failure when both calls fail", async () => {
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
      expect(r).toMatchObject({ error: { kind }, events: ["retried"], ms: 600 });
      expect(m.create).toHaveBeenCalledTimes(2);
    }
  });
});

describe("combine: invalid answers", () => {
  it("gives an invalid answer one corrective retry with feedback, then fizzles", async () => {
    m.create.mockImplementation(after(1_500, ECHO));
    const r = await run();
    expect(r.error).toBeInstanceOf(Fizzled);
    expect(r).toMatchObject({ events: [], ms: 3_000 });
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(inputOf(1).slice(0, -2)).toEqual(inputOf(0));
    expect(inputOf(1).slice(-2).map((i) => i.role)).toEqual(["assistant", "user"]);
  });

  it("still corrects an invalid answer that came at 8 s", async () => {
    m.create.mockImplementationOnce(after(8_000, ECHO)).mockImplementationOnce(hang).mockImplementationOnce(after(1_000, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged", "late"], ms: 9_000 });
    expect(m.create).toHaveBeenCalledTimes(3);
    expect(options(2).timeout).toBe(DEADLINE_MS - 8_000);
  });

  it("hedges the corrective retry too", async () => {
    m.create.mockImplementationOnce(after(1_000, ECHO)).mockImplementationOnce(hang).mockImplementationOnce(after(500, STEAM));
    const r = await run();
    expect(r.result).toMatchObject({ name: "Steam" });
    expect(r).toMatchObject({ events: ["hedged", "hedge_won"], ms: 1_000 + HEDGE_AFTER_MS + 500 });
    expect(m.create.mock.calls[2]![0]).toEqual(m.create.mock.calls[1]![0]);
  });

  it("fails with kind late_invalid when an invalid answer came at 10.5 s", async () => {
    m.create.mockImplementationOnce(after(10_500, ECHO)).mockImplementation(hang);
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "late_invalid" }, events: ["hedged", "late"], ms: 10_500 });
    expect(m.create).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenCalledWith("[llm] no time for a corrective retry", expect.stringContaining("one of the ingredients"), "10500ms");
  });

  it("corrects while exactly MIN_CORRECTIVE_MS is left, and not a moment later", async () => {
    const last = DEADLINE_MS - MIN_CORRECTIVE_MS;
    m.create.mockImplementationOnce(after(last, ECHO)).mockImplementationOnce(hang).mockImplementationOnce(after(1_000, STEAM));
    expect((await run()).result).toMatchObject({ name: "Steam" });
    m.create.mockReset();
    m.create.mockImplementationOnce(after(last + 1, ECHO)).mockImplementation(hang);
    expect((await run()).error).toMatchObject({ kind: "late_invalid" });
  });

  it("fails with kind timeout at the deadline when the corrective call hangs", async () => {
    m.create.mockImplementationOnce(after(9_000, ECHO)).mockImplementation(hang);
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: ["hedged", "late"], ms: DEADLINE_MS, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(3); // first, its hedge, the corrective call (too late to hedge)
    expect(options(2).timeout).toBe(DEADLINE_MS - 9_000);
    expect([0, 1, 2].map((call) => options(call).signal.aborted)).toEqual([false, true, true]);
  });

  it("makes four calls at most, a hedge in each attempt, and fails with kind timeout at the deadline", async () => {
    m.create.mockImplementationOnce(after(4_000, ECHO)).mockImplementation(hang);
    const r = await run();
    expect(r.error).toBeInstanceOf(AiUnavailable);
    expect(r).toMatchObject({ error: { kind: "timeout" }, events: ["hedged", "hedged"], ms: DEADLINE_MS, timers: 0 });
    expect(m.create).toHaveBeenCalledTimes(4); // first, its hedge, the corrective call, its hedge
    expect(m.create.mock.calls[3]![0]).toEqual(m.create.mock.calls[2]![0]);
    const left = [DEADLINE_MS - HEDGE_AFTER_MS, DEADLINE_MS - 4_000, DEADLINE_MS - 4_000 - HEDGE_AFTER_MS];
    expect([1, 2, 3].map((call) => options(call).timeout)).toEqual(left);
    expect([0, 1, 2, 3].map((call) => options(call).signal.aborted)).toEqual([false, true, true, true]);
  });
});

describe("combine: a second ask (CombineRun)", () => {
  const GEYSER = answer({ name: "Geyser", emoji: "⛲", description: "Hot water bursting up.", notable: false, icon: "a geyser" });
  const OWNED = [{ key: "steam", because: "the player already has that; give the next most natural result" }];
  const turns = (call: number) => inputOf(call) as { role: string; content: string }[];

  /** The first ask: Steam after `ms` (a hedge, if it gets one, never answers). */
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
    expect(options(1).timeout).toBe(DEADLINE_MS - 1_500);
    expect(turns(1).slice(0, -2)).toEqual(turns(0));
    expect(turns(1).at(-2)).toEqual({ role: "assistant", content: STEAM.output_text });
    expect(turns(1).at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("the player already has that; give the next most natural result") });
    expect(events).toEqual([]);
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

  it("hedges the second ask and fails at the one deadline, measured from the first ask", async () => {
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
    expect(events).toEqual(["hedged"]); // never "late": that is about the first answer
    expect([1, 2].map((call) => options(call).timeout)).toEqual([DEADLINE_MS - 2_000, DEADLINE_MS - 2_000 - HEDGE_AFTER_MS]);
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
