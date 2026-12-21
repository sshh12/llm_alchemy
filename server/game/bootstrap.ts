// POST /api/bootstrap: resolve (or create / adopt) the player, optionally import a legacy
// inventory, and return everything the client needs for a session in one response.
import crypto from "node:crypto";
import type { Context } from "@netlify/functions";
import { z } from "zod";
import { ACQ_MAX, BOOT_ENTRIES, type BootstrapResponse, type PowSolution } from "../../src/shared/api.ts";
import { BODY_LIMIT_BOOTSTRAP, checkCsrf, clientIp, errors, ipHash, json, readJson } from "../http.ts";
import { checkPowSolution, issuePow, recordPowIssued, recordPowRedeemed, saltBits, verifyPow, type PowCheck } from "../pow.ts";
import { BUDGETS, LIMITS, bumpStat, enforce } from "../ratelimit.ts";
import { encodeSession, sessionCookie, sessionPlayer, type PlayerRow } from "../session.ts";
import { classifyUserAgent } from "../ua.ts";
import { SAVE_LAB, armOf } from "./arm.ts";
import { challengeStats, dailyChallenge, resolveDay } from "./challenges.ts";
import { toElementDTO, toLibraryEntry } from "./dto.ts";
import { forgetsFor, noteForgetful } from "./forgetful.ts";
import { askFor, sweepOldFeedback } from "./feedback.ts";
import { jarFor } from "./jar.ts";
import { keepFor, keepOffered } from "./keep.ts";
import { madeFor, secretsOff } from "./made.ts";
import {
  claimLegacyPlayer,
  countFirsts,
  createPlayer,
  ensureStarters,
  importLegacy,
  isLegacyUserId,
  knownCount,
  legacyPlayerExists,
  library,
  notImported,
  recentElements,
  touchPlayer,
  type PlayerOrigin,
} from "./players.ts";
import { schoolFor, sweepOldNets } from "./school.ts";

