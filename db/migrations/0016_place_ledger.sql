-- The place ledger (server/game/places.ts): which networks are one place, a school or the
-- schools of a district behind several networks, kept as counts after player_days.net is
-- cleared. The check-in groups the networks into places (scripts/analytics/places.ts).
-- Idempotent. Apply BEFORE deploying the code that writes it: until the tables exist the sweep
-- finds them missing, writes nothing and tries again an hour later on that instance (never a
-- failed page load), and the check-in says the ledger is not yet readable.

-- One row per day and pair of networks that a player joined that day: the network the player
-- was created on (players.created_ip_hash) and the network of the day (player_days.net), with
-- how many players did (n). net_a is the smaller hash. Only players created on a Chromebook or
-- an Apple device who combined that day, with their last event between 12:00 and 22:00 UTC,
-- make a pair. Keyed hashes of networks (the same value as players.created_ip_hash) and a
-- count: nothing about a player. Kept 35 days.
CREATE TABLE IF NOT EXISTS {{schema}}.place_edges (
  day DATE NOT NULL,
  net_a STRING NOT NULL,
  net_b STRING NOT NULL,
  n INT4 NOT NULL,
  PRIMARY KEY (day, net_a, net_b)
);

-- One row per day and network on either side of such a pair that had players combining on it
-- that day: how many combined there (mixing), how many of those had no earlier day of play
-- (new), how many make pairs (school_dev) and the latest event among them (last_at, for the
-- check-in's "stopped early"). Kept 35 days.
CREATE TABLE IF NOT EXISTS {{schema}}.place_nets (
  day DATE NOT NULL,
  net STRING NOT NULL,
  mixing INT4 NOT NULL,
  new INT4 NOT NULL,
  school_dev INT4 NOT NULL,
  last_at TIMESTAMPTZ NULL,
  PRIMARY KEY (day, net)
);
