-- Element cost sanity (2026-12-08). On 2026-12-07 3,747 elements held corrupt negative steps: a
-- value over the INT4 range was cast to INT4 as a placeholder and CockroachDB wrapped it, and
-- combine's "only ever lower" rule then spread it until deep mixes failed to store. Combine now
-- caps and guards the values (server/game/combine.ts, server/game/dto.ts STEPS_MAX); this makes
-- the database refuse a corrupt cost outright, so it fails one write (combine's lowering runs in a
-- savepoint and is skipped) instead of spreading. NULL stays allowed (unknown cost). A tree cost is
-- at least the longest path, so steps >= depth. Added NOT VALID, then validated on its own: every
-- row passed the check on 2026-12-08.
ALTER TABLE {{schema}}.elements ADD CONSTRAINT IF NOT EXISTS elements_cost_sane
  CHECK (depth >= 0 AND steps >= 0 AND steps >= depth) NOT VALID;

ALTER TABLE {{schema}}.elements VALIDATE CONSTRAINT elements_cost_sane;
