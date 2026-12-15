-- "Not saved" (server/game/forgetful.ts): on school networks whose computers forget the player
-- when the child signs out, the game says so and offers the lab key as the way to save the lab.
-- Idempotent. Apply BEFORE deploying the code that reads it: the rule query names the index, so
-- until it exists the query fails and the server answers "does not forget" (one warning for each
-- player created, never a failed page load), and the note of a flagged network-day is skipped
-- (logged, never fatal) while the table is missing.

-- The players created on one network, newest first: the rule reads the last 28 days of one
-- network on every player creation there (at most once in 10 minutes per network and function
-- instance). Partial: only players created by v2 carry a network (legacy rows have none).
CREATE INDEX IF NOT EXISTS players_created_net_idx ON {{schema}}.players (created_ip_hash, created_at) WHERE created_ip_hash IS NOT NULL;

-- One row per network and UTC day on which the rule held when a player was created there: the
-- keyed hash of the network (the same value as players.created_ip_hash) and the day. It holds
-- nothing about a player. The check-in reads the experiment from it (players created on a
-- flagged network-day, by arm), so the cohort is what the server saw that day, not a rule run
-- again later on data the feature has since changed.
CREATE TABLE IF NOT EXISTS {{schema}}.forgetful_nets (
  net STRING NOT NULL,
  day DATE NOT NULL,
  PRIMARY KEY (net, day)
);
