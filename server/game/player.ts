// POST /api/player: reset progress, issue a transfer code or a lab key, or redeem one on another
// device; the "Your school today" wall; the two Night Jar actions; the "Keep" counters; and the
// Ask's three (server/game/feedback.ts).
import type { Context } from "@netlify/functions";
import { z } from "zod";
import { ASK_CHIPS, ASK_DISMISS, ASK_MAX_LEN, KEEP_EVENTS, type PlayerResponse } from "../../src/shared/api.ts";
import { JAR_GROWS } from "../../src/shared/jar.ts";
import { q, t, withTx } from "../db.ts";
import { ApiError, BODY_LIMIT_DEFAULT, checkCsrf, clientIp, errors, ipHash, json, readJson } from "../http.ts";
import { LIMITS, bumpStat, enforce } from "../ratelimit.ts";
import {
  decodeTransferCode,
  encodeSession,
  encodeTransferCode,
  loadPlayer,
  requirePlayer,
  sessionClaims,
  sessionCookie,
  type PlayerRow,
} from "../session.ts";
import { ASK } from "./arm.ts";
import { resolveDay } from "./challenges.ts";
import { isElementId } from "./dto.ts";
import { noAsk, recordAnswer, recordDismiss, recordShown, sweepOldFeedback } from "./feedback.ts";
import { jarOffered, noJar, openJar, setJar } from "./jar.ts";
import { keepOffered, noKeep } from "./keep.ts";
import { ownedAmong, schoolFor, schoolWall, sweepOldNets } from "./school.ts";
import { RESET_PAUSED_MESSAGE, labKeyFor, redeemLabKey, resetPausedByLabKey } from "./labKey.ts";

export const PlayerActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("reset") }),
  z.object({ action: z.literal("transfer-code") }),
  z.object({ action: z.literal("redeem"), code: z.string().max(200) }),
  z.object({ action: z.literal("lab-key") }),
  // No length rules: anything that is not a key gets the one "not valid" answer below (the body
  // cap bounds it).
  z.object({ action: z.literal("redeem-key"), words: z.array(z.string()) }),
  z.object({ action: z.literal("school"), clientDate: z.string().max(32) }),
  z.object({ action: z.literal("jar-set"), id: z.string().refine(isElementId, "invalid element id"), clientDate: z.string().max(32) }),
  z.object({ action: z.literal("jar-open"), clientDate: z.string().max(32) }),
  z.object({ action: z.literal("keep"), event: z.enum(KEEP_EVENTS) }),
  z.object({ action: z.literal("ask-shown"), clientDate: z.string().max(32) }),
  // Over ASK_MAX_LEN is a 400 (the client's box stops there). Blank text with no chip is a 400 too,
  // checked in the case below. Any arm the client might send is ignored: the server's is the id's.
  z.object({
    action: z.literal("ask-sent"),
    clientDate: z.string().max(32),
    text: z.string().max(ASK_MAX_LEN).optional(),
    chip: z.enum(ASK_CHIPS).optional(),
  }),
  z.object({ action: z.literal("ask-dismiss"), how: z.enum(ASK_DISMISS) }),
]);

/**
 * Library back to the starters. Firsts (elements.discovered_by) and challenge history are
 * untouched, and so is a growing Night Jar (jars): it waits, and can be opened once the library
 * is back at the size from which the jar shows.
 */
async function resetLibrary(playerId: string): Promise<void> {
  await withTx(async (c) => {
    await q(
      `DELETE FROM ${t("discoveries")}
        WHERE player_id = $1
          AND element_id NOT IN (SELECT id FROM ${t("elements")} WHERE is_starter)`,
      [playerId],
      c,
    );
    await q(
      `INSERT INTO ${t("discoveries")} (player_id, element_id, source)
       SELECT $1, e.id, 'starter' FROM ${t("elements")} e WHERE e.is_starter
       ON CONFLICT DO NOTHING`,
      [playerId],
      c,
    );
  });
}

/**
 * Analytics: this browser is leaving its current player for `toPlayerId` (transfer codes and lab
 * keys both come through here). If the old player has made nothing (no discovery beyond the
 * starters) it was a throwaway, typically created moments ago on the new device, and is flagged
 * (players.switched_away_at): player metrics and the school count exclude it. A player that has
 * made something is never flagged: it can be a real lab (a shared computer, a visit to a
 * classmate's lab) that is played again later, and nothing clears the flag. Best effort: never
 * fails the redeem.
 */
async function markSwitchedAway(req: Request, toPlayerId: string): Promise<void> {
  const from = sessionClaims(req)?.p;
  if (!from || from === toPlayerId) return;
  try {
    await q(
      `UPDATE ${t("players")} SET switched_away_at = now()
        WHERE id = $1 AND switched_away_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM ${t("discoveries")} d WHERE d.player_id = $1 AND d.source <> 'starter')`,
      [from],
    );
  } catch (e) {
    console.error("[player] switched_away_at not recorded", e instanceof Error ? e.message : e);
  }
}

