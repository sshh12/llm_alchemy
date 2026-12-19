-- The proof-of-work draw (server/pow.ts POW_DRAW; docs/ARCHITECTURE.md "Abuse & cost defenses"):
-- each new challenge asks for 12 or 16 bits at random, and the player keeps the bits of the
-- challenge that created it, so activation and return can be compared by difficulty.
-- Idempotent. Apply BEFORE deploying the code that writes it: until the column exists the
-- player is created without it (server/game/players.ts createPlayer falls back on
-- undefined_column), so a late migration loses the bits, never a player.

-- Written once, when the player is created. NULL on players created before this migration and on
-- legacy players (adoption solves no proof-of-work). A salt from before the draw counts as
-- POW_BITS, the difficulty it was issued at. Nothing else about the player: the bits are the
-- server's own draw, not something the browser said.
ALTER TABLE {{schema}}.players ADD COLUMN IF NOT EXISTS pow_bits SMALLINT NULL;