export const BootstrapSchema = z.object({
  clientDate: z.string().max(32),
  pow: z.object({ salt: z.string().max(128), nonce: z.string().max(64) }).optional(),
  legacy: z
    .object({
      userId: z.string().max(200).nullable(),
      // Truncated to MAX_LEGACY_IDS during import; the 1 MB body cap bounds the array.
      elementIds: z.array(z.string().max(32)),
      // This browser's claim token (src/app/lib/legacy.ts): binds the legacy player on first adoption.
      claim: z.string().regex(/^[0-9a-f]{32}$/).optional(),
    })
    .optional(),
  // Analytics only: a malformed or oversized value is dropped, never a 400.
  acq: z
    .object({
      ref: z.string().max(ACQ_MAX.ref),
      path: z.string().max(ACQ_MAX.path),
      src: z.string().max(ACQ_MAX.utm).nullish(),
      med: z.string().max(ACQ_MAX.utm).nullish(),
      cmp: z.string().max(ACQ_MAX.utm).nullish(),
    })
    .optional()
    .catch(undefined),
  // Analytics only (BootstrapHint): each malformed field is dropped on its own, never a 400.
  // Fields this server does not know (older tabs send more) are ignored.
  hint: z
    .object({
      touch: z.boolean().optional().catch(undefined),
      standalone: z.boolean().optional().catch(undefined),
      entry: z.enum(BOOT_ENTRIES).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  // A resumed tab's silent new-day refresh (BootstrapRequest.refresh): no load is counted.
  refresh: z.boolean().optional().catch(undefined),
});

/** Earth, Water, Air, Fire and Time. */
const STARTER_COUNT = 5;

const POW_MESSAGES: Record<Exclude<PowCheck, "ok">, string> = {
  malformed: "Proof-of-work solution was malformed.",
  bad_signature: "Proof-of-work challenge was not issued by this server.",
  expired: "Proof-of-work challenge expired. Solve the new one.",
  insufficient: "Proof-of-work solution is incorrect.",
  replayed: "Proof-of-work challenge was already used.",
};

/**
 * Finish `p` after the response is sent (context.waitUntil), so a best-effort write never delays
 * it. Without waitUntil (tests) it still runs, unawaited. Only for promises that never reject.
 */
function afterResponse(context: Context, p: Promise<unknown>): void {
  if (typeof context.waitUntil === "function") context.waitUntil(p);
}

/**
 * New players must present a fresh, unspent PoW solution and fit the creation limits. The
 * global player budget is charged last, so a replayed salt or an over-limit IP never spends it.
 * Every challenge sent and every solution spent is counted (server/pow.ts, the PoW funnel). The
 * issue count finishes after the 401 is sent and the redemption count runs alongside the budget
 * charge, so neither adds a round trip to the boot. Each challenge draws its difficulty (the
 * proof-of-work draw, server/pow.ts POW_DRAW), and the new player keeps the bits its solved
 * challenge asked for (players.pow_bits).
 */
async function createWithPow(pow: PowSolution | undefined, ip: string, origin: PlayerOrigin, context: Context): Promise<PlayerRow> {
  const challenge = (message?: string) => {
    const issued = issuePow();
    afterResponse(context, recordPowIssued(origin.uaClass, issued.bits)); // bumpStat never throws
    return errors.powRequired(issued, message);
  };
  if (!pow) throw challenge();
  const stateless = checkPowSolution(pow);
  if (stateless !== "ok") throw challenge(POW_MESSAGES[stateless]);
  await enforce([
    { limit: LIMITS.createIp, subject: ip },
    { limit: LIMITS.createIpDay, subject: ip },
  ]);
  const spent = await verifyPow(pow);
  if (spent !== "ok") throw challenge(POW_MESSAGES[spent]);
  // The salt passed the checks above, so its bits are the ones this server signed.
  const bits = saltBits(pow.salt) ?? undefined;
  await Promise.all([enforce([{ limit: BUDGETS.players, subject: "all" }]), recordPowRedeemed(origin.uaClass, bits)]);
  return createPlayer(ip, bits === undefined ? origin : { ...origin, powBits: bits });
}

export async function bootstrap(req: Request, context: Context): Promise<Response> {
  checkCsrf(req);
  const body = await readJson(req, BootstrapSchema, BODY_LIMIT_BOOTSTRAP);
  const ip = ipHash(clientIp(req, context));
  const today = resolveDay(body.clientDate);

  let [player] = await Promise.all([sessionPlayer(req), enforce([{ limit: LIMITS.bootstrapIp, subject: ip }])]);
  let adopted = false;
  let claimed = false;
  /** Whether a backfilled legacy player has `legacyUserId`, once the claim below has found out. */
  let legacyExists: boolean | undefined;
  const legacyUserId = body.legacy?.userId;
  if (!player && isLegacyUserId(legacyUserId)) {
    await enforce([{ limit: LIMITS.adoptIp, subject: ip }]);
    const claimHash = body.legacy?.claim ? crypto.createHash("sha256").update(body.legacy.claim).digest("hex") : null;
    const claim = await claimLegacyPlayer(legacyUserId, claimHash);
    if (claim.player) {
      await ensureStarters(claim.player.id);
      player = claim.player;
      adopted = true;
    }
    // Bound to another browser: this one becomes a new player (PoW-gated; the check above is
    // stateless, so the 401 pow_required retry lands here again) and only gets a copy of the
    // inventory below. Firsts and challenge history stay with the bound player.
    claimed = claim.claimed;
    legacyExists = claim.player !== undefined || claim.claimed;
  }
  // A refresh never creates a player (the client never solves PoW for one), so it gets no
  // challenge either: one would count as issued in the PoW funnel and never be redeemed.
  if (!player && body.refresh) throw errors.unauthorized();
  /** Whether this request created the player: only then is the network asked whether it forgets ("Not saved"). */
  let created = false;
  if (!player) {
    player = await createWithPow(
      body.pow,
      ip,
      { acq: body.acq, uaClass: classifyUserAgent(req.headers.get("user-agent")), touch: body.hint?.touch },
      context,
    );
    created = true;
  }

  let legacyImport: BootstrapResponse["legacyImport"];
  if (body.legacy) {
    // Only a real legacy user id imports: into its own (adopted) player, or as a copy when that
    // player is bound to another browser. Without one (or with an unknown one) nothing is written,
    // so a fresh player cannot fill its library with caller-chosen elements. The zero result still
    // tells the client the import is settled, so it stops sending the inventory.
    const eligible =
      isLegacyUserId(legacyUserId) &&
      (player.legacy_user_id === legacyUserId || (legacyExists ?? (await legacyPlayerExists(legacyUserId))));
    const r = eligible ? await importLegacy(player.id, body.legacy.elementIds) : notImported(body.legacy.elementIds);
    legacyImport = { ...r, adopted, claimed };
  }

  const playerId = player.id;
  // Legacy players are backfilled without starter rows. Adoption adds them, but a legacy player
  // can also arrive via a transfer code (or lose them some other way), so make sure every load
  // has all starters; this is a no-op once they're there.
  const libraryWithStarters = async () => {
    const rows = await library(playerId);
    if (rows.filter((r) => r.is_starter).length >= STARTER_COUNT) return rows;
    await ensureStarters(playerId);
    return library(playerId);
  };
  // "Your school today" (server/game/school.ts): the day's row keeps the request's network, and
  // `school` is set when that network counts as a school today (cached a minute; never throws).
  // "Not saved" (server/game/forgetful.ts): `forgets` is asked only for a player this request
  // created (cached ten minutes per network; never throws, and false while the experiment is off).
  // The Night Jar (server/game/jar.ts): `jar` is the state of the player's jar in its treatment
  // arm, read with the jar's off switch in one statement. The control arm runs no query. Never
  // throws: a failed read sends no jar for this load.
  // "Keep" (server/game/keep.ts): `keep` is whether its treatment arm's offer may be made, which
  // a player created on a network-day flagged by "Not saved" never gets. The control arm runs no
  // query. Never throws: a failed read sends no keep for this load.
  // The Ask (server/game/feedback.ts) is read after these, because it needs the library's size:
  // only a player past its library gate and at least a day old costs a statement (one more round
  // trip, for few loads), and a refresh never asks. Never throws: a failed read (before migration
  // 0018) offers nothing.
  const [lib, firsts, known, challenge, chStats, recent, school, forgets, jar, keepRead, made, noSecrets] = await Promise.all([
    libraryWithStarters(),
    countFirsts(playerId),
    knownCount(),
    // Today's challenge is shown, not owned: a failed read shows no challenge for this load. A
    // refresh fails instead: its tab already shows a challenge, which "no challenge" would take
    // away until a reload, while a failed refresh keeps it and is sent again the next time the tab
    // is shown (src/app/state/game.ts refreshIfNewDay).
    dailyChallenge(playerId, today).catch((e: unknown) => {
      if (body.refresh) throw e;
      console.warn(`[bootstrap] challenge not loaded: ${(e as Error).message}`);
      return null;
    }),
    challengeStats(playerId, today),
    recentElements(),
    schoolFor(today, ip),
    created ? forgetsFor(ip) : false,
    jarFor(player),
    // A player this request creates is not in forgetful_nets yet: `forgets` answers for it below.
    keepFor(player),
    // "Others made yours" and the lab secrets' off switch (server/game/made.ts): neither throws.
    // A player this request creates has no world first yet.
    created ? null : madeFor(playerId),
    secretsOff(),
    touchPlayer(playerId, today, { standalone: body.hint?.standalone, entry: body.hint?.entry, net: ip, ...(body.refresh ? { refresh: true } : {}) }),
  ]);
  const keep = keepRead && !forgets;
  const ask = body.refresh ? null : await askFor(player, lib.length);

  const response: BootstrapResponse = {
    player: { id: player.public_id, createdAt: player.created_at.toISOString(), legacy: player.legacy_user_id != null },
    library: lib.map((row) => toLibraryEntry(row, playerId)),
    stats: {
      known,
      mine: lib.length,
      firsts,
      challengesCompleted: chStats.completed,
      streak: chStats.streak,
    },
    challenge,
    history: chStats.history,
    recent: recent.map(toElementDTO),
    ...(legacyImport ? { legacyImport } : {}),
    ...(school ? { school } : {}),
    // The arm is a pure function of the id, sent on every response while the experiment runs.
    ...(SAVE_LAB.enabled ? { saveLab: { arm: armOf(player.public_id, SAVE_LAB.digit), ...(forgets ? { forgets: true as const } : {}) } } : {}),
    // Treatment arm only, and not while the jar is switched off: without the field there is no jar.
    ...(jar ? { jar } : {}),
    // Treatment arm only, never on a flagged network-day: without the field there is no offer.
    ...(keep ? { keep: true as const } : {}),
    // Only for a player who may be asked now: without the field nothing is asked.
    ...(ask ? { ask } : {}),
    ...(made ? { made } : {}),
    ...(noSecrets ? { noSecrets: true as const } : {}),
  };
  if (!body.refresh) {
    // After the response: the daily stat for a load that showed the chip, and the lazy sweep of
    // old networks (about 1 load in 50 runs it). None ever throws.
    if (school) afterResponse(context, bumpStat("school:shown"));
    // "Keep": a page load reached by a bookmark made from its card (entry 'kept'), in a day's
    // total. Only in the treatment arm: the control arm never sees the card, so a 'kept' load
    // there is a link copied from someone's address bar while their card was open.
    if (body.hint?.entry === "kept" && keepOffered(player.public_id)) afterResponse(context, bumpStat("keep:kept"));
    afterResponse(context, sweepOldNets());
    // The Ask's retention (about 1 load in 200 runs it; never throws): here, not behind the
    // Ask's switch or its answers, so old answers' text is cleared after a year even once the
    // Ask is off or answers stop arriving.
    afterResponse(context, sweepOldFeedback());
  }
  // After the response too: the network-day and the daily stat of a player told its network
  // forgets (never throws). A refresh never creates a player, so it never gets here.
  if (forgets) afterResponse(context, noteForgetful(ip));
  return json(response, { headers: { "set-cookie": sessionCookie(req, encodeSession(playerId, player.session_version)) } });
}
