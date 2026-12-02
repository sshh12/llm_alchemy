// Lab keys: four words that open a player's lab on any computer (POST /api/player "lab-key" and
// "redeem-key"). A key is 40 random bits in players.lab_key (migration 0011), shown as four
// words of src/shared/labKeyWords.ts. It is a bearer code like a transfer code, so nothing here
// logs a key or its words, and a wrong key gets the same answer whatever was wrong with it.
// Daily stats (bumpStat): "labkey:issued" (a key created), "labkey:redeemed" (a key opened a lab
// on a browser that was not already in it), "labkey:failed" (a try that opened nothing; tries
// have no global limit, so this count is how a spread-out guessing run shows up).
import { randomInt } from "node:crypto";
import { labKeyToWords, wordsToLabKey } from "../../src/shared/labKeyWords.ts";
import { q1, t } from "../db.ts";
import { errors } from "../http.ts";
import { bumpStat } from "../ratelimit.ts";

/**
 * Reset progress is refused this long after a lab key opened the player. It is a one-day delay,
 * not a lock: once the day is over, any browser the key opened can reset the lab.
 */
export const LAB_KEY_RESET_PAUSE_MS = 24 * 3_600_000;
export const RESET_PAUSED_MESSAGE = "Reset is paused for a day after a lab key is used.";

const KEY_SPACE = 2 ** 40;
/** Draws before giving up on a free key (with 100,000 keys issued, one draw in ten million collides). */
const ISSUE_ATTEMPTS = 5;
const UNIQUE_VIOLATION = "23505";

/** The player's four words, creating the key on the first request. */
export async function labKeyFor(playerId: string): Promise<string[]> {
  const row = await q1<{ lab_key: string | null }>(`SELECT lab_key FROM ${t("players")} WHERE id = $1`, [playerId]);
  if (!row) throw errors.unauthorized();
  if (row.lab_key !== null) return labKeyToWords(Number(row.lab_key));
  for (let attempt = 0; attempt < ISSUE_ATTEMPTS; attempt++) {
    const key = randomInt(KEY_SPACE);
    let stored: { lab_key: string } | undefined;
    try {
      // COALESCE: two first requests at once both get the key that was stored first.
      stored = await q1<{ lab_key: string }>(
        `UPDATE ${t("players")} SET lab_key = COALESCE(lab_key, $2::INT8) WHERE id = $1 RETURNING lab_key`,
        [playerId, key],
      );
    } catch (e) {
      // Another player already holds this key (players_lab_key_idx): draw again. Not logged:
      // the error names the key.
      if ((e as { code?: string }).code === UNIQUE_VIOLATION) continue;
      throw e;
    }
    if (!stored) throw errors.unauthorized();
    if (Number(stored.lab_key) === key) await bumpStat("labkey:issued");
    return labKeyToWords(Number(stored.lab_key));
  }
  throw new Error(`[labkey] no free key in ${ISSUE_ATTEMPTS} draws`);
}

/**
 * The player the typed words open, or null. Null covers everything that can be wrong: not four
 * words, a word that is not on the list, a key nobody holds. The player is stamped as opened by
 * key just now (lab_key_used_at), which starts the one-day reset delay, unless `session` (the
 * request's signed session claims) is already that player at its current session_version.
 * Typing your own key on your own browser opens nothing new (`own`): it does not delay your own
 * reset and is not a redemption.
 */
export async function redeemLabKey(
  words: readonly string[],
  session: { p: string; v: number } | null = null,
): Promise<{ id: string; session_version: number; own: boolean } | null> {
  const key = wordsToLabKey(words);
  if (key === null) return null;
  const player = await q1<{ id: string; session_version: number }>(
    `UPDATE ${t("players")}
        SET lab_key_used_at = CASE WHEN id = $2::INT8 AND session_version = $3::INT8 THEN lab_key_used_at ELSE now() END
      WHERE lab_key = $1::INT8
      RETURNING id, session_version`,
    [key, session?.p ?? null, session?.v ?? null],
  );
  if (!player) return null;
  // The same test as the CASE above.
  const own = session !== null && session.p === String(player.id) && session.v === Number(player.session_version);
  return { id: player.id, session_version: player.session_version, own };
}

/** Whether a lab key opened this player in the last 24 hours (Reset progress is refused until they are over). */
export async function resetPausedByLabKey(playerId: string, nowMs = Date.now()): Promise<boolean> {
  const row = await q1<{ lab_key_used_at: Date | null }>(`SELECT lab_key_used_at FROM ${t("players")} WHERE id = $1`, [playerId]);
  const usedAt = row?.lab_key_used_at;
  return !!usedAt && nowMs - new Date(usedAt).getTime() < LAB_KEY_RESET_PAUSE_MS;
}
