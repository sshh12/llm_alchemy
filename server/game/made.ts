// "Others made yours": how many other players have made an element this player was first in the
// world to make. The client tells the finder (src/app/lib/made.ts), as a number: never who.
//
// WRITE. A combine that adds someone else's world first to a player's library adds one to the
// element's row in first_makers (noteMade), after the response. READ. Bootstrap sends the counts
// of the player's own world firsts (madeFor), found through elements.discovered_by. No model or
// image call. Neither ever throws: a failed write loses one count and a failed read shows none.
//
// Known and accepted: "other player" is another player record, so a child whose school computer
// forgets them can count as someone else, and a player who resets and makes it again counts again.
import { q, t } from "../db.ts";

/** The most counts sent with a page load: the elements most often made by others come first. */
export const MADE_MAX = 1_000;

/** One more player made `elementId`, which `discoveredBy` was first to make. */
export async function noteMade(playerId: string, elementId: string, discoveredBy: string | null): Promise<void> {
  if (discoveredBy === null || discoveredBy === playerId) return;
  try {
    await q(
      `INSERT INTO ${t("first_makers")} AS f (element_id, makers) VALUES ($1::INT8, 1)
       ON CONFLICT (element_id) DO UPDATE SET makers = f.makers + 1`,
      [elementId],
    );
  } catch (e) {
    console.warn("[made] not counted", e instanceof Error ? e.message : typeof e);
  }
}

/** The player's world firsts that others have made since: element id to how many others. Null when there are none. */
export async function madeFor(playerId: string): Promise<Record<string, number> | null> {
  try {
    const rows = await q<{ id: string; makers: string }>(
      `SELECT f.element_id AS id, f.makers
         FROM ${t("elements")} e
         JOIN ${t("first_makers")} f ON f.element_id = e.id
        WHERE e.discovered_by = $1::INT8 AND e.status = 'active' AND f.makers > 0
        ORDER BY f.makers DESC, f.element_id
        LIMIT ${MADE_MAX}`,
      [playerId],
    );
    return rows.length > 0 ? Object.fromEntries(rows.map((r) => [String(r.id), Number(r.makers)])) : null;
  } catch (e) {
    console.warn("[made] not read", e instanceof Error ? e.message : typeof e);
    return null;
  }
}

/** The meta key that switches the lab secrets (src/app/lib/secrets.ts) off while a row with it exists. */
export const SECRETS_OFF_KEY = "secrets:off";
const SECRETS_MEMORY_MS = 60_000;
let secretsCache: { off: boolean; until: number } | null = null;

/** Whether the lab secrets are switched off: read at most once a minute per instance. Never throws (a failed read keeps the last answer, at first on). */
export async function secretsOff(now = Date.now()): Promise<boolean> {
  if (secretsCache && secretsCache.until > now) return secretsCache.off;
  try {
    const rows = await q<{ key: string }>(`SELECT key FROM ${t("meta")} WHERE key = $1`, [SECRETS_OFF_KEY]);
    secretsCache = { off: rows.length > 0, until: now + SECRETS_MEMORY_MS };
  } catch (e) {
    console.warn("[secrets] switch not read", e instanceof Error ? e.message : typeof e);
    secretsCache = { off: secretsCache?.off ?? false, until: now + SECRETS_MEMORY_MS };
  }
  return secretsCache.off;
}

/** Tests: a fresh instance. */
export function resetSecretsCache(): void {
  secretsCache = null;
}
