-- "Others made yours" (server/game/made.ts): how many OTHER players have made an element that a
-- player was first in the world to make. One row per such element, counted up when a combine adds
-- it to another player's library (discoveries by the Night Jar or an import do not count). A
-- number only: who made it is not kept here, and nobody is ever named.
-- Idempotent. Apply BEFORE deploying the code that reads it, then run scripts/backfill-makers.ts
-- once after the deploy: it sets every count from the discoveries table. Until the table exists
-- the read and the count each fail, are caught, and nothing is shown.
CREATE TABLE IF NOT EXISTS {{schema}}.first_makers (
  element_id INT8 NOT NULL PRIMARY KEY,     -- elements.id; its discovered_by is the first maker
  makers INT8 NOT NULL DEFAULT 0            -- other players who made it by combining
);
