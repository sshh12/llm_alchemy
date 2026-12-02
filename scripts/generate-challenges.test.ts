import type pg from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  APPLY_FREEZE_MARGIN_MS,
  applyPlan,
  daysForYears,
  horizonEnd,
  makePlan,
  nextReplaced,
  prepare,
  prepareContext,
  readSnapshot,
  refuseFrozen,
  revalidate,
  writeFrozenThrough,
  type Snapshot,
} from "./generate-challenges.ts";
import { GENERATOR, repickDeadline, TIERS, type DayTargets, type StoredRow } from "./lib/challenges.ts";
import type { WorldElement } from "./lib/world.ts";

const t = (e: string, h: string, x: string): DayTargets => ({ easy: e, hard: h, expert: x });

describe("nextReplaced (meta.replaced)", () => {
  it("appends the replaced row and keeps the last 4", () => {
    const pre: StoredRow = { day: "2027-01-05", source: "generated", generator: "bfs-v4", targets: t("1", "2", "3") };
    const r1 = nextReplaced(pre, "v6-rollout", "a")!;
    expect(r1).toEqual([{ generator: "bfs-v4", targets: t("1", "2", "3"), reason: "v6-rollout", at: "a" }]);
    let row: StoredRow = { ...pre, generator: GENERATOR, targets: t("4", "5", "6"), meta: { replaced: r1 } };
    let rep = r1;
    for (let i = 0; i < 5; i++) {
      rep = nextReplaced(row, `fix${i}`, `t${i}`)!;
      row = { ...row, targets: t(`e${i}`, `h${i}`, `x${i}`), meta: { replaced: rep } };
    }
    expect(rep.map((r) => r.reason)).toEqual(["fix1", "fix2", "fix3", "fix4"]);
    expect(rep.at(-1)!.targets).toEqual(t("e3", "h3", "x3"));
    expect(nextReplaced(null, "x", "y")).toBeUndefined();
  });
});

describe("guards", () => {
  it("refuses frozen days unless --allow-frozen", () => {
    const now = new Date("2026-11-23T02:00:00Z"); // frozen through 11-24
    expect(() => refuseFrozen(["2026-11-24", "2026-11-25"], now, false, "test")).toThrow(/frozen/);
    expect(() => refuseFrozen(["2026-11-25"], now, false, "test")).not.toThrow();
    expect(() => refuseFrozen(["2026-11-24"], now, true, "test")).not.toThrow();
  });

  it("treats a day as frozen APPLY_FREEZE_MARGIN_MS before it freezes (a long apply cannot commit late)", () => {
    const deadline = repickDeadline("2026-12-02").getTime(); // 2026-11-30 10:00 UTC
    expect(APPLY_FREEZE_MARGIN_MS).toBe(30 * 60_000);
    expect(() => refuseFrozen(["2026-12-02"], new Date(deadline - APPLY_FREEZE_MARGIN_MS - 1), false, "test")).not.toThrow();
    expect(() => refuseFrozen(["2026-12-02"], new Date(deadline - APPLY_FREEZE_MARGIN_MS + 1), false, "test")).toThrow(/freeze within 30 min/);
    expect(writeFrozenThrough(new Date(deadline - 10 * 60_000))).toBe("2026-12-02");
    expect(writeFrozenThrough(new Date(deadline - 31 * 60_000))).toBe("2026-12-01");
  });

  it("the default range ends at the 5-year horizon", () => {
    expect(daysForYears("2026-11-06", 5)).toBe(1826);
    expect(horizonEnd()).toBe("2031-11-06");
  });
});

