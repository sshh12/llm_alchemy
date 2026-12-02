-- "Your school today" (server/game/school.ts): players on one school network see how many
-- alchemists are mixing there today and what they discovered.
-- Idempotent. Apply BEFORE deploying the code that writes the column: the player_days upsert
-- falls back to its pre-0012 statement on undefined_column and the school lookup answers "not a
-- school", so a late migration only hides the feature (and costs a second statement per load
-- and combine until it is applied); it never loses loads, players or combines.

-- player_days.net: the keyed hash of the client network (server/http.ts ipHash, the same value
-- as players.created_ip_hash) that the player's latest load or combine of that local day came
-- from. Written in the upsert that already counts the load or combine (server/game/players.ts
-- activitySql), only on days that can be a school day (Monday to Friday). It is needed only
-- while that day can still be "today" somewhere: server/game/school.ts sweepOldNets sets it back
-- to NULL on rows more than two days old. It is a new stored signal: a stable keyed id that is
-- the same for a player at home and for everyone else behind that address. Never a raw address,
-- and never sent to a client.
ALTER TABLE {{schema}}.player_days ADD COLUMN IF NOT EXISTS net STRING NULL;

-- The day's players on one network (the school rule on every bootstrap, at most once a minute
-- per network and function instance, and the wall) and the sweep's "older days that still have
-- a network". Partial, so it holds only the last few days' rows; combines is deliberately not
-- stored in it (every combine would rewrite the entry).
CREATE INDEX IF NOT EXISTS player_days_day_net_idx ON {{schema}}.player_days (day, net) WHERE net IS NOT NULL;
