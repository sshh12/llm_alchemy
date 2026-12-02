-- Lab keys (server/game/labKey.ts, POST /api/player "lab-key" and "redeem-key"): four words a
-- child can write on paper that open their lab on any computer. Idempotent and additive.
--
-- Apply this BEFORE deploying the code that reads these columns. The code has no fallback for
-- a missing column: until the migration is applied, "Show my lab key", "Have a lab key?" and
-- Reset progress answer 500 (nothing else reads the columns, so play itself is unaffected).
--
--   lab_key          40 random bits, shown as four words of src/shared/labKeyWords.ts (ten bits
--                    a word). NULL until the player first asks for the key. It is a bearer code,
--                    like a transfer code: whoever types the words becomes this player. To take
--                    a key away, set it back to NULL (the player's next request makes a new one).
--   lab_key_used_at  when the key last opened this player on a browser. Reset progress is
--                    refused for 24 hours after it, so someone who read a classmate's key
--                    cannot wipe their lab.
ALTER TABLE {{schema}}.players ADD COLUMN IF NOT EXISTS lab_key INT8 NULL;
ALTER TABLE {{schema}}.players ADD COLUMN IF NOT EXISTS lab_key_used_at TIMESTAMPTZ NULL;

-- One player per key: the redeem lookup, and what makes a random collision impossible to use
-- (the second player's write fails and the server draws again). NULLs never collide.
CREATE UNIQUE INDEX IF NOT EXISTS players_lab_key_idx ON {{schema}}.players (lab_key);
