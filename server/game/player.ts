// POST /api/player: reset progress, issue a transfer code, or redeem one on another device.
import type { Context } from "@netlify/functions";
import { z } from "zod";
import type { PlayerResponse } from "../../src/shared/api.ts";
import { q, t, withTx } from "../db.ts";
import { BODY_LIMIT_DEFAULT, checkCsrf, clientIp, errors, ipHash, json, readJson } from "../http.ts";
import { LIMITS, bumpStat, enforce } from "../ratelimit.ts";
import {
  decodeTransferCode,
  encodeSession,
  encodeTransferCode,
  loadPlayer,
  requirePlayer,
  sessionClaims,
  sessionCookie,
} from "../session.ts";
import { resolveDay } from "./challenges.ts";
import { ownedAmong, schoolWall, sweepOldNets } from "./school.ts";

export const PlayerActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("reset") }),
  z.object({ action: z.literal("transfer-code") }),
  z.object({ action: z.literal("redeem"), code: z.string().max(200) }),
  z.object({ action: z.literal("school"), clientDate: z.string().max(32) }),
]);

/** Library back to the starters. Firsts (elements.discovered_by) and challenge history are untouched. */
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
 * Analytics: this browser is leaving its current player for `toPlayerId`, so the old player was a
 * throwaway (typically created moments ago on the new device); player metrics exclude it
 * (players.switched_away_at). Best effort: never fails the redeem.
 */
async function markSwitchedAway(req: Request, toPlayerId: string): Promise<void> {
  const from = sessionClaims(req)?.p;
  if (!from || from === toPlayerId) return;
  try {
    await q(`UPDATE ${t("players")} SET switched_away_at = now() WHERE id = $1 AND switched_away_at IS NULL`, [from]);
  } catch (e) {
    console.error("[player] switched_away_at not recorded", e instanceof Error ? e.message : e);
  }
}

export async function playerAction(req: Request, context: Context): Promise<Response> {
  checkCsrf(req);
  const body = await readJson(req, PlayerActionSchema, BODY_LIMIT_DEFAULT);

  switch (body.action) {
    case "reset": {
      const player = await requirePlayer(req);
      await enforce([{ limit: LIMITS.resetPlayer, subject: player.id }]);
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
  }
}