/**
 * The player of a Night Jar action (server/game/jar.ts). A player outside the jar's treatment
 * arm, and everyone while the experiment is off, gets 404 with no query and no limit charged.
 * The jar's one limit, jar.player, counts both actions together.
 */
async function requireJarPlayer(req: Request): Promise<PlayerRow> {
  const player = await requirePlayer(req);
  if (!jarOffered(player.public_id)) throw noJar();
  await enforce([{ limit: LIMITS.jarPlayer, subject: player.id }]);
  return player;
}

/**
 * The player of an ask-* action (server/game/feedback.ts). While the Ask is off in code everyone
 * gets 404 with no query and no limit charged. Its one limit, ask.player, counts the three
 * actions together.
 */
async function requireAskPlayer(req: Request): Promise<PlayerRow> {
  const player = await requirePlayer(req);
  if (!ASK.enabled) throw noAsk();
  await enforce([{ limit: LIMITS.askPlayer, subject: player.id }]);
  return player;
}

export async function playerAction(req: Request, context: Context): Promise<Response> {
  checkCsrf(req);
  const body = await readJson(req, PlayerActionSchema, BODY_LIMIT_DEFAULT);

  switch (body.action) {
    case "reset": {
      const player = await requirePlayer(req);
      await enforce([{ limit: LIMITS.resetPlayer, subject: player.id }]);
      // A lab key can be read off a screen or a piece of paper, so for a day after one opened
      // this lab nobody can wipe it (not the browser that used the key, and not the owner either).
      // It is a one-day delay, not a lock: after it, any browser the key opened can reset.
      if (await resetPausedByLabKey(player.id)) throw new ApiError(403, "forbidden", RESET_PAUSED_MESSAGE);
      await resetLibrary(player.id);
      return json({ ok: true, action: "reset" } satisfies PlayerResponse);
    }
    case "transfer-code": {
      const player = await requirePlayer(req);
      await enforce([{ limit: LIMITS.transferPlayer, subject: player.id }]);
      const code = encodeTransferCode(player.id, player.session_version);
      return json({ ok: true, action: "transfer-code", code } satisfies PlayerResponse);
    }
    case "redeem": {
      // No session needed: this is how a fresh browser joins an existing player.
      await enforce([{ limit: LIMITS.redeemIp, subject: ipHash(clientIp(req, context)) }]);
      const claims = decodeTransferCode(body.code);
      const player = claims ? await loadPlayer(claims.p) : undefined;
      if (!claims || !player || player.session_version !== claims.v) {
        throw errors.badRequest("That transfer code is not valid.");
      }
      await markSwitchedAway(req, player.id);
      return json({ ok: true, action: "redeem" } satisfies PlayerResponse, {
        headers: { "set-cookie": sessionCookie(req, encodeSession(player.id, player.session_version)) },
      });
    }
    case "lab-key": {
      const player = await requirePlayer(req);
      await enforce([{ limit: LIMITS.labKeyPlayer, subject: player.id }]);
      const words = await labKeyFor(player.id);
      return json({ ok: true, action: "lab-key", words } satisfies PlayerResponse);
    }
    case "redeem-key": {
      // No session needed, as for "redeem". Every try counts against the address, and every
      // failure reads the same: nothing says whether a word was unknown or the key is nobody's.
      await enforce([{ limit: LIMITS.labKeyRedeemIp, subject: ipHash(clientIp(req, context)) }]);
      const player = await redeemLabKey(body.words, sessionClaims(req));
      if (!player) {
        // Counted: tries have no global limit, so this is how a spread-out guessing run shows up.
        await bumpStat("labkey:failed");
        throw errors.badRequest("That lab key is not valid.");
      }
      await markSwitchedAway(req, player.id);
      // Your own key on your own browser (player.own) opened nothing: it is not a redemption, and
      // redeemLabKey did not start the reset delay.
      if (!player.own) await bumpStat("labkey:redeemed");
      return json({ ok: true, action: "redeem-key" } satisfies PlayerResponse, {
        headers: { "set-cookie": sessionCookie(req, encodeSession(player.id, player.session_version)) },
      });
    }
    case "school": {
      // "Your school today": the wall for the request's network and the player's local day. An
      // action here rather than a function of its own: the site has two platform rate rules
      // and a function-call allowance. The rule is checked again (server/game/school.ts); the
      // wall is shared by the network and cached a minute, only the "owned" marks are this
      // player's.
      const player = await requirePlayer(req);
      await enforce([{ limit: LIMITS.schoolPlayer, subject: player.id }]);
      const wall = await schoolWall(resolveDay(body.clientDate), ipHash(clientIp(req, context)));
      if (!wall) throw errors.notFound("This network is not a school lab today.");
      // The lazy sweep of old networks (about 1 request in 50 runs it; never throws) finishes
      // after the response.
      const sweep = sweepOldNets();
      if (typeof context.waitUntil === "function") context.waitUntil(sweep);
      const [owned] = await Promise.all([ownedAmong(player.id, wall.elements.map((e) => e.id)), bumpStat("school:opened")]);
      return json({
        ok: true,
        action: "school",
        players: wall.players,
        discoveries: wall.discoveries,
        firsts: wall.firsts,
        elements: wall.elements.map((e) => ({ ...e, owned: owned.has(e.id) })),
      } satisfies PlayerResponse);
    }
    case "jar-set": {
      // The Night Jar: leave one of the player's elements in the empty jar, on their local day
      // (resolved and bounded as for a combine). One new element comes out at once. A jar action
      // is not activity: it writes no player_days row and touches no combine or model limit,
      // budget or stat. Its daily stats are counted once the transaction has committed.
      const player = await requireJarPlayer(req);
      const out = await setJar(player.id, body.id, resolveDay(body.clientDate));
      // No entry means nothing could grow from that element: nothing was stored, the jar is empty.
      await bumpStat(out.granted.length > 0 ? "jar:set" : "jar:refused");
      return json({ ok: true, action: "jar-set", jar: out.jar, granted: out.granted } satisfies PlayerResponse);
    }
    case "jar-open": {
      // Open a jar planted on an earlier local day: up to JAR_GROWS new elements, picked now.
      const player = await requireJarPlayer(req);
      const out = await openJar(player.id, resolveDay(body.clientDate));
      await Promise.all([bumpStat("jar:opened"), ...(out.granted.length < JAR_GROWS ? [bumpStat("jar:short")] : [])]);
      return json({ ok: true, action: "jar-open", jar: out.jar, granted: out.granted } satisfies PlayerResponse);
    }
    case "keep": {
      // "Keep" (server/game/keep.ts): one of its moments, added to the day's total. Only the
      // treatment arm has anything to count: anyone else gets 404 with no limit charged. Nothing
      // about the player is written. The client sends each moment at most once per card or offer;
      // the limit only bounds a page that misbehaves.
      const player = await requirePlayer(req);
      if (!keepOffered(player.public_id)) throw noKeep();
      await enforce([{ limit: LIMITS.keepPlayer, subject: player.id }]);
      await bumpStat(`keep:${body.event}`);
      return json({ ok: true, action: "keep" } satisfies PlayerResponse);
    }
    case "ask-shown": {
      // The Ask: the card is about to render. The player's one row is written first, so `first`
      // false (already asked, on this browser or another) shows nothing. A player who may not be
      // asked (switched off, not qualified) gets 404 and nothing is written.
      const player = await requireAskPlayer(req);
      const day = resolveDay(body.clientDate);
      const school = (await schoolFor(day, ipHash(clientIp(req, context)))) !== null; // never throws
      const shown = await recordShown(player, { day, school });
      if (shown.first) await bumpStat(`ask:shown:${shown.arm}`);
      return json({ ok: true, action: "ask-shown", first: shown.first } satisfies PlayerResponse);
    }
    case "ask-sent": {
      // The answer: text (scrubbed before it is stored, server/game/feedback.ts scrubFeedback)
      // and/or a chip. Stored once, on the row "ask-shown" wrote; never shown to anyone.
      if (!body.chip && !body.text?.trim()) throw errors.badRequest("Write an idea or pick one.");
      const player = await requireAskPlayer(req);
      const sent = await recordAnswer(player.id, body.chip, body.text);
      await Promise.all([
        bumpStat(`ask:sent:${sent.arm}`),
        ...(sent.text ? [bumpStat(`ask:text:${sent.arm}`)] : []),
        ...(body.chip ? [bumpStat(`ask:chip:${body.chip}`)] : []),
      ]);
      // The retention sweep (about 1 answer in 20 runs it; never throws) finishes after the response.
      const sweep = sweepOldFeedback();
      if (typeof context.waitUntil === "function") context.waitUntil(sweep);
      return json({ ok: true, action: "ask-sent" } satisfies PlayerResponse);
    }
    case "ask-dismiss": {
      // Closed without an answer: final. "timeout" is the card closing itself untouched.
      const player = await requireAskPlayer(req);
      const out = await recordDismiss(player.id, body.how);
      await bumpStat(`ask:${out.outcome}:${out.arm}`);
      return json({ ok: true, action: "ask-dismiss" } satisfies PlayerResponse);
    }
  }
}
