-- The Night Jar (server/game/jar.ts): a player leaves one of their own elements in a jar on the
-- workbench, gets one new element at once and a few more on a later day. Everything it gives is
-- an element that already exists, with its art, so it makes no model or image call.
-- Idempotent. Apply BEFORE deploying the code that reads it: until the table exists the jar is
-- simply not offered (the bootstrap read is caught and logged) and no page load fails.

-- One row per planting. A player has at most one row with opened_at NULL: the jar that is
-- growing now. It holds which of the player's elements went in and the player's local days of
-- planting and opening; nothing else about the player. Elements the jar gives are ordinary rows
-- of discoveries with source 'jar' (beside starter, combine and legacy) and the recipe that makes
-- them, so player metrics that count discoveries by combining leave them out.
CREATE TABLE IF NOT EXISTS {{schema}}.jars (
  player_id INT8 NOT NULL,
  seq INT4 NOT NULL,
  element_id INT8 NOT NULL,
  set_day DATE NOT NULL,
  set_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  opened_day DATE NULL,
  opened_at TIMESTAMPTZ NULL,
  granted INT2 NULL,
  PRIMARY KEY (player_id, seq)
);