describe("readSnapshot", () => {
  it("retries the whole read-only transaction on a serialization restart (40001)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const seen: string[] = [];
    let failed = false;
    const client = {
      query: async (sql: string) => {
        seen.push(sql.trim().split(/\s+/).slice(0, 2).join(" "));
        if (!failed && /\.recipes/.test(sql)) {
          failed = true;
          throw Object.assign(new Error("restart transaction"), { code: "40001" });
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    };
    const snap = await readSnapshot({ connect: async () => client } as unknown as pg.Pool, "test", new Date("2026-12-01T00:00:00Z"));
    expect(snap).toMatchObject({ schema: "test", elements: [], allRecipes: [], stored: [], reach: { asOf: "2026-12-01T00:00:00.000Z", cohortN: 0 } });
    expect(seen.filter((s) => s === "BEGIN TRANSACTION")).toHaveLength(2);
    expect(seen.filter((s) => s === "ROLLBACK")).toHaveLength(1);
    expect(seen.at(-1)).toBe("COMMIT");
    vi.restoreAllMocks();
  });
});

/** A tiny snapshot: easy/hard/expert-capable elements made from the starters. */
function snapshot(): Snapshot {
  const elements: WorldElement[] = ["Water", "Fire", "Earth", "Air", "Time"].map((name, i) => ({ id: String(i + 1), name, isStarter: true, steps: 0, imageStatus: "ready", emoji: null, recognizable: null }));
  const owners = new Map<string, number>();
  // A ladder 50..61 with steps 1..12 (unclassified, so never targets), so fresh steps match.
  const recipes = [{ ingredients: ["1", "2"], result: "50" }];
  for (let s = 1; s <= 12; s++) {
    elements.push({ id: String(49 + s), name: `Rung${"abcdefghijkl"[s - 1]}`, isStarter: false, steps: s, imageStatus: "ready", emoji: null, recognizable: null });
    if (s > 1) recipes.push({ ingredients: [String(48 + s), "1"], result: String(49 + s) });
  }
  let n = 0;
  const syll = ["ba", "do", "fi", "gu", "ke", "lo", "mi", "nu", "pe", "ro", "ti", "vu"];
  for (let s = 1; s <= 12; s++) {
    for (let k = 0; k < 90; k++) {
      const id = String(1000 + n);
      const name = `${syll[n % 12]}${syll[Math.floor(n / 12) % 12]}${syll[Math.floor(n / 144) % 12]}`;
      elements.push({ id, name: name[0]!.toUpperCase() + name.slice(1), isStarter: false, steps: s, imageStatus: "ready", emoji: `:e${n}:`, recognizable: true });
      const reach = 0.0005 * (0.75 / 0.0005) ** (k / 89);
      owners.set(id, Math.max(1, Math.round(reach * 2000)));
      // Two near-optimal recipes each (the aha floor, C12).
      if (s === 1) recipes.push({ ingredients: ["1", "2"], result: id }, { ingredients: ["3", "4"], result: id });
      else recipes.push({ ingredients: [String(48 + s), "1"], result: id }, { ingredients: [String(48 + s), "2"], result: id });
      n++;
    }
  }
  return {
    schema: "test",
    elements,
    allRecipes: recipes,
    stored: [{ day: "2026-11-24", source: "generated", generator: "bfs-v4", targets: t("1000", "1500", "1900") }],
    reach: { asOf: "2026-11-23T02:00:00.000Z", cohortN: 2000, owners, hourly: new Map(), windows: new Map() },
  };
}

describe("prepare + makePlan", () => {
  const snap = snapshot();
  const prep = prepare(snap);
  const days = ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-30", "2026-12-01", "2026-12-02"];
  const plan = makePlan(snap, prep, days, new Date("2026-11-23T02:00:00Z"));

  it("plans the requested days with names and the stored rows they replace", () => {
    expect(plan).toMatchObject({ kind: "challenge-plan", v: 2, generator: GENERATOR, schema: "test", createdAt: "2026-11-23T02:00:00.000Z", reach: { asOf: "2026-11-23T02:00:00.000Z", cohortN: 2000 } });
    expect(plan.rows.map((r) => r.day)).toEqual(days);
    for (const r of plan.rows) {
      expect(r.names.easy).toBe(prep.names.get(r.targets.easy));
      expect(r.meta.pickedAt).toBe(plan.createdAt);
      expect(r.meta.gitSha).toBe(plan.gitSha);
    }
    expect(plan.rows[0]!.prev).toEqual({ source: "generated", generator: "bfs-v4", targets: t("1000", "1500", "1900") });
    expect(plan.rows[1]!.prev).toBeNull();
    // Same snapshot, same code -> same rows (pickedAt aside).
    const again = makePlan(snap, prep, days, new Date("2026-11-23T03:00:00Z"));
    expect(again.rows.map((r) => r.targets)).toEqual(plan.rows.map((r) => r.targets));
  });

  it("revalidate passes now and catches a target that became unsafe", () => {
    expect(revalidate(plan, prep.ctx)).toEqual([]);
    const bad = { ...plan, rows: [{ ...plan.rows[0]!, targets: { ...plan.rows[0]!.targets, hard: "999999" } }] };
    expect(revalidate(bad, prep.ctx)[0]).toMatch(/inactive/);
    // A ladder rung: not classified and no emoji, which the checker would call broken.
    const rung = { ...plan, rows: [{ ...plan.rows[0]!, targets: { ...plan.rows[0]!.targets, hard: "50" } }] };
    expect(revalidate(rung, prep.ctx)).toHaveLength(1);
    expect(revalidate(rung, prep.ctx)[0]).toMatch(/hard .*not-recognizable.*no-emoji/);
  });

  describe("applyPlan (against a fake client)", () => {
    const storedRow = { day: "2026-11-24", source: "generated", generator: "bfs-v4", easy_id: "1000", hard_id: "1500", expert_id: "1900", easy_steps: 1, hard_steps: 5, expert_steps: 9, meta: null };
    function fakePool({ stored = [storedRow], completions = [] as object[] } = {}) {
      const calls: { sql: string; params?: unknown[] }[] = [];
      const client = {
        query: async (text: string, params?: unknown[]) => {
          const sql = text.trim();
          calls.push({ sql, params });
          if (sql.includes("challenge_completions")) return { rows: completions, rowCount: completions.length };
          if (sql.includes("FOR UPDATE")) return { rows: stored, rowCount: stored.length };
          if (sql.startsWith("DELETE")) return { rows: [], rowCount: stored.length };
          if (sql.startsWith("INSERT")) return { rows: [], rowCount: (params![0] as string[]).length };
          return { rows: [], rowCount: 0 };
        },
        release: () => {},
      };
      return { pool: { connect: async () => client } as unknown as pg.Pool, calls };
    }
    const verbs = (calls: { sql: string }[]) => calls.map((c) => c.sql.split(/\s+/)[0]);
    const open = new Date("2026-11-21T00:00:00Z"); // frozen through 11-22: every planned day is open

    it("replaces exactly the planned rows in one transaction and records what it replaced", async () => {
      vi.useFakeTimers({ now: open });
      try {
        const { pool, calls } = fakePool();
        expect(await applyPlan(pool, "test", plan, { reason: "test-fix", allowFrozen: false })).toEqual({ deleted: 1, inserted: 6 });
        expect(verbs(calls)).toEqual(["BEGIN", "SELECT", "SELECT", "DELETE", "INSERT", "COMMIT"]);
        const params = calls.find((c) => c.sql.startsWith("INSERT"))!.params!;
        expect(params.slice(0, 8)).toEqual([
          days,
          ...TIERS.map((tier) => plan.rows.map((r) => r.targets[tier])),
          ...TIERS.map((tier) => plan.rows.map((r) => r.steps[tier])),
          GENERATOR,
        ]);
        const metas = (params[8] as string[]).map((m) => JSON.parse(m));
        expect(metas[0]).toEqual({ ...plan.rows[0]!.meta, replaced: [{ generator: "bfs-v4", targets: t("1000", "1500", "1900"), reason: "test-fix", at: open.toISOString() }] });
        expect(metas[1]).toEqual(plan.rows[1]!.meta);
      } finally {
        vi.useRealTimers();
      }
    });

    it("refuses when a stored row changed, a day has completions or a day froze", async () => {
      vi.useFakeTimers({ now: open });
      try {
        const changed = fakePool({ stored: [{ ...storedRow, hard_id: "1501" }] });
        await expect(applyPlan(changed.pool, "test", plan, { reason: "x", allowFrozen: false })).rejects.toThrow(/changed since the plan/);
        expect(verbs(changed.calls)).toEqual(["BEGIN", "SELECT", "SELECT", "ROLLBACK"]);
        const done = fakePool({ completions: [{ day: "2026-11-25", n: "3" }] });
        await expect(applyPlan(done.pool, "test", plan, { reason: "x", allowFrozen: false })).rejects.toThrow(/completions exist on planned day\(s\) 2026-11-25/);
        vi.setSystemTime(new Date("2026-11-23T00:00:00Z")); // frozen through 11-24 now
        const late = fakePool();
        await expect(applyPlan(late.pool, "test", plan, { reason: "x", allowFrozen: false })).rejects.toThrow(/frozen/);
        expect(verbs(late.calls)).toEqual(["BEGIN", "ROLLBACK"]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("refuses to plan without a reach cohort (a fresh schema), but the checker's context still builds", () => {
    const tiny = { ...snap, reach: { ...snap.reach, cohortN: 3 } };
    expect(() => prepare(tiny)).toThrow(/reach cohort/);
    const ctx = prepareContext(tiny);
    expect(ctx.smallCohort).toMatch(/reach cohort/);
    expect(ctx.ctx.byId.size).toBe(snap.elements.length);
    expect(prepareContext(snap).smallCohort).toBeNull();
  });

  it("the checker's context builds even when a pool would be empty", () => {
    const noEasy = { ...snap, elements: snap.elements.map((e) => (e.steps !== null && e.steps <= 3 && !e.isStarter ? { ...e, recognizable: null } : e)) };
    expect(() => prepare(noEasy)).toThrow(/pool is empty/);
    expect(() => prepareContext(noEasy)).not.toThrow();
  });
});
