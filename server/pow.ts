// Proof-of-work gate for player creation. The salt is stateless and self-describing:
// `<issuedAt base36>.<bits>.<random>.<hmac>`; the server only stores it once it is spent. The
// difficulty is signed into the salt, so the check reads it from there (the draw below). A salt
// from before the draw, `<issuedAt>.<random>.<hmac>`, is still accepted at env.powBits for the
// 10 minutes such a salt lives.
//
// PoW funnel stats (daily counters via bumpStat, kept 90 days; never the salt or the IP):
//   pow:issued:<browser|bot>    a pow_required challenge was sent
//   pow:redeemed:<browser|bot>  a valid solution was spent
//   pow:issued:<bits>           the same challenges sent to browsers, by difficulty (the draw)
//   pow:redeemed:<bits>         the same solutions spent by browsers, by difficulty
// Issued minus redeemed is the share of new visitors lost while solving or on the second POST.
// The two kinds count the same events, so a family total (pow:issued:*) counts them twice.
import { randomBytes, randomInt } from "node:crypto";
import type { PowChallenge, PowSolution } from "../src/shared/api.ts";
import { checkPow } from "../src/shared/pow.ts";
import { sign, verifySignature } from "./crypto.ts";
import { env } from "./env.ts";
import { bumpStat, consumeOnce } from "./ratelimit.ts";
import type { UaClass } from "./ua.ts";

export const POW_TTL_MS = 10 * 60_000;
const SKEW_MS = 60_000;
const SIG_BYTES = 12;

/**
 * The proof-of-work draw (an experiment by arrival, not by player digit): each new challenge asks
 * for `low` bits or for env.powBits (16), half and half at random. On a school Chromebook 16 bits
 * took a mean of about 2 s (GA pow_ms, weeks 48-49) and 12 bits takes a sixteenth of that. The
 * player keeps the bits of the challenge that created it (players.pow_bits, migration 0017), so
 * the check-in can compare activation and return by difficulty; the daily stats
 * pow:issued:<bits> and pow:redeemed:<bits> give the funnel of each.
 *
 * The draw only runs while `low` is below env.powBits: the E2E suite runs at POW_BITS=8, where
 * every challenge is 8 bits as before. Off: every challenge asks for env.powBits and only that
 * value is accepted, which is the behaviour before the draw. The creation limits are the same in
 * both arms.
 */
export const POW_DRAW = { enabled: true, low: 12 };

/** Whether challenges are drawn between POW_DRAW.low and env.powBits now. */
export const powDrawActive = (): boolean => POW_DRAW.enabled && POW_DRAW.low < env.powBits;

/** The difficulties a salt signed by this server may carry now. */
function allowedBits(): number[] {
  return powDrawActive() ? [POW_DRAW.low, env.powBits] : [env.powBits];
}

/**
 * A new challenge. `high` is the coin of the draw (true = env.powBits); it only matters while the
 * draw is active, and tests pass it to pick an arm.
 *
 * Asking for a challenge is free (bootstrap with no solution), so a script can ask again until it
 * draws `low` and solve only those: against such a client the gate is `low` bits, not env.powBits.
 * That is accepted on purpose. A coin fixed per network would put a whole class arriving together
 * in one arm and blur the test, and the creation limits (create.ip, create.ip.day, budget.players)
 * still hold whatever the bits; the draw is switched off (enabled: false) if the low arm brings
 * in more duplicate records, by the query and the bar of its register entry (.analytics/CHECKIN.md).
 */
export function issuePow(nowMs = Date.now(), high = randomInt(2) === 1): PowChallenge {
  const bits = powDrawActive() && !high ? POW_DRAW.low : env.powBits;
  const body = `${nowMs.toString(36)}.${bits}.${randomBytes(12).toString("base64url")}`;
  return { salt: `${body}.${sign("pow", body, SIG_BYTES)}`, bits };
}

export type PowCheck = "ok" | "malformed" | "bad_signature" | "expired" | "insufficient" | "replayed";

/** `<ts>.<bits>.<rand>.<sig>`, or `<ts>.<rand>.<sig>` from before the draw (no bits). */
const SALT_RE = /^([0-9a-z]{1,11})\.(?:([0-9]{1,2})\.)?([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{16})$/;

/**
 * The difficulty a salt asks for, as written in it: its bits field, or env.powBits for a salt from
 * before the draw. Null for a salt of the wrong shape. Not a check: the signature is checked by
 * checkPowSolution, which callers run first.
 */
export function saltBits(salt: string): number | null {
  const m = SALT_RE.exec(salt);
  if (!m) return null;
  return m[2] === undefined ? env.powBits : Number(m[2]);
}

/** Stateless checks: shape, signature, allowed difficulty, freshness, work. */
export function checkPowSolution(sol: PowSolution, nowMs = Date.now()): PowCheck {
  const m = SALT_RE.exec(sol.salt);
  if (!m || typeof sol.nonce !== "string") return "malformed";
  const [, ts, bitsField, rand, sig] = m as unknown as [string, string, string | undefined, string, string];
  const signed = bitsField === undefined ? `${ts}.${rand}` : `${ts}.${bitsField}.${rand}`;
  if (!verifySignature("pow", signed, sig, SIG_BYTES)) return "bad_signature";
  const bits = bitsField === undefined ? env.powBits : Number(bitsField);
  // Signed by this server but not a difficulty it hands out now (the draw was switched off, or
  // POW_BITS changed, while the salt was in flight): the client gets a fresh challenge.
  if (!allowedBits().includes(bits)) return "malformed";
  const issuedAt = Number.parseInt(ts, 36);
  if (issuedAt > nowMs + SKEW_MS || nowMs - issuedAt > POW_TTL_MS) return "expired";
  if (!checkPow(sol.salt, sol.nonce, bits)) return "insufficient";
  return "ok";
}

/** Full verification; on success the salt is spent and can never be used again. */
export async function verifyPow(sol: PowSolution, nowMs = Date.now()): Promise<PowCheck> {
  const r = checkPowSolution(sol, nowMs);
  if (r !== "ok") return r;
  return (await consumeOnce(`pow:${sol.salt}`, POW_TTL_MS + SKEW_MS, nowMs)) ? "ok" : "replayed";
}

/** Crawlers apart from everyone else: the PoW funnel is about real browsers. */
const powAudience = (uaClass: UaClass | undefined): "browser" | "bot" => (uaClass === "bot" ? "bot" : "browser");

/**
 * Count a pow_required challenge (best-effort, never throws): by audience, and for a browser also
 * by the challenge's bits. Crawlers never solve, so they stay out of the draw's counts.
 */
export async function recordPowIssued(uaClass: UaClass | undefined, bits?: number, nowMs = Date.now()): Promise<void> {
  const audience = powAudience(uaClass);
  await Promise.all([
    bumpStat(`pow:issued:${audience}`, 1, nowMs),
    audience === "browser" && bits !== undefined ? bumpStat(`pow:issued:${bits}`, 1, nowMs) : undefined,
  ]);
}

/**
 * Count a spent (valid) solution (best-effort, never throws), by audience and, for a browser, by
 * bits; callers overlap it with their next statement.
 */
export async function recordPowRedeemed(uaClass: UaClass | undefined, bits?: number, nowMs = Date.now()): Promise<void> {
  const audience = powAudience(uaClass);
  await Promise.all([
    bumpStat(`pow:redeemed:${audience}`, 1, nowMs),
    audience === "browser" && bits !== undefined ? bumpStat(`pow:redeemed:${bits}`, 1, nowMs) : undefined,
  ]);
}
