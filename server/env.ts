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

/** A positive, finite number; anything else is the fallback. */
function positive(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** OpenAI unit prices: server/ai/image.ts (816x816, low quality) and server/ai/llm.ts (cached prompt). */
export const IMAGE_USD = 0.0053;
export const LLM_CALL_USD = 0.0001;
/**
 * The fewest images a UTC day's cap can come to under the OpenAI budget (openaiDailyUsd below),
 * so that every player's first image stays possible however many model calls there are. From
 * about 138,500 calls a day the cap sits here and the day can cost up to 500 × IMAGE_USD = $2.65
 * more than the budget.
 */
export const IMAGE_DAILY_FLOOR = 500;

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
   * New combinations per UTC day across all players, not model calls: one combination can make
   * up to four (first, its fallback, corrective retry, its fallback), and a second ask of never
   * empty-handed adds its own. A call to the main model is ≈ $0.0001 and a fallback call about
   * four to five times that (FALLBACK_MODEL in server/ai/llm.ts). So the cap costs about $20 a
   * day at one call each, and more on slow mornings when late or failed calls get their fallback.
   * Those fallback calls have a ceiling of their own, FALLBACK_DAILY_MAX a UTC day (12,000,
   * about $6; server/game/combine.ts), so the worst case is two main calls per combination (the
   * first and the corrective retry: about $40 at the cap) plus at most that many fallback calls
   * a day. The OpenAI budget below pays for those: each is five model calls in the image cap of
   * the 7 days after. The ceiling does not count a corrective retry that follows an answer of
   * the fallback model (it goes to that model in place of the main one) or the fallback call of
   * a second ask. The busiest school day so far made 57,492 (2026-12-02), and reaching the cap
   * stops every new combination until 00:00 UTC.
   */
  get llmDailyCap() {
    return int("LLM_DAILY_CAP", 200_000);
  },
  /** Jev questions per UTC day across all players (rank = 1 per element, groups = 2): ≈ $10-13. */
  get jevDailyCap() {
    return int("JEV_DAILY_CAP", 2_500_000);
  },
  /**
   * The most image generations a UTC day can have (≈ $0.0053 each, so 2,000 ≈ $10.60/day), so 30
   * days of art cost at most 30 × the cap (≈ $318 at 2,000; about $260-280 expected, as only
   * school days reach it). A day's own cap is lower once model calls leave less of the OpenAI
   * budget (openaiDailyUsd below). Paced by when players discover things (server/ratelimit.ts
   * imageBudget), so the day's art lasts through US school hours instead of running out around
   * 12:00 UTC.
   */
  get imageDailyCap() {
    return int("IMAGE_DAILY_CAP", 2_000);
  },
  /**
   * OpenAI dollars per UTC day for model calls and images together: $16.50 is about what the
   * busiest day so far cost (2026-12-02: 57,492 model calls, $5.75, and 2,000 images, $10.60).
   * Model calls come first (they are the game itself and are never held back for this) and
   * images get what is left. A day's image cap (server/ratelimit.ts imageCapFor) is
   *   clamp(floor((OPENAI_DAILY_USD − calls × LLM_CALL_USD) / IMAGE_USD), IMAGE_DAILY_FLOOR, IMAGE_DAILY_CAP)
   * where `calls` is the most model calls of any of the 7 complete UTC days before it: 2,000
   * images up to 59,000 calls, 1,698 at 75,000, 1,226 at 100,000, and the floor of 500 from
   * about 138,500. A day's calls are its new combinations, its second asks and, from 2026-12-16,
   * its fallback calls for a late or failed call at five calls each, because one costs about
   * five main calls (server/ratelimit.ts imageCapToday, FALLBACK_CALL_WEIGHT). So a slow morning
   * lowers the image cap of the 7 days after it by what its fallback calls cost: 12,000 of them
   * (FALLBACK_DAILY_MAX, about $6) on a day of 70,000 calls leave about 660 images. The budget
   * does not count corrective retries (one at most per combination) or the fallback call of a
   * second ask.
   */
  get openaiDailyUsd() {
    return positive("OPENAI_DAILY_USD", 16.5);
  },
  /**
   * New-player proof-of-work difficulty (only player creation asks for it). 16 bits is ~0.05 s mean
   * (p90 ~0.14 s) at the ~1M hash/s of a fast machine and several times that on school Chromebooks,
   * where 18 bits added ~2 s to the first visit (16 bits still took a mean of ~2 s there).
   * It is the upper value of the proof-of-work draw (server/pow.ts POW_DRAW: each challenge asks
   * for 12 bits or this, at random), and the draw only runs while this is above 12, so at the
   * E2E suite's 8 every challenge is 8 bits. The bits are signed into each salt and checked from
   * there, and only the values handed out now are accepted: changing it sends a fresh challenge
   * to the solutions in flight at the old value (for up to the 10-minute challenge TTL).
   */
  get powBits() {
    return int("POW_BITS", 16);
  },
  /** Global cap on new (non-legacy) players per UTC day. */
  get playerDailyCap() {
    return int("PLAYER_DAILY_CAP", 20_000);
  },
  /**
   * E2E only (SCHOOL_MIN_FLEET): honoured only on the alchemy_e2e schema, so it can never switch
   * the real rule off in production. The suite runs every player from one address with assorted
   * device user agents, on any day of the week, so no network there could pass the real school
   * rule. When set, a network counts as a school once this many players have combined on it
   * today, whatever their devices and the weekday, and the school lookups are not cached
   * (server/game/school.ts). Unset, or any other schema (null) = the real rule.
   */
  get schoolTestFleet(): number | null {
    // Fail closed. Netlify does not give CONTEXT to functions at runtime, so that check alone
    // would let the variable through on the deployed site; it stays as a second line.
    if (process.env.DB_SCHEMA !== "alchemy_e2e" || process.env.CONTEXT === "production") return null;
    const n = int("SCHOOL_MIN_FLEET", 0);
    return n > 0 ? n : null;
  },
};
