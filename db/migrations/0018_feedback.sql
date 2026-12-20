-- The Ask (server/game/feedback.ts, ASK in server/game/arm.ts): at most one row per player, written
-- when the question is shown, updated once with the answer, a dismiss or a timeout. The body is the
-- player's text AFTER the server's scrub (emails, links, phone-like numbers and @handles removed),
-- at most 1,000 characters, never shown to any player, never sent to analytics or to a model, and
-- cleared after 365 days (the row stays, so nobody is asked twice). Context is fixed by the server
-- at show time: no IP, no user agent string, no network hash.
-- Idempotent. Apply BEFORE deploying the code that reads it: until the table exists bootstrap's
-- read fails, is caught, and nobody is asked.
CREATE TABLE IF NOT EXISTS {{schema}}.feedback (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  player_id INT8 NOT NULL,                  -- players.id (internal, anonymous); one row per player
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),   -- shown at
  day DATE NOT NULL,                        -- the player's local day when shown
  arm STRING NOT NULL CHECK (arm IN ('a','b','c','d')),
  outcome STRING NOT NULL DEFAULT 'shown' CHECK (outcome IN ('shown','sent','dismissed','timeout')),
  answered_at TIMESTAMPTZ NULL,
  opened BOOL NOT NULL DEFAULT false,       -- reached the writing sheet
  chip STRING NULL CHECK (chip IS NULL OR chip IN ('make','harder','friends','show')),
  body STRING NULL CHECK (body IS NULL OR length(body) <= 1000), -- without the chip's pre-filled start
  body_len INT2 NULL,                       -- scrubbed length, kept after the body is cleared
  scrubbed INT2 NOT NULL DEFAULT 0,         -- how many things the scrub removed
  flagged BOOL NOT NULL DEFAULT false,      -- scrubbed or a word failed the school-safety list
  discoveries INT4 NOT NULL,                -- non-starter elements in the library when shown
  days_active INT4 NOT NULL,                -- player_days rows when shown
  active_mins INT4 NOT NULL,                -- sum(player_days.active_secs)/60 when shown
  device STRING NULL,                       -- players.acq_ua_class (coarse platform)
  school BOOL NOT NULL DEFAULT false,       -- the request's network counted as a school that day
  UNIQUE (player_id),
  INDEX feedback_created (created_at)
);
