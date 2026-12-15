import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiFailure, COMBINE_RETRY_MS, combine, jarOpen, jarSet, setTransport } from "./api.ts";

const failWith = async (res: Response): Promise<ApiFailure> => {
  setTransport(async () => res);
  return combine({ ids: ["1", "2"], clientDate: "2026-11-23" }).then(
    () => {
      throw new Error("expected a failure");
    },
    (e: unknown) => e as ApiFailure,
  );
};

afterEach(() => setTransport((path, init) => fetch(path, init)));

describe("API failures", () => {
  it("carries the rule an app rate limit names", async () => {
    const body = { error: "rate_limited", message: "Easy there.", retryAfterMs: 30_000, limit: "llm.player" };
    const f = await failWith(new Response(JSON.stringify(body), { status: 429, headers: { "content-type": "application/json" } }));
    expect(f).toBeInstanceOf(ApiFailure);
    expect(f).toMatchObject({ code: "rate_limited", status: 429, retryAfterMs: 30_000, limit: "llm.player" });
  });

  it("tags a 429 without a JSON body as the platform rule", async () => {
    const f = await failWith(new Response("Too Many Requests", { status: 429, headers: { "retry-after": "20" } }));
    expect(f).toMatchObject({ code: "rate_limited", retryAfterMs: 20_000, limit: "platform" });
  });

  it("leaves limit unset for other failures", async () => {
    const f = await failWith(new Response("oops", { status: 502 }));
    expect(f).toMatchObject({ code: "server_error" });
    expect(f.limit).toBeUndefined();
  });
});

describe("combine: one quiet retry when no reply arrived", () => {
  const req = { ids: ["1", "2"], clientDate: "2026-12-07" };
  const ok = () => new Response(JSON.stringify({ result: { id: "9" } }), { status: 200, headers: { "content-type": "application/json" } });
  const dropped = () => Promise.reject(new TypeError("Failed to fetch"));

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends a dropped request once more after the wait and returns its answer", async () => {
    vi.useFakeTimers();
    const replies = [dropped, async () => ok()];
    let calls = 0;
    setTransport(() => replies[calls++]!());
    const out = combine(req);
    await vi.advanceTimersByTimeAsync(COMBINE_RETRY_MS - 1);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(out).resolves.toMatchObject({ result: { id: "9" } });
    expect(calls).toBe(2);
  });

  it("asks at most twice", async () => {
    vi.useFakeTimers();
    let calls = 0;
    setTransport(() => (calls++, dropped()));
    const out = combine(req).catch((e: unknown) => e as ApiFailure);
    await vi.advanceTimersByTimeAsync(COMBINE_RETRY_MS);
    expect(await out).toMatchObject({ code: "network" });
    expect(calls).toBe(2);
  });

  it("does not retry an answered failure, or when the browser is offline", async () => {
    let calls = 0;
    setTransport(async () => (calls++, new Response("oops", { status: 502 })));
    await expect(combine(req)).rejects.toMatchObject({ code: "server_error" });
    expect(calls).toBe(1);

    vi.stubGlobal("navigator", { onLine: false });
    calls = 0;
    setTransport(() => (calls++, dropped()));
    await expect(combine(req)).rejects.toMatchObject({ code: "network" });
    expect(calls).toBe(1);
  });

  it("does not retry a timeout", async () => {
    vi.useFakeTimers();
    let calls = 0;
    setTransport((_path, init) => {
      calls++;
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    });
    const out = combine(req).catch((e: unknown) => e as ApiFailure);
    await vi.advanceTimersByTimeAsync(15_000 + COMBINE_RETRY_MS);
    expect(await out).toMatchObject({ code: "timeout" });
    expect(calls).toBe(1);
  });

  it("surfaces the retry's own failure", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const limited = { error: "rate_limited", message: "Easy there.", retryAfterMs: 30_000, limit: "llm.player" };
    setTransport(() => (calls++ === 0 ? dropped() : Promise.resolve(new Response(JSON.stringify(limited), { status: 429, headers: { "content-type": "application/json" } }))));
    const out = combine(req).catch((e: unknown) => e as ApiFailure);
    await vi.advanceTimersByTimeAsync(COMBINE_RETRY_MS);
    expect(await out).toMatchObject({ code: "rate_limited", limit: "llm.player" });
    expect(calls).toBe(2);
  });

  it("gives the retry the rest of the first request's 15 s, but at least 5 s", async () => {
    vi.useFakeTimers();
    let calls = 0;
    setTransport((_path, init) => {
      calls++;
      if (calls === 1) {
        // The connection drops after 14 s.
        return new Promise<Response>((_, reject) => setTimeout(() => reject(new TypeError("Failed to fetch")), 14_000));
      }
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    });
    let settled = false;
    const out = combine(req)
      .catch((e: unknown) => e as ApiFailure)
      .finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(14_000 + COMBINE_RETRY_MS + 4_999);
    expect(calls).toBe(2);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await out).toMatchObject({ code: "timeout" });
  });

  it("does not send the retry when the request is cancelled during the wait", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const ctrl = new AbortController();
    setTransport(() => (calls++, dropped()));
    const out = combine(req, ctrl.signal).catch((e: unknown) => e as ApiFailure);
    await vi.advanceTimersByTimeAsync(COMBINE_RETRY_MS / 2);
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(COMBINE_RETRY_MS);
    expect(await out).toMatchObject({ code: "network" });
    expect(calls).toBe(1);
  });

  it("does not retry a cancelled request", async () => {
    let calls = 0;
    const ctrl = new AbortController();
    setTransport((_path, init) => {
      calls++;
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    });
    const out = combine(req, ctrl.signal).catch((e: unknown) => e as ApiFailure);
    ctrl.abort();
    expect(await out).toMatchObject({ code: "network" });
    expect(calls).toBe(1);
  });
});

