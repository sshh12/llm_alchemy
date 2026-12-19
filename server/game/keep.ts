// "Keep" (KEEP_DOOR in ./arm.ts; the client's src/app/lib/keep.ts): one offer of a standing door
// back to the game, by device, for the treatment arm. On a Chromebook a docked card at the 15th
// discovery of the player's first day says "Press Ctrl + D to bookmark it", while the address
// bar carries ?b=1, so a bookmark made then opens with it and that day's load is recorded with
// the entry 'kept' (player_days.entry, as the client sends it). On Android, Windows and Mac the
// browser's own install dialog, behind an "Add" button, at 30 elements. The client decides
// what to show and when: the server only says who may be shown it (keepFor) and counts what was
// shown (the "keep" action of POST /api/player, ./player.ts, and bootstrap's 'kept' count).
//
// WHO. The treatment arm (KEEP_DOOR.digit of the public id), except a player created on a
// network-day flagged by "Not saved" (./forgetful.ts): those are the cohort of that experiment,
// which decides on January's players, so neither arm of it is shown anything new. That is the
// player told so on the request that created it, and, on every later load, a player whose
// network and UTC day of creation are a row of forgetful_nets (the same rows the check-in reads
// that cohort from). The control arm, and everyone while the flag is off, runs no query.
//
// PRIVACY. Nothing new is stored about a player: the 'kept' entry is one more value of a column
// that already exists, and the counters are daily totals (counters, as every "stat:" key).
//
// COST. One statement for a treatment player's load: two primary-key reads (the player's row for
// its network, then forgetful_nets by its key). Before migration 0014 it fails, and the answer
// is "no keep" for that load.
import { q1, t } from "../db.ts";
import { errors } from "../http.ts";
import type { PlayerRow } from "../session.ts";
import { KEEP_DOOR, armOf } from "./arm.ts";

/** Whether the player is in keep's treatment arm while it runs (before the "Not saved" exclusion). */
export const keepOffered = (publicId: string): boolean => KEEP_DOOR.enabled && armOf(publicId, KEEP_DOOR.digit) === "treatment";

/** The answer the "keep" action gives a player outside the treatment arm, as the jar's 404. */
export const noKeep = () => errors.notFound("Nothing to keep here.");

/**
 * Whether the player was created on a network-day flagged by "Not saved". Parameters: $1 the
 * player's id, $2 its UTC day of creation.
 */
export const keepExcludedSql = (): string =>
  `SELECT 1 AS hit FROM ${t("forgetful_nets")} f
    WHERE f.net = (SELECT p.created_ip_hash FROM ${t("players")} p WHERE p.id = $1) AND f.day = $2::DATE
    LIMIT 1`;

/**
 * Whether bootstrap may send `keep` to this player: the treatment arm, not created on a flagged
 * network-day. A player the request creates is not in forgetful_nets yet (the network-day's row
 * is written after the response), so bootstrap also leaves out one it has just told that its
 * network forgets. Never throws: a failed read sends no keep for this load, so the player is
 * shown nothing new.
 */
export async function keepFor(player: Pick<PlayerRow, "id" | "public_id" | "created_at">): Promise<boolean> {
  if (!keepOffered(player.public_id)) return false;
  try {
    const hit = await q1<{ hit: number }>(keepExcludedSql(), [player.id, player.created_at.toISOString().slice(0, 10)]);
    return !hit;
  } catch (e) {
    console.warn("[keep] not read", e instanceof Error ? e.message : e);
    return false;
  }
}
