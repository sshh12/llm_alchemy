// Typed access to runtime configuration. Read lazily so scripts can load .env first.

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var ${name}`);
  return v;
}

function int(name: string, fallback: number): number {
  const v = process.env[name];
  if (!v) return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

export const env = {
  get databaseUrl() {
    return req("DATABASE_URL");
  },
  get openaiKey() {
    return req("OPENAI_API_KEY");
  },
  /** TypeSafe Jev (custom library sort). Read inside the client's try so a missing key is a 503, not a 500. */
  get typesafeKey() {
    return req("TYPESAFE_API_KEY");
  },
  get sessionSecret() {
    const s = req("SESSION_SECRET");
    if (s.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
    return s;
  },
  get schema() {
    const s = process.env.DB_SCHEMA || "alchemy";
    if (!/^[a-z_][a-z0-9_]{0,40}$/.test(s)) throw new Error(`Invalid DB_SCHEMA ${s}`);
    return s;
  },
  /** Netlify sets CONTEXT to production | deploy-preview | branch-deploy | dev. */
  get isProduction() {
    return process.env.CONTEXT === "production";
  },
  get aiMode(): "live" | "mock" {
    const m = process.env.AI_MODE === "mock" ? "mock" : "live";
    if (m === "mock" && process.env.CONTEXT === "production") {
      throw new Error("AI_MODE=mock is not allowed in production");
    }
    return m;
  },
  /**
   * New recipes per UTC day across all players (≈ $0.0001 each, so about $20 at most; a hedged
   * or retried model call is not charged again). The busiest school day so far made 44,600
   * (2026-12-01), and reaching the cap stops every new combination until 00:00 UTC.
   */
  get llmDailyCap() {
    return int("LLM_DAILY_CAP", 200_000);
  },
  /** Jev questions per UTC day across all players (rank = 1 per element, groups = 2): ≈ $10-13. */
  get jevDailyCap() {
    return int("JEV_DAILY_CAP", 2_500_000);
  },
  /**
   * Image generations per UTC day (≈ $0.0053 each, so 2,000 ≈ $10.60/day). About 1.5× the monthly
   * cap's daily average: a busy school day is absorbed, but no single week can spend the month.
   * Paced by when players discover things (server/ratelimit.ts imageBudgets), so the day's art
   * lasts into US school hours instead of running out around 12:00 UTC.
   */
  get imageDailyCap() {
    return int("IMAGE_DAILY_CAP", 2_000);
  },
  /**
   * Image generations per 30-day window: the OpenAI art budget (40,000 ≈ $212). Sized to the
   * observed ~1,100-1,400/day (2026-11). Paced: it accrues linearly over the window (~1,333/day
   * at 40,000), so a change mid-window moves the whole accrual line at once (docs/ARCHITECTURE.md
   * "Images"). Netlify run time is not the constraint: the site is on Functions Level 1
   * (1,000 h/month; each generation holds a function ~8-10 s), see docs/ARCHITECTURE.md "Stack".
   */
  get imageMonthlyCap() {
    return int("IMAGE_MONTHLY_CAP", 40_000);
  },
  /**
   * New-player proof-of-work difficulty (only player creation asks for it). 16 bits is ~0.05 s mean
   * (p90 ~0.14 s) at the ~1M hash/s of a fast machine and several times that on school Chromebooks,
   * where 18 bits added ~2 s to the first visit.
   * Lowering it is backward compatible (server/pow.ts checks solutions against the current
   * value, and an 18-bit solution has 16 zero bits too); raising it rejects in-flight solutions
   * for up to the 10-minute challenge TTL.
   */
  get powBits() {
    return int("POW_BITS", 16);
  },
  /** Global cap on new (non-legacy) players per UTC day. */
  get playerDailyCap() {
    return int("PLAYER_DAILY_CAP", 20_000);
  },
};