describe("the Night Jar's two requests", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const EMPTY = { planted: null, setDay: null };

  it("post the two player actions with the element and the local day", async () => {
    const sent: { path: string; body: unknown }[] = [];
    setTransport(async (path, init) => {
      const body = JSON.parse(String(init.body)) as { action: string };
      sent.push({ path, body });
      return json({ ok: true, action: body.action, jar: EMPTY, granted: [] });
    });
    expect(await jarSet("42", "2026-12-16")).toEqual({ ok: true, action: "jar-set", jar: EMPTY, granted: [] });
    expect(await jarOpen("2026-12-17")).toEqual({ ok: true, action: "jar-open", jar: EMPTY, granted: [] });
    expect(sent).toEqual([
      { path: "/api/player", body: { action: "jar-set", id: "42", clientDate: "2026-12-16" } },
      { path: "/api/player", body: { action: "jar-open", clientDate: "2026-12-17" } },
    ]);
  });

  it("fail with the server's code: 404 without a jar, 400 for a jar that cannot take it, 429 when limited", async () => {
    for (const [status, error] of [
      [404, "not_found"],
      [400, "bad_request"],
      [429, "rate_limited"],
    ] as const) {
      setTransport(async () => json({ error, message: "no", ...(status === 429 ? { limit: "jar.player", retryAfterMs: 60_000 } : {}) }, status));
      const f = await jarSet("42", "2026-12-16").then(
        () => null,
        (e: unknown) => e as ApiFailure,
      );
      expect(f).toBeInstanceOf(ApiFailure);
      expect(f).toMatchObject({ code: error, status });
    }
  });

  it("are sent once: a request with no reply is not repeated on its own", async () => {
    let calls = 0;
    setTransport(() => {
      calls++;
      return Promise.reject(new TypeError("Failed to fetch"));
    });
    await expect(jarSet("42", "2026-12-16")).rejects.toMatchObject({ code: "network" });
    await expect(jarOpen("2026-12-16")).rejects.toMatchObject({ code: "network" });
    expect(calls).toBe(2);
  });
});
