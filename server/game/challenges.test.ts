import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ElementRow } from "./dto.ts";
import { computeStreak, dailyChallenge, isTodayTarget, plausibleDays, resolveDay, tiersFor, type ChallengeRow } from "./challenges.ts";

const m = vi.hoisted(() => ({ db: vi.fn() }));
vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = []) => m.db(text, params),
}));

describe("streaks", () => {
  it("counts the run ending today", () => {
    expect(computeStreak(["2026-11-04", "2026-11-05", "2026-11-06"], "2026-11-06")).toEqual({ current: 3, best: 3 });
  });

  it("keeps the streak alive until today is over", () => {
    expect(computeStreak(["2026-11-04", "2026-11-05"], "2026-11-06")).toEqual({ current: 2, best: 2 });
  });

  it("breaks after a missed day and remembers the best run", () => {
    const days = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-11-03", "2026-11-04"];
    expect(computeStreak(days, "2026-11-06")).toEqual({ current: 0, best: 4 });
    expect(computeStreak(days, "2026-11-05")).toEqual({ current: 2, best: 4 });
  });

  it("handles empty, duplicate and unsorted input across month ends", () => {
    expect(computeStreak([], "2026-11-06")).toEqual({ current: 0, best: 0 });
    expect(computeStreak(["2026-11-01", "2026-10-31", "2026-11-01"], "2026-11-01")).toEqual({ current: 2, best: 2 });
  });
});

describe("challenge days", () => {
  const now = new Date("2026-11-06T12:00:00Z");

  it("accepts any real local date and falls back to UTC otherwise", () => {
    expect(resolveDay("2026-11-06", now)).toBe("2026-11-06");
    expect(resolveDay("2026-11-07", now)).toBe("2026-11-07"); // UTC+12..14
    expect(resolveDay("2026-11-08", now)).toBe("2026-11-06");
    expect(resolveDay("garbage", now)).toBe("2026-11-06");
    expect(resolveDay(undefined, now)).toBe("2026-11-06");
  });

  it("lists every day that is today somewhere", () => {
    expect(plausibleDays(now)).toEqual(["2026-11-06", "2026-11-07"]);
    expect(plausibleDays(new Date("2026-11-06T11:00:00Z"))).toEqual(["2026-11-05", "2026-11-06", "2026-11-07"]);
  });

  it("finds the tier of a target", () => {
    const c: ChallengeRow = {
      day: "2026-11-06",
      easy_id: "1",
      hard_id: "2",
      expert_id: "3",
      easy_steps: 2,
      hard_steps: 4,
      expert_steps: 6,
    };
    expect(tiersFor(c, "2")).toEqual(["hard"]);
    expect(tiersFor(c, "9")).toEqual([]);
  });
});

describe("today's challenge", () => {
  const el = (id: string, name: string, ready: boolean): ElementRow => ({
    id,
    name,
    emoji: null,
    description: null,
    notable: false,
    depth: 2,
    steps: 2,
    is_starter: false,
    status: "active",
    image_status: ready ? "ready" : "none",
    image_key: ready ? "k1" : null,
  });
  const day = (d: string, easy: string): ChallengeRow => ({
    day: d,
    easy_id: easy,
    hard_id: `${easy}2`,
    expert_id: `${easy}3`,
    easy_steps: 2,
    hard_steps: 4,
    expert_steps: 6,
  });

  beforeEach(() => {
    m.db.mockReset();
  });

  it("lists the day's three targets in tier order, with the player's completions and current art", async () => {
    const elements = [el("103", "House", false), el("10", "Mud", true), el("102", "Brick", false)];
    m.db.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes("FROM test.challenges")) return params[0] === "2031-01-10" ? [day("2031-01-10", "10")] : [];
      if (sql.includes("FROM test.elements")) return elements.filter((e) => (params[0] as string[]).includes(e.id));
      if (sql.includes("challenge_completions")) return [{ tier: "easy" }];
      throw new Error(`unexpected ${sql}`);
    });
    const challenge = await dailyChallenge("7", "2031-01-10");
    expect(challenge?.day).toBe("2031-01-10");
    expect(challenge?.targets.map((t) => [t.tier, t.element.name, t.element.img, t.steps, t.completed])).toEqual([
      ["easy", "Mud", "/img/10/k1", 2, true],
      ["hard", "Brick", null, 4, false],
      ["expert", "House", null, 6, false],
    ]);
  });

  it("is null for a day without a row, or with a target that no longer exists", async () => {
    m.db.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes("FROM test.challenges")) return params[0] === "2031-02-02" ? [day("2031-02-02", "30")] : [];
      if (sql.includes("FROM test.elements")) return [el("30", "Lava", false)]; // 302 and 303 are gone
      return [];
    });
    expect(await dailyChallenge("7", "2031-02-01")).toBeNull();
    expect(m.db.mock.calls.some((c) => String(c[0]).includes("FROM test.elements"))).toBe(false);
    expect(await dailyChallenge("7", "2031-02-02")).toBeNull();
  });
});

describe("today's targets", () => {
  it("are any target of a day that is today somewhere", async () => {
    const now = new Date("2031-03-01T12:00:00Z"); // 03-01 and 03-02 are today somewhere
    m.db.mockImplementation(async (_sql: string, params: unknown[]) =>
      params[0] === "2031-03-02"
        ? [{ day: "2031-03-02", easy_id: "1", hard_id: "2", expert_id: "3", easy_steps: 2, hard_steps: 4, expert_steps: 6 }]
        : [],
    );
    expect(await isTodayTarget("3", now)).toBe(true);
    expect(await isTodayTarget("4", now)).toBe(false);
  });
});
