# Infinite Alchemy v2 — Architecture

Infinite Alchemy (est. May 2023) is an AI-powered element-combining game: drag two or
more elements together and an LLM decides what you made; an image model paints it.
v2 is a ground-up rewrite. This document is the source of truth for how it fits together.

## Stack

| Layer | Choice | Why |
|---|---|---|
| Frontend | Vite 8 + React 19 SPA, TypeScript, Tailwind CSS v4, `motion` (pinned), `@tanstack/react-virtual`, `radix-ui` (Dialog/Popover only), `zustand`, `qrcode.react` (transfer QR; lazy Settings chunk only) | The game is one interactive screen; a static SPA costs zero function invocations to serve. |
| Backend | Netlify Functions v2 (`netlify/functions/*.mts`, web-standard `Request`/`Response`, path routing, `config.rateLimit`) | Small per-endpoint bundles, fast cold starts, and native platform rate limiting (Next.js route handlers can't declare Netlify rate limits and run as one large function). |
| DB | Existing CockroachDB Cloud (Basic, us-east1) via `pg` + raw SQL | New tables live in SQL schema `alchemy` next to the untouched legacy `public."Alchemy*"` tables. |
| Image storage | Netlify Blobs store `element-art`, served by `/img/:id/:key.webp` with immutable CDN caching; resized through Netlify Image CDN | No native deps; one function call per image per CDN, then free. |
| LLM | OpenAI `gpt-6-luna`, Responses API, strict JSON schema, `reasoning.effort: "none"`, temperature 0, prompt in `server/ai/prompts.ts`. A call that is late (5 s) or has failed gets one call with the same request to `gpt-5.6-luna`, the fallback model (see "The model call"). | ~1.5 s, ~$0.0001 per new recipe. A fallback call: ~1.5 s, about $0.0005. |
| Images | OpenAI `gpt-image-2.5-flare-2026-09-08`, 816×816, `quality: "low"`, transparent webp | ~$0.005 and ~8 s per image; generated lazily on first need. |
| Sort AI | TypeSafe Jev `jev-1.14.0` (System One `score`/`choice`/`noul` questions), raw `fetch` in `server/ai/jev.ts` | ~$0.004 per 1k-element rank sort (measured 92 input tokens per element for rank, ~153 for 3 groups, ~256 for 8 groups ≈ $0.011 per 1k; output is free); numbers only, never text. |

Hosting constraints that shape the design (Netlify legacy **Starter** plan, $0, plus the
**Functions Level 1** add-on, $25/site/month, which Netlify applies automatically whenever a site
passes Level 0's 125k calls or 100 hours; this site always does): 2M function calls and 1,000
function-hours per site/month, 100 GB bandwidth, **2 platform rate-limit rules**. The month is
Netlify's billing period, from the 26th at midnight Pacific time to the end of the 25th, and
anything past the allowance is billed as an overage. Usage (2026-12-05, from Netlify): 648,557
function calls and 274 function-hours in the first 9.7 days of the period that began 11-26,
growing with classroom traffic. Function-hours are only on the Netlify usage page; `npm run
checkin` counts calls from the database (within about 2% of Netlify's count on 12-05) and
projects them to the end of the period. Do not move to a credit-based plan: deploys (15 credits each), compute and requests all draw credits, and a
plan out of credits suspends the site. So: static pages, one bootstrap call per session,
client-side recipe cache, CDN-cached images, and rate limits in front of the costly paths.

## Repository layout (ownership in parentheses)

```
db/migrations/*.sql          versioned idempotent SQL ({{schema}} placeholder)          (db)
scripts/                     migrate, backfill-legacy, repair-legacy, generate-challenges, check-challenges, enrich-elements, classify-recognizable, purge-elements, recompute-depth, seed-e2e (db); analytics/checkin, analytics/pull (see "Analytics"); jev-smoke (manual live Jev check)
server/                      backend modules shared by functions                       (server)
  env.ts db.ts http.ts session.ts ratelimit.ts pow.ts blobs.ts
  ai/llm.ts ai/image.ts ai/jev.ts ai/mock.ts ai/prompts.ts
  game/*.ts                  bootstrap, combine, sort (+ sortSpec.ts zod schemas), legacy import, challenges, images, DTO mapping, player actions (labKey.ts lab keys, school.ts "Your school today"), arm.ts (experiment arms), forgetful.ts ("Not saved": networks whose computers forget the player), jar.ts (the Night Jar)
netlify/functions/*.mts      thin HTTP handlers: bootstrap, combine, sort, image, img, player, report, daily (the /daily page) (server)
src/shared/                  contracts + pure logic used by both sides (api.ts, names.ts, rarity.ts, dates.ts, pow.ts, sortSpec.ts, mockSort.ts, hash.ts, starters.ts, pages.ts, labKeyWords.ts, jar.ts); schoolSafety.ts (the school-safe name and emoji check) is for the server and scripts only, never imported by src/app
src/app/                     the React app                                             (frontend)
public/                      static assets, manifest, icons, llms.txt, robots.txt, service-worker.js kill switch; content pages + sitemap.xml generated by scripts/build-pages.ts (web-meta)
index.html                   head/meta/OG                                              (web-meta + frontend)
e2e/, playwright.config.ts   Playwright suites (mock AI, isolated DB schema)           (e2e)
```

## Data model

See `db/migrations/0001_init.sql`. Key rules:

- **Elements** are unique by `name_key` (see `src/shared/names.ts`). `name` is display text
  (title-cased for legacy rows; LLM casing for new rows, e.g. "Isaac Newton"). `fold_key`
  lets a new LLM answer like "time-travel" reuse an existing "time travel".
- `status = 'quarantined'` elements (legacy spam) are kept so every legacy id still maps,
  but they are never shown, never combinable, and never challenge targets.
  `quarantine_reason` says why: `legacy-filter` (backfill), `review` (purged junk) or
  `orphaned` (cut off by a purge; see "Element purge").
- **Recipes** are keyed by `ingredient_ids` = the ingredient multiset sorted ascending
  **numerically** (BigInt compare; duplicates kept). Once active, a recipe's result never
  changes — this guarantees daily challenges stay solvable. A recipe whose stored result is
  quarantined (and that is not `protected`) is "healed": the next combine re-rolls it with the
  LLM and updates the row.
- `depth` = generations from the starters (min over recipes of 1 + max ingredient depth);
  `steps` = min number of combinations (min over recipes of 1 + Σ steps of distinct
  ingredients). Steps count the whole recipe tree, so they grow exponentially with depth; the
  column is INT4 and combine saturates them at its maximum (`STEPS_MAX` in `server/game/dto.ts`,
  after deep mixes failed to store on 2026-12-07). A negative stored value is corrupt: 3,747 rows
  had one on 2026-12-08 (repaired to their true values), because CockroachDB can silently wrap a
  placeholder cast to INT4 (2,218,275,875 became -2,076,691,421), so SQL casts its parameters to
  INT8 and lets the INT4 column refuse a value out of range. Combine treats a negative depth or
  steps as unknown, `db:depth` replaces it, and the CHECK constraint `elements_cost_sane`
  (migration 0013: both non-negative, steps >= depth) refuses one outright. Both are only ever
  lowered; new recipes update them incrementally:
  combine writes only when the recipe is shorter, inside a savepoint, and a failed write is
  logged (`[combine] lower skipped`) and skipped rather than failing the combine.
  Combine lowers only the result's row, so descendants drift high: run `npm run db:depth`
  (`scripts/recompute-depth.ts`, dry run unless `--run`; lowers only, never while `db:purge`
  apply/restore runs) periodically. Increases (after a purge) belong to `db:purge`.
  Rarity is derived from depth at read time (`src/shared/rarity.ts`).
- **Discoveries** = a player's library (`player_id, element_id`). Starters are inserted on
  player creation. `source` says how a row came to be: `starter`, `combine` (with `recipe_id`,
  the recipe that made it), `legacy` (brought over from the 2023 game) or `jar` (given by the
  Night Jar, also with the recipe that makes it). Every count of discoveries by combining
  reads `source = 'combine'`, so what a jar gives is in the library and in none of those
  counts.
- **Challenges**: one row per day with easy/hard/expert targets and the steps each needed when
  it was picked (the number players see). Days before `CHALLENGE_CUTOVER_DAY` (2026-11-06) are
  legacy history; days from the cutover for 5 years are stored by
  `scripts/generate-challenges.ts`, with a short pick record in `challenges.meta` (migration
  0010). See "Daily challenge generator".
- **Recognizable targets**: `elements.recognizable` (set by `npm run db:classify` with gpt-6-luna, run before `db:challenges`) marks real, widely known names; every generated tier draws only recognizable candidates ("Geyser", not "Temporaplasm"), with no fallback.
- **Counters** power rate limits, global daily budgets and PoW replay protection
  (single-statement UPSERT increments; row-level TTL cleans up).
- **Element reports** (`element_reports`, migration 0009): one row per (player, element) from
  "Report this element", first report wins (`reason`: inappropriate | wrong | other | NULL). Read
  only in aggregate, as input to the purge review; a report changes nothing in the game.
- **Player signals** (migration 0009): `players.acq_touch`, `standalone_at` and the
  `player_days` timing columns. See "Analytics".
- **Lab keys** (migration 0011): `players.lab_key` (40 random bits, unique, NULL until the
  player first asks for the key) and `players.lab_key_used_at` (when the key last opened the
  player on a browser that was not already in it). See "Sessions & identity".
- **The day's network** (migration 0012): `player_days.net`, a keyed hash kept for about two
  days. See "Your school today".
- **Flagged network-days** (migration 0014): `forgetful_nets (net, day)`, the keyed hash of a
  network and a UTC day, nothing about a player, and the partial index
  `players_created_net_idx (created_ip_hash, created_at) WHERE created_ip_hash IS NOT NULL`
  that the rule reads. See "Not saved".
- **Jars** (migration 0015): `jars (player_id, seq, element_id, set_day, set_at, opened_day,
  opened_at, granted)`, one row per planting, and at most one per player with `opened_at`
  NULL: the jar that is growing now. See "The Night Jar".
- **The place ledger** (migration 0016): `place_edges (day, net_a, net_b, n)` and
  `place_nets (day, net, mixing, new, school_dev, last_at)`, keyed network hashes and counts
  only; pairs kept 9 days, networks 35. See "The place ledger".
- **Proof-of-work bits** (migration 0017): `players.pow_bits` (SMALLINT, NULL = unknown), the
  difficulty of the challenge that created the player. See "Abuse & cost defenses" (the
  proof-of-work draw).

All ids are INT8 and travel as decimal strings (they exceed JS safe integers).
`pg` type parsers: INT8 → string (default), DATE (1082) → string, TIMESTAMP (1114) → treat as UTC.

## Game rules

- Starters: Earth, Water, Air, Fire, Time. Shelf order is `STARTER_ORDER` in
  `src/shared/starters.ts` (Water, Fire, Earth, Air, Time): its first two are the onboarding demo
  pair (`DEMO_RECIPE`, used by the How-to-play demo and copy), and the library's time and rarity
  sorts break the starters' tie with it.
- Combine 2–4 owned elements (duplicates allowed). Order never matters.
- Known recipe → result immediately. Unknown → LLM proposes `{name, emoji, description, notable}`;
  the server validates with `checkName` (retry once with feedback, then `fizzled`, nothing saved;
  time bounds in "The model call").
  The LLM must never return an ingredient unchanged.
- `ruleViolations` (`server/ai/common.ts`) also rejects the old model's naming ladders that the
  purge removed, each with retry feedback: counted/multiplied forms (Double/Quadruple Flag,
  Doublejar, Twin X, X Trio, Pair of X, N-fold), spelled-out sums (Sixty-Four), hype prefixes
  spaced or glued (Mega Mountain, Megageyser) and meme suffixes (Cakeception, Smogzilla), plus
  ingredients glued with a shared letter (Dreamachine). An allowlist keeps established terms
  (Double Rainbow, Twins, Supernova, Steampunk, Tornado); proper nouns skip all but the
  multiplier check. Prompt rule 8 asks for the same up front.
- A name on `NAME_DENY` is refused the same way, and is never given or shown (see "Names a
  teacher would object to").
- The first player to create an element is its discoverer ("First discovery").
- Daily challenge: producing a target via any combine on that day completes the tier.
  Legacy days took their tiers from BFS depth (easy = tier 2, hard = tier 4, expert = tier 6,
  over active 2-ingredient recipes from the starters); days from the cutover are picked as
  "Daily challenge generator" describes.
- Reset progress: library back to starters; firsts and challenge history are kept. It is refused
  for 24 hours after a lab key opened the player on another browser (see "Sessions &
  identity").
- Free. No credits, no payments.

## API (contract: `src/shared/api.ts`)

| Endpoint | Function | Notes |
|---|---|---|
| `POST /api/bootstrap` | `bootstrap.mts` | Session + library + stats + today's challenge + history + recent, plus `school` on a school network (see "Your school today"), `saveLab` while that experiment runs (see "Not saved"), `jar` for the treatment arm of the Night Jar (see "The Night Jar") and `keep` for the treatment arm of "Keep" (see "Keep"). Creates the player (PoW-gated) or adopts a legacy player. One call per page load (plus one automatic retry, and a silent refresh when a tab resumes on a new day: `refresh: true`, counted as no load; see "Boot"). Optional `hint` (client signals, see "Analytics"). |
| `POST /api/combine` | `combine.mts` | Platform rate rule #1: 300 a minute per IP. Ownership-checked. A new recipe asks the model (see "The model call"). |
| `POST /api/image` | `image.mts` | Platform rate rule #2: 60 a minute per IP. Lazily generates art (sync, ≤ ~25 s) under a DB lease. |
| `GET /img/:id/:key.webp` | `img.mts` | Serves Blobs bytes with `Cache-Control: public, max-age=31536000, immutable` and `Netlify-CDN-Cache-Control: public, durable, max-age=31536000, immutable`. |
| `POST /api/player` | `player.mts` | `reset`, `transfer-code`, `redeem`, `lab-key`, `redeem-key` (see "Sessions & identity"), `school` (see "Your school today"), `jar-set` and `jar-open` (see "The Night Jar"), and `keep` (see "Keep"). |
| `POST /api/sort` | `sort.mts` | No platform rule (both are used). Ownership-checked; names from the DB; app limits + `JEV_DAILY_CAP`. Combine piggybacks `sortScore` for a new discovery. See "Custom sort". |
| `POST /api/report` | `report.mts` | `{id, reason?}` → `{ok: true}`. "Report this element" (details menu). Session required. Any active element can be reported (the feed and the "Your school today" wall show elements the player does not have), and so can anything in the player's library whatever its status and a target of a challenge that is "today" somewhere; any other id is 403 ("That element can't be reported."). `report.player` 20/day; `INSERT … ON CONFLICT DO NOTHING` into `element_reports`. |

Every POST requires `content-type: application/json` and header `x-ia-client: 1`, a body
under the per-route size cap, and (when present) a same-origin `Origin`/`Sec-Fetch-Site`.
Errors use `ApiError` with the right HTTP status (400/401/403/404/429/503/422).

Tabs left open keep running an older bundle for days. New request fields are optional, fields
the server does not know are ignored, and new response fields are optional on the client, so an
old client and a new server (or the reverse) keep working across a deploy.

### The model call (`combine`, `server/ai/llm.ts`)

A new recipe gets at most 12 s of model time in all (`DEADLINE_MS`): the client gives up on
`/api/combine` at 15 s, and an answer stored after that would never reach it. These limits are per
request: a combine that got no reply at all (`network`: the connection dropped; not a timeout,
offline or cancelled) is sent once more after 1.5 s with the rest of the first request's 15 s, at
least 5 s (`combine` in `src/app/lib/api.ts`), so one combine can wait about 21.5 s. If the first
request was stored before its reply was lost, the retry reads that recipe; the server then says
the result is not new, and `mergeTiles` treats it as new anyway when this screen does not own it,
so it joins the library. What the lost reply would have shown comes with the later answer, in
two fields that say what is true now and not only what this request did. `first`: the player is
the first discoverer of the result, by this request or an earlier one (`firstEver` is true only
on the request that created the element); the tile gets its gold seal from it
(`isFirstDiscoverer` in `src/app/state/game.ts`). `done`: every tier of the day that this result
is the target of and that the player has completed, now or earlier (`completed` holds only the
tiers this request completed); each of them that the screen still shows open is ticked,
celebrated and counted, once (`tiersDoneHere`), and one already ticked there is left alone. Both
are optional: a server from before them sends neither, and the client then goes by `firstEver`
and `completed`. If the first request was still running, the retry asks the model itself (one more
model call and one more charge on the per-player limits) and the later store reads the winner
(`Raced`).

Provider failures are latency. The main model is slow in windows just after the top of the hour
and, since 2026-12-08, in bursts on US school mornings (15:00-18:00 UTC); off-peak every call
answers within 2.3 s. When it is slow, one more call to it is slow too. So a call that is late,
or that has failed, is rescued by one call to another model (`ask` in `server/ai/llm.ts`):

- **Two models.** The first call of every question goes to the main model, `gpt-6-luna`
  (`COMBINE_MODEL`). The fallback model is `gpt-5.6-luna` (`FALLBACK_MODEL`). It gets the same
  request: the same prompt, schema and settings, and the same scrambled player id. It is never
  the first call of a combination, because a call to it costs about four to five times as much
  (about $0.0005 against $0.0001).
- **Fallback call.** A first call still unanswered 5 s after its question was asked
  (`HEDGE_AFTER_MS`) gets one call to the fallback model. Both run from then on: the first
  response wins and the other call is aborted. A first call that fails with a transient error
  (connection, timeout, 408, 409, 429, 5xx) gets its fallback call at once. The 5 s are when
  an answer counts as late (`LATE_MS`). On 2026-12-15, a slow school day, that was 7.6% of
  the calls up to 18:30 UTC (2,620 of 34,444 first answers) and about a quarter of the calls
  in the slow window, 16:25 to 18:14 UTC. A fallback call costs several times a main call, so
  it does not start sooner: 17% of that day's calls (5,993) were still unanswered at 3 s. The
  game also holds these calls to a number a day (the daily ceiling, below).
- **At most two calls per question**: the call as given and one fallback call, each with what
  is left of the deadline. The fallback call never starts with under 1 s of it left
  (`MIN_CALL_MS`).
- **Failures.** An error of the first call that is not transient (a bad request, a bad key)
  fails the question at once, whether or not the fallback call is running: it will not get
  better. A failure of the fallback call, transient or not, never fails the question while the
  first call is still running: the fallback is a rescue, and its own trouble (a parameter that
  model stops accepting) must not fail a combine the main model can still answer. The question
  fails once no call is running, and then with the first call's error: the failure kind
  (`fail:<kind>` below) is about the main model. A failed call is logged as
  `[llm] request failed`, or as `[llm] fallback request failed` when it was a call to the
  fallback model.
- **Corrective retry.** An invalid answer (see "Game rules") is asked again, with feedback,
  while at least 2.5 s of the deadline remain (`MIN_CORRECTIVE_MS`); an empty or cut-off
  answer is asked again as it was. A second invalid answer is `fizzled`. The retry goes to the
  model that answered the first question. After an answer of the main model it is asked the
  same way: the main model, then the fallback model after 5 s or on a transient failure. After
  an answer of the fallback model it is one call to the fallback model and nothing else: the
  main model was unanswered for 5 s, or had failed, moments ago, and the fallback model
  answers in about 1.5 s. A failure of that one call is the combine's failure.
- **At most four calls per combine**: the first, its fallback, the corrective retry, its
  fallback. A second ask (below) adds its own question.
- **The avoid-list draw** (a per-call experiment, December 2026; **settled off on 2026-12-21**:
  `AVOID_DRAW = { enabled: false, share: 0.5 }` in `server/game/arm.ts`; the read and the
  decision are in `.analytics/CHECKIN.md`). Its registered gate is that answers on the avoid
  list (the correction kind `subset_collision`, counted from the same deploy) are 20% or more of
  `llm:corrected` on one break day; the check-in's avoid line says whether that is met, and only
  then is it switched on. It changes both arms of the Night Jar alike, so it is settled (off, or
  on for every call) by 2027-01-03, before the jar's decision cohort starts; the check-in marks
  it with "!" if it is still drawn after that. A new mix's avoid list holds what smaller
  mixes of its ingredients already make (`resultsToAvoid` in `server/game/combine.ts`: A + A
  and B + B for a pair, every smaller part of 3 or 4). Until this draw it was used only to
  check the answer afterwards, and the first question never named it, although 93-95% of pair
  mixes have one; an answer on it is refused and corrected, at one more call and about 1.3 s
  for the child (a third to a half of fizzles are such collisions). Now each model call whose
  avoid list is not empty is drawn afresh, 50/50 and never by player (`avoidArm`,
  `drawArm`), so it takes no digit of the public id: in the treatment half the first question
  carries one more line naming those results in the plain words of the corrective retry
  (`buildCombineInput` in `server/ai/prompts.ts`: `From the game's checker: smaller mixes of
  these already make ["Lake","Steam"], so those are rejected. The result must need every
  ingredient.`); in the control half it does not. The names are each element's display name,
  cleaned like ingredients, without repeats, sorted, and at most 20 (`AVOID_FIRST_MAX`; the
  retry has no cap of its own, and a list never has more than 10 today). The fallback call of
  that question is the same request, so it carries the same arm, and the question repeated in
  the corrective retry keeps the line. A call with an empty list is in neither arm. The
  system prompt is unchanged, so the control half's prompt and the prompt cache are as
  before. A second ask (below) sends no first question and is not drawn. It changes both arms
  of every player experiment alike. Stats per arm (`llm:avoid:*`, below) and one
  `[combine] avoid-draw arm=<arm>` info line per new recipe with the ingredient and result
  names (`Water + Earth = Mud`), so 200 names an arm can be read from the function log.
  Answers become permanent recipes for everyone, which is why the names are read. Off: no
  first question names the list and no `llm:avoid:*` stat is written.
- **The daily ceiling on fallback calls.** A UTC day starts at most 12,000 of them
  (`FALLBACK_DAILY_MAX` in `server/game/combine.ts`): the calls that the daily stats
  `llm:hedged` and `llm:retried` count, one each (below). At about $0.0005 a call that is
  about $6 on the worst day, and the OpenAI budget pays for it: the image cap counts each of
  these calls as five model calls (`FALLBACK_CALL_WEIGHT`), so what a day spends on them is
  taken out of the art of the 7 days after it (see "Images"). The game hands the model call
  a gate (`mayFallback`, a
  `FallbackGate` in `server/ai/llm.ts`; the game's is `fallbackUnderMax`), and `ask` asks it
  once for a question, at the moment its fallback call is due and never before. The gate is
  one read of today's two counters in the table `counters`, and a combine that answers in
  time makes none. The first call runs on while the gate is asked, and its answer in that
  time is used at once. Yes: the fallback call starts, so at most 300 ms after it was due.
  No (the two stats together stand at 12,000 or more): that question has no fallback call and
  waits for the main model alone, and a first call that has failed fails the question. The
  child comes first: a read that fails (logged as `[combine] fallback ceiling read failed`),
  or a gate with no answer after 300 ms (`GATE_MS`; logged as `[llm] fallback gate`), counts
  as yes. The ceiling is not exact, in three ways. The stats are bumped after each combine,
  so the calls in flight when it is reached still go: a few dozen at most. A corrective retry
  that goes straight to the fallback model (after an answer of that model) is not asked
  about: it stands in for a main-model call, one for one, and `llm:corrected` counts it. And
  the fallback call of a second ask (below) passes the same gate, so it stops with the
  others, but it is in neither stat and adds nothing to the 12,000. The mock AI makes no
  fallback call and never asks. The check-in marks a day that reached the ceiling (see
  "Analytics").
  **Why 12,000.** Until the deploy of 2026-12-18 UTC the ceiling was 6,000, about $3 a day
  that the budget arithmetic left out. On Thu 2026-12-17 the main model was slow all morning:
  of 57,932 first asks, 8,262 had their first answer later than 5 s. The fallback call
  started 6,000 times and won 4,994 of them (83%). The ceiling was reached at about 18:00
  UTC, and 655 combines then timed out, 373 of them in the 18:00 UTC hour; 1.3% of the day's
  calls failed. The fallback worked: its ceiling was too low for such a day, and its $3 was
  spent outside the budget. So the ceiling is twice as high, and the budget counts the calls.
- A provider failure, or no time left, is 503 `ai_unavailable`; nothing is saved.
- **Why another model, and not the same call again.** Until 2026-12-15 the rescue was an
  identical call to the main model after 3 s (the hedge), and on 12-15 itself one more after
  6 s. That day, up to 18:30 UTC, there were 34,444 first asks, 5,993 second calls, of which
  221 gave the answer used, and 1,992 third calls, of which 9 did. 2,620 first answers came
  later than 5 s, 416 combines timed out at the 12 s deadline (43 to 80 on the school days
  before), and no answer came without a prompt-cache hit. A probe from outside the hosting
  platform the same day, 16:25 to 18:30 UTC (one call every 5 s to each model with the
  production prompt, 1,498 rounds each): `gpt-6-luna` p50 3.5 s, p90 7.5 s, 62% over 3 s, 33%
  over 5 s and 3 timeouts at 15 s, and between 17:00 and 17:40 UTC its median by ten minutes
  was 5.3 to 6.9 s; `gpt-5.6-luna` p50 1.4 s, p90 1.7 s, 1.1% over 3 s, 0.2% over 5 s and no
  failure. On 120 real recent combinations the fallback model gave a valid first answer for
  109 (the main model needs a corrective retry on about one in five), in 1.5 s at the median,
  and its names read natural and suitable. So the identical hedge at 3 s and the third call
  at 6 s are gone, and with them the events `third`, `third_won` and `uncached`. The comment
  on `FALLBACK_MODEL` has the same counts and probe.
- **Second ask** ("never empty-handed", an experiment, on from the deploy of 2026-12-06 UTC,
  read from local day 2026-12-07, and **switched off for everyone** from the deploy of
  2026-12-19 UTC: `NEVER_EMPTY` in `server/game/arm.ts`). Its 12-18 read found no gain in
  day-0 depth, play or return, a possible harm to reaching 20 discoveries on day 0, and a cost
  of 190-310 images a school day; failed calls were over 1% on two school days, the registered
  trigger. The check-in reads local days 12-07 to 12-18 (`NEVER_EMPTY_TO`) as its final read,
  and then a reversal read on the same digit over 12-19 to 2027-01-16
  (`NEVER_EMPTY_REVERSAL`), which should come out near zero; digit 30 is not given to another
  experiment before that. The code path below stays until a later change removes it. When on, for players whose public id has an odd hex digit at index 30
  (`armOf`; a pure function of the id, so nothing is stored), a never-tried mix whose answer is
  an element the player already owns is asked once more with that answer on the avoid list
  (`neverEmpty`, `server/game/combine.ts`). Only a mix with no recipe row at all qualifies: a
  recipe being healed keeps its one ask. One read-only lookup (`standing`) decides "owned", at
  one more database round trip. Two kinds of owned first answer are kept with no second ask.
  A current challenge target (`isTodayTarget`: a target of any day that is "today" somewhere)
  is never replaced, because making a target completes its tier even for a player who owns
  it; nothing is counted for it. And a slow first answer is kept: one that took more than 3 s
  to arrive (`REASK_MAX_FIRST_MS`, measured before the lookups), or that leaves under 3.5 s of
  the deadline (`REASK_MIN_MS`), since with a slow provider a second ask could hold the
  player to the deadline for an answer they already had. Those 3 s were the model call's
  hedge delay when the experiment started (2026-12-07). That delay is 5 s now, and this rule
  keeps its own 3 s while the experiment runs, so that what the treatment arm gets does not
  change under it. Otherwise the second ask starts from the first answer (`CombineRun`), so
  its one question is the corrective retry, inside the same 12 s: a call to the main model,
  and one to the fallback model if that call is late or fails, as for any question. Its
  follow-up has its own wording (`ALREADY_OWNED` in `server/ai/prompts.ts`, used by
  `buildCombineRetry`): the first answer broke no rule, so it is not called rejected, and the
  drop-test reminder, which would point back at that answer, is left out. The second answer
  is used only when it is valid and not owned (an element the player lacks, or a brand-new
  one); otherwise the first answer stands, and nothing on this path can fail the combine or
  ask a third time. No limit or budget is charged again, and nothing it does is counted in the
  `llm:*` stats, its fallback call included: that call passes the gate of the daily ceiling
  like any other, and is in neither of the two stats the gate reads. Daily stats:
  `neh:reask` (a second ask was made), `neh:converted` (its answer
  was used), `neh:new` (the used answer was a brand-new element, so an extra world-first
  against the same `IMAGE_DAILY_CAP`) and `neh:kept` (the first answer stood; also counted for
  a slow first answer that got no second ask, so owned first answers other than current
  challenge targets = converted + kept), plus one `[combine] reask` log line with both names
  per second ask. The mock AI ignores the avoid list, so in mock mode a second ask always ends
  as kept.
  **Switching it on is three edits, made together**: `NEVER_EMPTY.enabled = true` in
  `server/game/arm.ts`; `NEVER_EMPTY_FROM` in `scripts/analytics/checkin.ts` set to the first
  local day that begins after the deploy (see "Analytics"); and the one test that pins the
  shipped state ("ships switched on" or "off", on the digit at index 30) in `server/game/arm.test.ts`.
  `scripts/analytics/checkin.test.ts` fails when the flag is on with no start day. Switching
  it off again is the first and third edit: the start day stays, so the check-in keeps its
  reads; switching it off for good also sets `NEVER_EMPTY_TO` to the last local day it was on
  (a test fails when the flag is off after a run with no last day).

Daily stats `llm:<event>` (counters as in "Abuse & cost defenses"; `CombineEvent` in
`server/ai/llm.ts`): `hedged` (the fallback call was started because the first call was still
unanswered after 5 s), `hedge_won` (that fallback call's response was the one used), `retried`
(the fallback call was started because the first call failed), `late` (the first answer took
more than 5 s), `corrected` (a corrective retry was sent; once per combine) and `fail:<kind>` =
`timeout` | `late_invalid` (an invalid answer came too late to correct) | `http_429` |
`http_5xx` | `conn` | `other`. A corrective retry is a question of its own, so `hedged`,
`hedge_won` and `retried` can each be counted twice for one combine. An ordinary fast answer
counts nothing: the denominator is the day's `budget.llm` counter, charged once per new-recipe
request before the model is asked and not again for a fallback call or a corrective retry. So
`hedged` and `retried` each count one more model call that `budget.llm` does not, a call to
the fallback model at about five times the price of a main call, and `corrected` one more, to
the model that answered the first question. The OpenAI budget pays for the fallback calls:
the day's image cap (see "Images") goes by `budget.llm`, `neh:reask` and, from UTC day
2026-12-16, five model calls for each `hedged` or `retried` call (`FALLBACK_CALL_WEIGHT`).
It does not count `corrected`. What holds `hedged` and `retried` is the daily ceiling above:
together at most 12,000 a UTC day (`FALLBACK_DAILY_MAX`), and a few dozen in flight. The
check-in's cost line gives all of these calls and what they add beside its total (see
"Analytics"). The names `hedged` and `hedge_won` are older than the fallback model: through
UTC day 2026-12-15 they counted the identical second call of that time, so the check-in reads
them as fallback calls from 2026-12-16 (`FALLBACK_FROM`). The stats `third` and `third_won`
exist for 2026-12-15 alone, and nothing writes them, or `uncached`, any more.

Why an answer was corrected (from the deploy that added the avoid-list draw, December 2026):
with each `llm:corrected`, one `llm:corrected:<kind>`, so the kinds add up to `corrected`
(`CorrectionKind` and `correctionKind` in `server/ai/common.ts`, read from the reason the
validator gave). Kinds: `subset_collision` (a result on the avoid list), `denied` (a name on
`NAME_DENY`, see "Names a teacher would object to"), `owned` (written by
no path today: only a second ask refuses an owned answer, and it counts nothing),
`ingredient` (an ingredient, an ingredient pluralized or a synonym), `ingredient_words`
(ingredient words glued together, or a word copied out of a long ingredient), `starter`,
`pattern` (counted, hype, number-word or trendy-suffix names), `name` (`checkName`: too long,
too many words, characters, repetition), `forbidden` (a forbidden candidate given as
notable), `not_json`, `empty`, `truncation` and `refusal` (the last three asked again as
they were) and `other`. An answer that broke several rules counts once, under the first kind
of that list, so an avoid-list collision is always `subset_collision`. Before that deploy no
stat or log line held the reason of an answer that was corrected and then accepted.

The avoid-list draw (above) adds, only for a call whose avoid list is not empty:
`llm:avoid:first:<arm>` (a first question was asked in that arm), `llm:avoid:corrected:<arm>`
(its answer got a corrective retry; a subset of `llm:corrected`) and `llm:avoid:fizzle:<arm>`
(the combine fizzled, a subset of `fizzle:*`), with `<arm>` = `control` | `treatment`. The
corrective-retry share of an arm is `llm:avoid:corrected:<arm>` / `llm:avoid:first:<arm>`.
A failed call counts its `first` and no fizzle.

### Boot (`bootGame`, `src/app/state/game.ts`)

- One run at a time (React StrictMode mounts twice). A failed attempt with code `network`,
  `timeout` or `server_error` (never a 4xx, `rate_limited` or `pow_required`) gets **one
  automatic retry** after a jittered 1.5-3 s, unless `navigator.onLine === false`; the boot pill
  stays up meanwhile. A new player whose second POST failed solves a new PoW on the retry.
- `bootstrap()` (`src/app/lib/api.ts`) records the attempt's phase (`bootstrap1` → `pow` →
  `bootstrap2` → `render`; `BootTrace`) for `load_failed`.
- When a ready tab becomes visible on a new local day, `refreshIfNewDay` posts a fresh bootstrap
  (no PoW, no legacy, no hint, so it can never create a player) and swaps in the new challenge,
  stats, history and feed with no overlay. It sends `refresh: true`: the server moves
  `last_seen_at` but counts no load (no `player_days` row), so a tab that is merely shown again
  is not a return day; the day counts from the next combine or reload. Without a session it is
  refused (401 `unauthorized`), never a PoW challenge. Any failure keeps what is on screen (the
  next combine still offers a reload), and the refresh is sent again the next time the tab is
  shown.
- Today's challenge is shown, not owned, so on a page load a failed read of it does not fail
  the bootstrap: the game opens with no challenge for that load. A refresh fails instead: its
  tab already shows a challenge, and an answer without one would take that away until a reload.
- The error screen's network copy points school networks at `/teachers`.

## Content pages and search (`src/shared/pages.ts`)

- **`PUBLIC_PAGES`** = `/`, `/how-to-play`, `/recipes`, `/daily`, `/about`, `/teachers`,
  `/privacy`: the one list of public, indexable URLs. The sitemap lists them and the `head-meta`
  e2e checks each one (own canonical, unique title/description, no cookie). A new page goes into
  this list.
- **Static pages.** `scripts/build-pages.ts` (`npx tsx scripts/build-pages.ts`; reads the DB only,
  never generates art or recipes; commit the output) writes `public/how-to-play.html`,
  `about.html`, `recipes.html` (real persisted recipes with existing art), `teachers.html`,
  `privacy.html`, `404.html` and `sitemap.xml`. Every page uses `renderPage` (one head with the
  first-touch `ia:acq` script, header and footer), works without JavaScript and never touches a
  session. Sitemap `<lastmod>`: a page keeps its date while its HTML is unchanged, else the build
  date; `/` uses `index.html`'s last commit; `/daily` has none (it changes every UTC midnight).
  `/teachers.html` and `/privacy.html` 301 to the clean paths; there is no catch-all, so anything
  else is a real 404.
- **`/` (`index.html`) and the web manifest.** The description (meta, Open Graph, Twitter) and
  the manifest's `description` are plain game wording with one plain disclosure ("New results
  are made with AI."), since December 2026: what a parent, a teacher or a school filter reads
  first is a crafting puzzle game, not an AI tool. The title, the app name and the content
  pages are unchanged. A description stays 50-160 characters (`head-meta` e2e).
- **`/daily`** (`daily.mts`, `GET`): today's three targets by UTC day, existing art only, CDN-cached
  until the next UTC midnight; never reveals another day.
- **`/teachers`** (wave 1): the classroom guide. Its QR code and Google Classroom button share
  `CLASSROOM_URL` (`/?utm_source=classroom&utm_medium=teacher`; `classroomShareUrl` is a plain
  link, so no Google script runs on the page), so classroom-link players land in
  `players.acq_utm_*`. It covers school networks and filters, points at "Report this element",
  and says what "Your school today" shows and that a lab key opens a lab on another computer.
- **`/privacy`** (wave 1) lists everything the game stores, the lab key and the day's network
  hash (`player_days.net`) included. It says that anyone who has the four words can open the
  lab, what "Your school today" shows and to whom, and that an element shown there can be
  reported like any other.
  **Update it with every new stored signal**, and set `PRIVACY_UPDATED` in
  `scripts/build-pages.ts` whenever its text changes.

## Sessions & identity

- Cookie `ia_session` = `base64url(JSON{p: playerId, v: sessionVersion, t: issuedAt}).hmacSha256`
  with `SESSION_SECRET`. `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=34560000` (400 days,
  refreshed on every bootstrap).
- No cookie → bootstrap answers `401 pow_required` with a signed PoW challenge
  (`salt = ts.bits.rand.hmac`, the bits signed with the rest: 12 or 16 at random while the
  proof-of-work draw runs, else `POW_BITS`, 16 by default; see "Abuse & cost defenses"). The
  client solves it at the challenge's `bits` in a Web Worker and retries; the server checks the
  work against the bits in the salt. Salts are single-use (counters) and expire after 10 minutes.
- **Legacy players**: the old app stored `localStorage['alchemy:userId'] = {"value":"alchemy:<uuid>"}`
  and the discovered list in `localStorage['elements']` (array of legacy element objects).
  The backfill pre-creates a player for every valid legacy user id. On first visit the client
  sends `legacy` in bootstrap; the server adopts that player (sets the cookie), then imports
  the element ids (mapped via `legacy_element_map`, capped at 20k, max 3 imports per player).
  Only a request whose legacy user id belongs to a backfilled player imports; without one (or
  with an unknown one) nothing is written and the response says `imported: 0`, so a fresh
  player cannot fill its library with caller-chosen elements.
  The client remembers `ia:legacyImported` and never deletes the legacy keys.
- **Adopt-once** (migration 0005): legacy user ids are not secret (the 2023 API returned every
  element's creator id), so a legacy player is adopted by the first browser only. With a user id
  the client sends `legacy.claim`, a random 32-hex token it keeps in `ia:legacyClaim` and writes
  *before* the request; the server stores `sha256(claim)` in `players.legacy_claim_hash` and sets
  `legacy_claimed_at` in one atomic UPDATE (`claimLegacyPlayer`). Only a request carrying the same
  token adopts that player again (a lost response, or the same browser after its cookie was
  cleared). A player that is already claimed, or already played v2 (`last_seen_at`), is never
  adopted by anyone else: that browser falls through to normal PoW player creation and only gets
  a copy of the inventory (no firsts, no challenge history); the response says
  `legacyImport.claimed`, and the app shows a notice pointing at transfer codes from the bound
  device. `adopt.ip` (10/h) only slows mass claiming.
- Imported rows are dated when the element was made (for a legacy player: no earlier than the
  player's `created_at`), starters added on adoption at `created_at`, never `now()`. Elements a
  purge quarantined (`review`) or cut off (`orphaned`) are imported too, hidden like every
  non-active element, so a purge restore or a revival brings them back; `legacy-filter` spam is
  skipped. `imported`/`skipped` count active elements only.
- Transfer codes = signed `{p, v}`; redeem switches this browser to that player.
  Bumping `session_version` revokes all cookies/codes for a player, but not a lab key (the
  "Lab keys" bullet below has the one statement that revokes both).
  Settings also shows the code as a QR deep link `/#transfer=<code>` (`src/app/lib/transferLink.ts`):
  a fragment, so the bearer code never reaches the server, logs or referrers. On startup `main.tsx`
  strips it from the URL (`history.replaceState`) before anything else runs; after bootstrap (onboarding
  suppressed on that load) a confirm dialog redeems it and reloads. Malformed codes get the invalid-code
  toast without a request; your own code gets "You're already playing as this player" (compared by
  issuing a fresh code, since bootstrap only exposes the public id).
- **Lab keys** (migration 0011, `server/game/labKey.ts`): four words a child can write on paper
  that open their lab on any computer. A key is 40 random bits (`crypto.randomInt`) in
  `players.lab_key`, shown as four words of `src/shared/labKeyWords.ts` (1,024 words, ten bits
  each).
  - `lab-key` (session required) returns the player's four words and creates the key on the
    first request; the unique index `players_lab_key_idx` makes a collision draw again.
  - `redeem-key` (no session needed, like `redeem`) switches the browser to that player the
    way a transfer code does (the same cookie and the same `switched_away_at` rule, see
    "Analytics") and stamps `players.lab_key_used_at`. A player who types their own key on a
    browser that is already that player at its current `session_version` opens nothing new:
    no stamp, so no reset delay, and no `labkey:redeemed`. A revoked cookie of the same player
    is treated as any other browser. Every failure is the same 400 "That lab key is not
    valid.", whatever was wrong, and the limit is charged before the words are read. A try
    that opens nothing counts `labkey:failed` (a rate-limited try does not): tries have no
    global limit, so this count is how a spread-out guessing run shows up.
  - `reset` answers 403 `forbidden` ("Reset is paused for a day after a lab key is used.") for
    24 hours after a key opened the player, so someone who read a classmate's key cannot wipe
    their lab that day. The owner cannot either. It is a one-day delay, not a lock: once the
    day is over, any browser the key opened can reset the lab.
  - A key is a bearer code: whoever types the words becomes that player, so a key and its words
    are never logged. A player cannot change it, and it is **not revoked by
    `session_version`**: after a bump alone, the same four words sign a browser back in at the
    new version. To take a key away and sign out every browser in one statement:
    `UPDATE players SET session_version = session_version + 1, lab_key = NULL WHERE id = ...`.
    That signs the owner out as well. Setting only `lab_key` to NULL takes the key away and
    leaves signed-in browsers as they are; the player's next `lab-key` request then makes a
    new key.
  - **The word list is frozen.** A key is stored as four positions in the list, so moving,
    removing or re-sorting a word changes keys children have already written down
    (`labKeyWords.test.ts` pins the list with a hash). A word that has to go is replaced in
    place, and the old word stays accepted for that position.
  - Client (`features/sheets/LabKey.tsx`): "Your lab key" in Stats and Settings shows the words
    only after a tap, with "Keep them to yourself: anyone who has these words can open your
    lab.", and keeps them in component state (never a toast, the URL, storage or GA). A closed
    sheet forgets them, and they hide when the page does (`pagehide`, or `visibilitychange` to
    hidden: another tab, Back, a closed lid). "Have a lab key?" on the welcome sheet and in
    Settings opens four boxes that complete from the word list (its own chunk, fetched when
    the boxes open), then the confirm dialog and reload a transfer link gets
    (`SwitchConfirm.tsx`). On the welcome sheet the link is in the title line from 640 px
    (the Sheet's `headerExtra`), so it is on screen the moment the welcome opens, and under
    "Start mixing" below that, where the title fills its line. Both are rendered and CSS hides
    one, so the welcome sheet holds two `lab-key-link` elements. On a touch screen the entry
    dialog sits at the top of the screen (`.lab-key-dialog` under `pointer: coarse`), clear of
    the on-screen keyboard. Focus goes to the words after Show, to the Show button after Hide,
    and back to the link when the entry dialog closes. On a computer that forgets its player
    the welcome sheet opens with a door in place of the link, and the key is offered as a Save
    card (see "Not saved").
  - **Apply migration 0011 before the deploy.** The code has no fallback: without the columns
    `lab-key`, `redeem-key` and `reset` answer 500 (nothing else reads them, so play itself is
    unaffected).

## Abuse & cost defenses

1. Netlify platform rate limits (per IP): `/api/combine` 300 a minute and `/api/image` 60 a
   minute; rejected requests never invoke a function. A classroom shares one address and peaks
   at about 150-180 combines a minute. The client reads a 429 without a JSON body as this rule
   and says "Lots of alchemists on your network. Try again in a few seconds.", with no
   countdown. `/api/sort` has no platform rule (the Starter plan's two are used), so its app
   limits below are the only gate.
2. App-level fixed-window limits (counters; the table is in `server/ratelimit.ts`): per player
   and per IP for bootstrap, player creation, combine, new recipes (LLM), images, reset,
   transfer, lab keys (`labkey.player` 30 an hour to show one; `labkey.redeem.ip` 150 tries an
   hour, since a class getting its labs back shares one address), sort (requests, plus items
   counted in Jev questions), reports, the school wall (`school.player` 60 an hour) and the
   Night Jar (`jar.player` 20 an hour, its two actions together). A request over a limit
   keeps its charge only on the rule it broke and the other counters are refunded, so a
   1-minute throttle never turns into an hour or day lock. 429 and 503 bodies name the rule
   (`limit`, e.g. `llm.player`); the client reports a 429 without a JSON body (the platform
   rule) as `platform`.
3. Global budgets, each per UTC day: `JEV_DAILY_CAP` (default 2,500,000 Jev questions ≈ $10-13;
   when it runs out only custom sort stops, everything else keeps working), `LLM_DAILY_CAP`
   (default 200,000 new recipes ≈ $20 at one call to the main model each; the busiest school
   day so far, 2026-12-02, made 57,492. It counts combinations, not model calls: one
   combination can make up to four, two of them to the fallback model at about five times the
   price, so a slow morning costs more, up to the fallback ceiling below; see "The model
   call")
   and `IMAGE_DAILY_CAP` (default 2,000 images ≈ $10.60). `IMAGE_DAILY_CAP` is the most a
   day's art can cost: 30 days cost at most 30 × the cap (≈ $318 at 2,000; about $260-280
   expected, as only school days reach it). It is **paced** through the day, and each player's
   first images of the day are let furthest ahead of that pace (see "Images"). Over budget →
   combine of *known* recipes still works; new recipes return `budget_exhausted`; images return
   `deferred`.
   **OpenAI spend is held at about `OPENAI_DAILY_USD`** (default $16.50 a UTC day, about what
   2026-12-02 cost: 57,492 model calls at about $0.0001 and 2,000 images at $0.0053). Model
   calls come first: they are the game itself, they grow with players, and nothing holds them
   back for this budget. Images get what is left, so a day's image cap is
   `clamp(floor((OPENAI_DAILY_USD − calls × 0.0001) / 0.0053), 500, IMAGE_DAILY_CAP)`, where
   `calls` is the most model calls of any of the 7 complete UTC days before it (`imageCapFor`
   in `server/ratelimit.ts`; see "Images"): 2,000 images up to 59,000 calls, 1,698 at 75,000,
   1,226 at 100,000, and the floor of 500 from about 138,500 calls, where a day can cost up to
   $2.65 more than the budget. A day's calls are its new recipes (`budget.llm`), its second
   asks (`neh:reask`) and, from UTC day 2026-12-16, its fallback calls for a late or failed
   call (`llm:hedged` + `llm:retried`) at five calls each (`FALLBACK_CALL_WEIGHT`), because
   one costs about five main calls. So the budget pays for the fallback: after a slow morning
   the image cap of the 7 days after it is lower by what those calls cost. Corrective retries
   are the model calls it does not count (one at most per combination). The limit is
   graceful: art thins out, tiles keep their emoji, and no combine is refused for it. It
   follows the days before, so a day busier than any of those 7 costs more than the budget
   that day and the cap is lower from the next.
   **Fallback calls have a ceiling of their own**: `FALLBACK_DAILY_MAX`, 12,000 a UTC day,
   about $6 at $0.0005 a call (a constant in `server/game/combine.ts`, not a setting; see "The
   model call"). It counts the calls to the fallback model that rescue a late or failed call
   (the daily stats `llm:hedged` + `llm:retried`), which `LLM_DAILY_CAP` does not count and
   `OPENAI_DAILY_USD` pays for, as above: a day at the ceiling with 70,000 model calls counts
   as 130,000 and leaves about 660 images a day, above the floor of 500. The ceiling was
   6,000 (about $3, outside the budget arithmetic) until the deploy of 2026-12-18 UTC: on
   12-17 a morning of slow model calls reached it at about 18:00 UTC and 655 combines then
   timed out ("The model call" has that day's numbers). It is checked only when such a call
   is about to start, by one read of the two counters. Past it nothing is refused: a slow or
   failed call waits for the main model alone. A read that fails, or takes more than 300 ms,
   allows the call, and the calls in flight when the ceiling is reached still go (a few
   dozen). So the most the model can cost in a day is two calls to the main model per
   combination (the first and the corrective retry: about $40 at `LLM_DAILY_CAP`) plus those
   12,000 fallback calls. Without the ceiling it could be ten to twelve times the $20 (two
   main and two fallback calls for every combination). Two things are outside the ceiling's
   count: a corrective retry that follows an answer of the fallback model goes to that model
   in place of the main one (at most one for each rescued combination), and a second ask of
   never empty-handed makes its own calls, a fallback call among them while the day is under
   the ceiling. The image cap counts neither that retry nor that fallback call.
   Budgets are charged only after the per-player/per-IP limits pass (and, for new players,
   after the PoW salt is spent), and a budget denial refunds every counter of that request
   (budgets and per-player/per-IP alike), so rejected requests never consume them. Budget rows
   are kept 90 days past their window, as spending history.
   Daily stats (counters `stat:<name>:<UTC day index>`, kept 90 days, `bumpStat`):
   `denied:<rule>` for every limit or budget denial, `fizzle:<reason>` (`fizzleKind` in
   `server/game/combine.ts`; `fizzle:denied` is a model answer on `NAME_DENY` whose corrective
   retry was denied too), `llm:<event>` and `llm:fail:<kind>` (see "The model call"),
   `art:<lane>:started` / `art:<lane>:deferred_<reason>`, the PoW funnel
   (`pow:issued:<browser|bot>`, `pow:redeemed:<browser|bot>`, and for browsers the same events
   again by difficulty, `pow:issued:<bits>` and `pow:redeemed:<bits>`, so a total over
   `pow:issued:*` counts each challenge twice; see the proof-of-work draw in 4 below),
   `feed:hidden` (see "Feed" under
   "Analytics"), `labkey:issued` / `labkey:redeemed` / `labkey:failed` (a key was created; a
   key opened a lab on a browser that was not already in it; a try that opened nothing),
   `school:shown` / `school:opened` (see "Your school today"), `save:flagged` (a new player
   was told that its network forgets; see "Not saved"), `jar:set` / `jar:refused` /
   `jar:opened` / `jar:short` (see "The Night Jar"), `keep:card` / `keep:ctrl_d` /
   `keep:offer` / `keep:installed` / `keep:kept` (see "Keep") and, only while never empty-handed is
   on, `neh:reask` / `neh:converted` / `neh:new` / `neh:kept` (see "The model call"). The
   PoW issue count finishes after the 401 is sent (`context.waitUntil`) and the redemption
   count runs in parallel with the player-budget charge, so neither adds a round trip.
4. PoW on player creation; per-IP creation limits; global daily player cap.
   **The proof-of-work draw** (`POW_DRAW` in `server/pow.ts`, `{ enabled: true, low: 12 }`, from
   the deploy before 2027-01-04): each new challenge asks for 12 bits or for `POW_BITS` (16), half
   and half at random (`crypto.randomInt`), by arrival rather than by a player digit. On school
   Chromebooks 16 bits took a mean of 1,956 ms (GA `pow_ms`, weeks 48-49) and 12 bits is a
   sixteenth of the work, so the test asks whether that wait loses new players. The bits are
   signed into the salt (`ts.bits.rand.hmac`) and `checkPowSolution` reads them from there: a
   salt whose signature does not cover its bits is `bad_signature`, and signed bits that are
   not one of the values handed out now (12 and `POW_BITS` while the draw runs, else only
   `POW_BITS`) are refused as `malformed`, which sends a fresh challenge. A salt from before
   the draw (`ts.rand.hmac`, no bits) is still accepted at `POW_BITS` for its 10 minutes. The
   client already solves at the challenge's `bits` and needed no change. The new player keeps
   the bits of the salt it spent in `players.pow_bits` (migration 0017; `createPlayer` falls
   back to its insert without the column on `undefined_column`, so apply 0017 before the
   deploy), and the daily stats `pow:issued:<bits>` and `pow:redeemed:<bits>` count browsers'
   challenges and solutions by difficulty (crawlers never solve and stay out). Activation and
   return can be compared by `pow_bits`, inside the arms of the other January tests. The rule
   (amended 2026-12-22, before the first counted day): after 15 school days from 01-04, read Tue
   01-26, 12 bits for everyone if the redeemed share at 12 minus that at 16 is 0 points or more
   and the 12-bit arm brings in no more duplicate records (by a query that has the bar, in the
   experiment register); otherwise 16 for everyone. The code changes after 02-12, because the
   wait is part of the Night Jar's frozen day 0; more duplicates or a complaint end the draw at
   once.
   The creation limits (`create.ip`, `create.ip.day`, `budget.players`) are the same for both.
   Asking for a challenge costs nothing, so a script can ask again until it draws 12 bits and
   solve only those: against such a client the gate is 12 bits while the draw runs. That is
   accepted: a coin fixed per network would put a whole class arriving together in one arm, and
   the creation limits above hold whatever the bits.
   The draw runs only while `low` is below `POW_BITS`: the E2E suite runs at `POW_BITS=8`,
   where every challenge is 8 bits as before. Off (`enabled: false`) every challenge asks for
   `POW_BITS` and only that is accepted, which is the behaviour before the draw; an in-flight
   12-bit salt then gets a fresh challenge.
5. Ingredient ownership is enforced, so automation must play legitimately to reach new recipes.
   Custom sort scores only the player's own active elements, with names read from the DB (the
   client sends ids), so it can't be used as a free scoring proxy.
6. Images are only generated for elements the player owns or today's challenge targets,
   for tiles actually on screen, with per-player hourly/daily caps (and a smaller daily cap on
   backlog art).
7. Input validation with zod; strict body-size caps; LLM output re-validated; ingredient
   names are passed as JSON-quoted data, never as instructions. Custom-sort prompts and group
   labels are cleaned (control/format characters, length) and passed to Jev only as JSON data
   fields; Jev answers with numbers, never text.
8. `AI_MODE=mock` is refused when `CONTEXT=production`.

## Images

`/api/image {id}`: if ready → path. Else, if eligible and within budget, claim a lease
(`UPDATE … SET image_status='pending', image_lease_until=now()+'45s', image_attempts=image_attempts+1
WHERE id=$1 AND (image_status IN ('none','failed') OR (image_status='pending' AND image_lease_until<now())) AND image_attempts<3`).
The winner calls the image model, stores `el/<id>/<key>.webp` in Blobs, and marks `ready`.
Others get `pending` with a retry hint. `moderation_blocked` → one retry without the name (the
element's hint, or for hint-less legacy rows a generic "a stylized <name>, the everyday thing …"
phrase); a second refusal → `blocked` permanently.
The client shows the procedural placeholder (emoji on a name-hashed gradient) until art is ready, then
fades it in. Tiles use `/.netlify/images?url=<img>&w=192&h=192&fit=contain` and fall back to the raw path.

**Lanes and pacing** (`server/game/images.ts`; `imageBudget` in `server/ratelimit.ts`). Before
the lease, a request is put in a lane: **fresh** if this player discovered the element in the last
20 minutes (`discoveries.discovered_at`, so a client can't jump the queue) or it is a challenge
target that is "today" somewhere; **backlog** otherwise. Both lanes charge the one `budget.image`
counter (UTC day), each against an allowance that grows through the day. With `cap` = the day's
image cap (below; `IMAGE_DAILY_CAP` unless model calls leave less) and `share` = the
cumulative weekday share of world-first discoveries by UTC hour (GA 2026-11-16..20: 28% by
12:00, 91% by 21:00), linear within the hour:

- fresh: `cap × (share + lead × (1 − share))` with
  `lead = max(0, 0.45 − 0.09 × had)`, where `had` is the number of images this player has
  already had started this UTC day: 0.45 for their first image, then 0.36, 0.27, 0.18, 0.09, and
  0 from the sixth on, which is the plain pace line `cap × share`. The lead tapers
  to nothing as the day's traffic completes, so the cap lasts to 24:00 UTC (a constant lead
  would spend it early and leave 1-4 pm Pacific without new art);
- backlog: `cap × max(0, share − 0.05)`, whatever the player has had.

A count passes while it is at most its line rounded up to a whole image, never above the cap
(`grantableAt` in `server/ratelimit.ts`). Counts are whole and a line stays below the cap until
the day ends, so checked against the line itself the last image of the cap could never be
granted: images used read 1,780 of a cap of 1,781 every day. The retry hint of a pace denial is
worked out from the line itself, so it is never early and can be up to one image of pace late.

**The day's cap** (`imageCapFor` and `imageCapToday` in `server/ratelimit.ts`). Model calls and
images share one OpenAI budget, `OPENAI_DAILY_USD` ($16.50 a UTC day). Model calls are always
paid first and images get what is left:

    cap = clamp(floor((OPENAI_DAILY_USD − calls × LLM_CALL_USD) / IMAGE_USD), IMAGE_DAILY_FLOOR, IMAGE_DAILY_CAP)

with `LLM_CALL_USD` 0.0001, `IMAGE_USD` 0.0053 and `IMAGE_DAILY_FLOOR` 500 (constants in
`server/env.ts`, which the check-in shares). `calls` is the largest daily model-call count of
the 7 complete UTC days before the day. A day's count is the sum of:

- its `budget.llm` counter, one for each new recipe asked of the model;
- its `neh:reask` stat (a second ask is a model call that `budget.llm` does not count);
- for a UTC day from 2026-12-16 (`FALLBACK_COUNTED_FROM`, the first full day of the fallback
  model), `FALLBACK_CALL_WEIGHT` (5) times its fallback calls for a late or failed call, the
  daily stats `llm:hedged` + `llm:retried`. A fallback call costs about $0.0005, five times
  a main call, and the formula prices every call at `LLM_CALL_USD`. On earlier days the two
  stats counted identical calls to the main model, which the count never held: those days
  stay as they were.

So fallback calls are model calls that the budget pays for: after a slow morning the image
cap of the 7 days after it is lower by what the fallback cost, and spend stays on the line
of $16.50 a day. The budget counts them since the deploy of 2026-12-18 UTC (the cap of that
day is the first with them, for 12-16 and 12-17). Before it nothing added them to
`calls`, and a ceiling of 6,000 a day held them to about $3 beside the budget. Then, on Thu
2026-12-17, the main model was slow all morning: of 57,932 first asks 8,262 had their first
answer later than 5 s, the fallback call started 6,000 times and won 4,994 of them (83%),
the ceiling was reached at about 18:00 UTC and 655 combines then timed out. The fallback
worked: its ceiling was too low for such a day, and its $3 was spent outside this
arithmetic. So the ceiling is 12,000 now (`FALLBACK_DAILY_MAX`, the daily ceiling in "The
model call"), about $6 on the worst day, and that money is inside the budget: 12,000
fallback calls on a day of 70,000 calls count as 130,000 and leave about 660 images a day,
above the floor. 12-17 itself counts as 98,053 calls (57,932 new recipes, 10,121 second asks
and 5 times 6,000 fallback calls), which leaves 1,263 images a day from 12-18; by its new
recipes and second asks alone 12-18 would have had 1,768, after the 71,295 calls of 12-11.
An ordinary school day has far fewer fallback calls: on the school days of 2026-12-08..14
1.0% of calls were answered after 5 s, which is where the fallback call starts; on
2026-12-15, a slow day, 7.6% of the calls up to 18:30 UTC were (2,620 of 34,444).

The budget still does not count three kinds of model call: a corrective retry
(`llm:corrected`, one at most per combination), the fallback call of a second ask (no stat
counts it), and the hedges of the days before the fallback model (over 2026-12-08..14 there
were 17,632 of those identical calls, about $1.76 beside the $37.57 of the 375,693 calls
that were counted). The check-in's cost line gives the extra calls and what they add, and
its fallback line marks a day that reached the ceiling (see "Analytics"). So, by the counted
calls, the cap is
2,000 up to 59,000 calls (the busiest day so far, 2026-12-02, had 57,492: nothing changed when
this shipped), 1,698 at 75,000, 1,226 at 100,000, and the floor of 500 from about 138,500. The
floor keeps every player's first image possible, at up to 500 × $0.0053 = $2.65 a day over
the budget, and never lifts a cap above `IMAGE_DAILY_CAP`. Complete earlier days keep the cap
constant through a UTC day (the lines above and their retry hints need a fixed cap), and the
7-day maximum keeps a quiet weekend from raising Monday's cap. The price of looking back is
one day's lag: a day with more model calls than any of the 7 before it costs more than the
budget that day (75,000 calls after a busiest day of 57,492: $7.50 + $10.60 = $18.10), and
the cap is lower from the next day. Model calls themselves are never limited by this budget:
above 165,000 a day they alone cost more than $16.50, and `LLM_DAILY_CAP` stays their only
stop.
`/api/image` gets the cap just before it charges. One statement reads the counter rows of
those 7 days (`SELECT key, count … WHERE key = ANY($1)`): the `budget.llm` and `neh:reask`
rows of each, and the `llm:hedged` and `llm:retried` rows of each day from 2026-12-16, so
28 keys at most. The answer is kept in memory for the rest of
the UTC day, so a warm function instance reads once a day and other requests pay no round
trip. A failed read never fails the request: it logs a warning and uses the instance's last
answer, or `IMAGE_DAILY_CAP` when it has none, and the next request reads again. The cap is
the `limit` of the paced budget, so the lines scale with it, a request over a line is deferred
with reason `pace`, and one past the cap with reason `budget` until 24:00 UTC.

`had` is the player's `image.player.day` count before the request (that rule counts generations
started in either lane, since a denial refunds it; no row is 0). `/api/image` reads it as a
scalar subquery in the statement that loads the element, so it costs no round trip. Two requests
of one player in flight together can read the same count (a tab sends at most two at a time).

So the first images of every player's day go first, a player's later images wait for the pace
line, and backlog art only spends while spending is behind it: the day's art lasts through US
school hours (an unpaced 2,000 ran out around 12:00 UTC on weekdays). The lead is graded because
school-day demand is about three times the cap (about 6,000 discoveries needing art on
2026-12-02) and one 10% lead for everyone was first come, first served: that day 31 heavy
players took 48% of the images and 19% of the players who met an unpainted tile got none. A
replay of the discoveries of three school days (11-30 to 12-02) under the graded lead used the
same 2,000 images, gave every player who met an unpainted tile some art (82% on 12-02 with the
old lead, in the same replay) and painted all of every player's first three finds (39%); at 2.5
times that demand every player still got some. The caps below are unchanged.
Per player: `image.player.hour` 30 and `image.player.day` 60 (generations started), plus `image.backlog.player.day` 20 on backlog art;
per IP: `image.ip.hour` 300 and `image.ip.day` 1,500. Any denial gives the lease and the attempt
back and answers `{state: "deferred", retryAfterMs, limited: true, lane, reason}` (`pace` |
`budget` | `player` | `ip`); for a pace denial `retryAfterMs` is the time until the allowance
(for fresh art, the line of that player's `had`) reaches the count (at least a minute), otherwise the window end, capped at 15 minutes in the
backlog lane (clients from before the lanes paused their whole art queue for that hint). A failed
generation that can be retried answers `{state: "pending", retryAfterMs}`, like a held lease.

The client (`src/app/lib/images.ts`) never waits out a window. A deferred element keeps its emoji
and rests: backlog art is asked for again only when a tile showing it next comes into view after
max(`retryAfterMs`, 10 min), or on the next page load, never from a timer. An over-pace budget
then costs one request per tile view, the art it can't pay for today is spread over the
following hours and days, and players who scroll through thousands of tiles meet a soft, visual
limit instead of an error. After any limited deferral, backlog requests wait `retryAfterMs`
clamped to 2-15 minutes, so a library scroll can't fire a burst of doomed requests. Fresh art
(discoveries of the last 20 minutes, from `noteFresh` or the library's `discoveredAt`, so a
reload keeps them fresh; today's targets) goes to the front of the queue, skips the backlog
hold, and is retried on a timer after max(`retryAfterMs`, 2 min) while on screen, up to 3 deferrals, then rests like backlog. A
limited deferral in the fresh lane, or a `budget` or `ip` one in either lane, holds every art
request for `retryAfterMs` (at most 30 minutes), since the server would refuse the player's
other new elements and today's targets too until then: the budget counter and their
`image.player.day` count only grow (2026-12-03, before this hold, had 12,335 deferred image calls
against 1,999 started). Polls after a `pending` reply (someone is painting it) skip that hold,
as the server answers them without charging a limit. A backlog `player` deferral holds only the
backlog, as it can be `image.backlog.player.day` alone. An HTTP
429 pauses the whole queue for at least 10 s; 300 deferred replies end art requests for the
session. A share card asks for missing art with fresh priority and waits up to 10 s (3 s when
the share sheet will open, since `navigator.share` needs the tap's transient activation, which
lasts about 5 s) before drawing the placeholder, and draws it at once when the art can't come in
time: a deferral, a settled element, a queue pause or a fresh hold ends the wait (not for a
card whose request is in flight or whose art is being painted), and after a `budget`, `player`, `ip` or given-up deferral it
does not ask again until that hint has passed.

`elements.image_ready_at` (migration `0008_art_limits.sql`) stamps when art became ready, so art
latency is `image_ready_at − created_at` (world-firsts) or `− discoveries.discovered_at`.
**Apply migration 0008 before deploying the code that writes it** (the endpoint falls back to
an update without the column, so a late migration loses timestamps, never art).

Changing `IMAGE_DAILY_CAP`, or `OPENAI_DAILY_USD` while it sets the day's cap, moves the day's
allowance line at once: raising it frees art immediately; lowering it can leave spending above
the new line, which defers art until the line catches up or the UTC day ends. A cap that model
calls lower takes effect at 00:00 UTC, when the day's count starts from zero.

## Legacy migration (idempotent)

`npm run db:migrate && npm run db:backfill && npm run db:challenges && npm run db:enrich`

- Reads legacy tables read-only (`AS OF SYSTEM TIME follower_read_timestamp()`), keyset-paged.
- Elements: apply `checkName` (+ protection for challenge targets and their shortest paths)
  → active or quarantined; whitespace twins alias to the active row, which takes its date and
  first-discovery credit from the group's earliest spelling (an anonymous earliest spelling: no
  credit). Every legacy id lands in `legacy_element_map`. Legacy image URLs are ignored (all art
  is regenerated lazily).
- Recipes: ingredient list parsed from the legacy recipe `name` (authoritative, multiset),
  mapped through the element map, re-sorted numerically. Collisions: protected first, then
  oldest legacy id. Recipes referencing purged elements are dropped.
- Players: one per valid legacy user id (`^alchemy:<uuid v4 shape>$`), `legacy_user_id` set,
  `created_at` = the earlier of their credits row and their first element (only ever lowered on a
  re-run). Starters + elements they discovered first are seeded into their library.
- `npm run db:repair-legacy` (`scripts/repair-legacy.ts`; dry run unless `--run`) brings rows
  written before those fixes to the same state (player and twin dates, twin credit where it still
  equals what the backfill wrote, starter/import dates, one image retry); a re-run is a no-op.
- Challenge completions: OR-merged per (user, day), only rows with a completion.
- Challenges: legacy days before the cutover copied as-is. `db:challenges` then fills the
  generated days; it refuses on a schema with fewer than 100 recent players (see "Daily challenge
  generator"), so a local world gets its challenges from `scripts/seed-e2e.ts`.
- Emails, credits, and visit-only rows are not migrated.

## Daily challenge generator (`npm run db:challenges`, `scripts/generate-challenges.ts`)

The days from the cutover are stored through 2031 and need no routine run. Generator `pred-v6`
(`scripts/lib/challenges.ts`, pure) picks a day's three targets like this:

- **Score.** Candidates are ordered per tier by `sigmoid(a + b·ln reach + c·ln steps)`
  (`scripts/lib/challengeModel.ts`). Reach (`scripts/lib/reach.ts`) is the share of v2 players
  created in the last 28 days who made the element on their own, outside the days it was a
  target. The coefficients are frozen and the score is **not a calibrated prediction** of
  completion: it only ranks candidates and cuts the bands.
- **Bands** (`BANDS`). Per day type (`school` Tuesday-Friday, `mon`, `off` for weekends, US
  holidays and school breaks) every tier has a score range and a steps range; a pool under its
  minimum size widens its lower score bound down to a floor. Pools are disjoint in tier order.
- **Hard constraints** (C1-C12 in the header of `scripts/lib/challenges.ts`). A target is
  active, solvable over 2-ingredient recipes, recognizable, school-safe by name, emoji and
  route (`scripts/lib/schoolSafety.ts`, including `CHALLENGE_DENY`; it re-exports the name and
  emoji checks from `src/shared/schoolSafety.ts`, which the server also uses), in season, has art ready
  and has no spelling-twin or near-name trap. A day's steps rise from easy to hard to expert, no
  target repeats within 120 days, and no emoji or name word is shared with a day within ±6.
  Inside those rules the pick is a weighted draw on a per-element hash, so it is a
  deterministic function of the snapshot and the code.
- **Plan / apply** (how a stored day changes). A dry run
  (`npm run db:challenges -- --dry-run --only=<days> --plan-out=plan.json`) reads one read-only
  snapshot, picks and saves a plan; `-- --apply-plan=plan.json --reason=<code>` re-validates the
  plan's targets and writes exactly those rows in one transaction. `--replace-generated` does
  both in one go, and with no flags only missing days are inserted. A write refuses a day that
  is frozen (it freezes at D-2 10:00 UTC, a day before its first player), a day with a
  completion, and a row that changed since the plan; legacy rows are never touched. Planning
  refuses when the reach cohort is under 100 players.
- **Check** (`npm run db:check-challenges`, read-only). It lists broken days (a target that is
  inactive, unreachable, unsafe or on an unsafe route, art-blocked, denied, a twin trap, not
  recognizable or out of season) and warnings, which are never re-picked. One warning is
  `steps-raised`: the target now needs more steps than the row stores, and the stored number is
  what players see (a purge can do that). `npm run db:check-challenges -- --fix`
  re-picks the whole row of every broken day after the frozen window. Run it only after a purge
  or a `CHALLENGE_DENY` edit.

## Element purge (`npm run db:purge`, `scripts/purge-elements.ts`)

Soft delete of junk names the 2023-2025 model produced ("Doublepanoramajungle"), decided by
two review passes of small models and never by the script itself:

1. `export --out <dir>` writes `batch-NNN.jsonl` (`{id, name, depth, made_from}`, every active
   non-starter outside the never-purge set) and `manifest.json`.
2. Reviewers run `stage --pass review --batch <n> --file <verdicts.json> --manifest <dir>/manifest.json`
   (`[{"id":"…","verdict":"purge"|"keep","reason":"…"}]`, all-or-nothing, idempotent) into
   `purge_review`; a second `verify` pass (`export --pass verify`) re-judges the review's purges.
3. `plan` (read-only) = review purge AND verify purge, minus the never-purge set (starters, every
   challenge target, the shortest derivations of the targets of every day in the frozen
   window ("today" somewhere, or the day after), protected recipes' elements), plus the cascade: active elements that were reachable
   from the starters and are not any more become `orphaned` (already-unreachable ones are left
   alone; never-purge ones are kept and reported). `--no-cascade` keeps those survivors active but
   unreachable instead (used for the first production run: most "orphans" were real names that
   only junk happened to lead to). Recipes whose result is removed are quarantined
   unless protected (the next combine heals them); recipes using a removed element are quarantined.
4. `apply --plan` re-validates, quarantines in batched transactions (run id `purge-YYYYMMDD-HHMMSS`
   in `elements/recipes.purge_run`, summary in meta `purge:<id>`), recomputes depth/steps, and
   re-picks the generated days after the frozen window (`liveWindow().frozenThrough`, taken 2 h
   ahead) that the purge breaks, in `db:check-challenges`' sense of broken, with the generator's
   pools and picker. A purge also raises steps: afterwards run `npm run db:depth -- --run` and
   `npm run db:check-challenges -- --fix`, which lists the days whose stored steps
   are now too low as `steps-raised`.
   `restore --run <id>` reverses a run (re-picked days stay).

Combine reactivates an `orphaned` element when the model names it again; any other quarantined
name still fizzles.

## Names a teacher would object to (`NAME_DENY`, `src/shared/schoolSafety.ts`)

The word lists of `schoolSafety` decide what the feed, the school wall, the Night Jar and the
challenge targets show to players who did not make an element; they over-catch on purpose (War,
Apocalypse, Zombie, Wine are ordinary content and stay playable) and they under-catch exact
names: Auschwitz, Concentration Camp, Gas Chamber and Third Reich, made by the model in
November 2026, passed them. `NAME_DENY` is the other tool: a short list of exact full names
(about 40, read by hand from what players held on production in December 2026; compared by
`foldKey(nameKey(name))`, so case, hyphens and apostrophes do not matter, and a name with a
leading "the" or a plural "s" or "es" is read as the name: "The Holocaust", "Nazis",
"Hostages") that no child is ever given and no lab shows. It is never built from a pattern or a
category: each entry is a decision about one name, and "Murder Mystery" or "Holocaust Museum"
are other names. "Weed" is not on it: on production it is a garden weed (🌿, Earth +
Dandelion, an ingredient of Seaweed and Garden), and Cannabis Oil covers the drug. One
predicate, `isNameDenied`, is used everywhere:

- **New answers.** `validateProposal` (`server/ai/common.ts`) refuses a denied name with the
  reason `NAME_DENIED`, so the model's corrective retry asks for another result; a retry that is
  denied too fizzles as any invalid answer does, counted as `fizzle:denied`.
- **Known recipes.** A recipe whose result is denied is not served (`usable` in
  `server/game/combine.ts`): it is re-rolled like a recipe whose result was quarantined (the heal
  in "Data model": one model call, inside the usual limits and budget, then the recipe row makes
  the new answer). A protected recipe is never re-rolled: the three that make a denied name (old
  challenge days) make nothing (`fizzle:protected_unusable`, logged with `console.info`, not as
  an error).
- **What players hold.** `library` (`server/game/players.ts`, the library of bootstrap and of a
  refresh) leaves denied elements out, so the tile disappears at the next load; combine treats
  one as not owned (`ownedIngredients`: a tab opened before the list changed gets "You don't
  have one of those yet"), custom sort never scores one (`scorable`), and `/api/image` answers
  404 for one. Share cards and element details are drawn from the library, so they follow.
- **What other players see.** `schoolSafety` fails a denied name (`denied: true`, no category),
  so the fresh feed, the school wall, what a jar gives (`giveable`) and challenge candidates and
  checks (`hardFailures` code `unsafe`, detail `NAME_DENY`) leave it out. A growing jar whose
  element is denied shows the same neutral stand-in as a quarantined one (`plantedDTO`). The
  challenge history (`challengeStats`, `historyName`) shows a denied past target as an empty
  name, as it shows one that no longer exists (Seduction on 2024-04-03 and Poison Gas on
  2025-06-09).

Nothing is written or deleted: elements, discoveries and recipe rows stay as they are (only a
re-rolled recipe changes its result, as a healed one does). Take a name off the list and every
tile with it comes back at the next load. Counts (`stats.mine`, firsts, the world's known
count) are not adjusted. The list with the holders of each name when it was made is in
`.analytics/2026-12-18/review/work-build/deny-list.tsv` (not in git). To read how many active
players still hold a listed name (the check-in signal is "0 on 01-04" for newly made ones):

```sql
SELECT e.name, count(*) AS holders
  FROM alchemy.discoveries d
  JOIN alchemy.elements e ON e.id = d.element_id
  JOIN alchemy.players p ON p.id = d.player_id
 WHERE lower(e.name) IN (/* NAME_DENY, lowercase */) AND p.last_seen_at > now() - INTERVAL '14 days'
 GROUP BY e.name ORDER BY holders DESC;
```

Holders are expected to stay (the rows are kept); what should be 0 is new rows:
`d.discovered_at` after the deploy.

## Custom sort ("Sort by anything")

The library can be ordered by the player's own words: **rank** (`{kind: "rank", prompt}`,
e.g. "spookiest") or **groups** (`{kind: "groups", groups}`, 2–8 labels plus an implicit Other).

- **Server.** `POST /api/sort {spec, ids?}` (`server/game/sort.ts`) charges the request limits
  (alongside the session lookup) and only then loads the player's owned, active elements (all of
  them, newest first, capped at `SORT_MAX_ELEMENTS` = 25,000; or just `ids`, unowned ones dropped
  silently): the whole-library read scans every discovery, and `/api/sort` has no platform rule,
  so a rejected request must not start it. It then charges the item limits and `BUDGETS.jev` by
  cost = elements × questions (rank 1, groups 2), and scores them in one response.
- **Questions** (`server/ai/jev.ts`, rubric `SORT_RUBRIC` = `r2`). Rank: one `score` question per
  element over 5 generic levels, in requests whose `state` names the player's goal and says to
  read each name as the real thing it names (without it, "oldest" put Earth and Fire first and
  "heaviest"/"smallest" ranked by association). Groups: a `choice` over the groups (options
  rotated per element against first-option bias) plus a last, never-rotated "None of these
  groups" option, and a companion `noul` ("clearly belongs in one of these groups?"). When Jev
  picks None (about 45% of elements) `g` is the most likely real group; the fit is
  `n = noul × (1 − P(None))`, so weak fits sink inside their group and fall to Other below
  `SORT_FIT_THRESHOLD` (500). Rank scores at or above `SORT_MATCH_THRESHOLD` (600) are
  "Matches". Requests pack ≤ 400 questions / ~40k estimated tokens, 8 run at a time, transient
  errors are retried once (honouring `retry-after`), a chunk is split on `max_tokens_exceeded`,
  and what couldn't be scored comes back in `retry`. The response is parallel integer arrays
  (`ids`, `s` 0..1000, and for groups `g` and `n` 0..1000). Model pinned (`SORT_MODEL`); any
  change to a question string, the levels or the parse bumps `SORT_RUBRIC` (client score mirrors
  are keyed by it) and should be re-measured first with `npm run eval:sort` (tune split, then
  holdout once). The key, prompt and group text are never logged.
- **Piggyback.** With an active custom sort, `/api/combine` carries `sort`; a result that is new
  for the player is scored alongside the challenge check (`scoreDiscovery`, capped at 800 ms,
  never fails the combine) and returned as `sortScore`, so a discovery usually costs no extra
  call. It charges `BUDGETS.jev` first and calls Jev only once that passes, with what is left of
  the 800 ms, so `JEV_DAILY_CAP` bounds piggyback spend too.
- **Client engine** (`src/app/state/customSort.ts`, pure helpers in `lib/customSort.ts` and the
  ordering in `lib/librarySort.ts`). `reconcile()` is the only scheduler: on owned/status/sort
  changes it starts one full run when little is known, or queues the missing ids for a batched
  `{ids}` request (2.5 s debounce, 8 s cap, at once at 100 ids; one in flight). Failures never
  clear the order on screen; rate limits and the budget wait out their `until` (with more than
  30 s left, queued ids sort as unscored rather than pulsing as pending until the last 30 s).
  Reverse, Other, the Matches/group buckets and pins are display options that never call the
  server. Scores are cached per spec (LRU of 4) and keyed by player; a player switch or library
  reset drops every cache and aborts everything in flight. A spec counts as cached only when its
  entry is complete (a whole-library run, or the session mirror of one): piggybacked or batched
  scores alone never skip the full run. Picking ✦ in the sort select for a spec that isn't
  cached waits 400 ms (and for as long as the sheet is open) before any request, so arrowing
  through a native select costs nothing; responses for an older generation, key or player are
  dropped on arrival.
- **Storage.** `ia:customSort` (localStorage, ~1 KB: spec, view, 5 recents, previous sort,
  seen) and `ia:customSortScores` (sessionStorage: the active spec's scores tagged with player,
  key and rubric, plus the owned ids the server ruled out and the truncated flag, so a reload in
  the same tab re-sorts with no request, even for a library over 25,000). Nothing in the DB.

## Your school today (`server/game/school.ts`)

Players on a school network get a chip in the top bar with how many alchemists are mixing there
today, and a sheet with what they discovered. Counts and elements only: no player is ever named
or ranked, there is no chat, and nothing is shown below five players.

- **The rule.** A network is the keyed hash of the client address (`ipHash`, the same value as
  `players.created_ip_hash`). It counts as a school on a player's local day when the day is
  Monday to Friday and at least 5 players who combined on it that day were created on
  Chromebooks (`acq_ua_class = 'chromeos'`), or at least 5 on Apple devices (`'mac'`, which is
  how school iPads appear). A mixed 3 + 3 is not a school. Bots and players flagged as
  throwaways (`switched_away_at`, see "Analytics") are not counted, and players created before
  migration 0007 have no device class, so they never count toward the five. The floor counts
  player records, not children or devices: a browser that has lost its cookie (a Chromebook
  that wipes it at sign-out, a guest or private window) is a new player, so one device can add
  several in a day. Over three weeks of data (2026-11), network-days with five or more
  combining players were 0-2% weekend days and 96% Chromebooks or Apple devices, and no home
  or phone network qualified. That is an observation, not a guarantee: five player records of
  one device type on a home network on a weekday pass the rule. A network is not always one
  school (a district gateway can hold several), and the device is the one the player was
  created on. `SCHOOL_TODAY.enabled` (on) is the only switch.
- **`player_days.net`** (migration 0012): the network of the player's latest load or combine of
  that local day, written by the upsert that already counts it (`activitySql`, no extra
  statement). It is written only on days that can be a school day (`netForDay`: Monday to
  Friday, never a weekend), which includes weekday play at home. It is needed only while that
  day can still be "today" somewhere, so `sweepOldNets` sets it back to NULL on rows more than
  two days behind the UTC date: about 1 in 50 page loads and wall requests runs it, after the
  response, on up to 500 rows, whether or not the feature is on. Before that, the same sweep
  writes the place ledger's counts of the days that are over (see "The place ledger"). Retention is therefore about
  two days and depends on traffic (the privacy page says "for a few days"). The hash is never
  logged and never sent to a client. The partial index
  `player_days_day_net_idx (day, net) WHERE net IS NOT NULL` serves the count, the wall and
  the sweep.
- **Bootstrap** carries `school: {players}` only when the rule holds for the request's network,
  also for a player who has not combined yet and on the silent refresh. It costs one small
  indexed count per (day, network), cached 60 s per function instance and shared by concurrent
  callers. A failed lookup only hides the chip.
- **The wall.** `POST /api/player {action: "school", clientDate}`: session required,
  `school.player` 60 an hour, and the rule is checked again (404 `not_found`, "This network is
  not a school lab today.", when it does not hold). It answers `{players, discoveries, firsts,
  elements}`: the players who combined there today; the elements they added by combining
  today, each player's count summed ("today" starts at the player's `player_days.first_at`);
  the world-firsts among them; and up to 36 distinct elements, newest first by when the school
  first found them, each with the requester's `owned` mark. Only elements whose name passes
  `isSchoolSafe` and whose emoji passes `emojiSafety` (`src/shared/schoolSafety.ts`;
  `EMOJI_DENY` is tobacco, alcohol, coffin and headstone) are shown: the emoji is the tile's
  picture until its art is painted. Descriptions and art are not filtered, and art need not be
  ready. Two statements in parallel read the libraries of at most 200 players (`discoveries`
  has no index by time), cached 60 s per (day, network) per instance; only the `owned` marks
  are read per request. A cached count that fails the rule is counted once more before the
  answer is 404: the player asking has the chip, so some instance has already counted a
  school, this instance's count can be up to a minute old, and the client drops the chip on a
  404. Requests that arrive together share that one new count. It is an action of
  `/api/player`, not a function of its own, because of the two platform rate rules and the
  function-call allowance: each sheet open is one call, and the client reuses an answer for
  30 s.
- **Client.** `game.school` (`src/app/state/game.ts`) drives the chip (`TopBar.tsx`): the icon,
  the count and, from 768 px, the words "at school" ("14 at school"). Its accessible name, "14 at
  school today", holds that visible text (WCAG 2.5.3), and its tooltip says "14 alchemists are
  mixing at your school today". Between 600 and 768 px the wordmark is back and the bar is
  full, so the chip is the icon and the count. Below 600 px the wordmark gives way to the logo
  mark while the chip shows, and below 400 px the chip is its icon alone, so a two-digit streak
  and a four-figure library fit beside it at 360 px (`styles/school.css`; the count stays in
  the accessible name and in the sheet). `SchoolSheet.tsx` shows the count line and the grid,
  elements the player lacks first and a check on the ones they have. A tile draws the
  catalog's copy of its element when there is one, so art painted after the wall loaded shows.
  Tapping a tile closes the sheet and opens the normal details, which offer "Report this
  element" for an element the player lacks too (see `POST /api/report`). A 404 turns the sheet
  "quiet" and removes the chip. The chip's count is from page load and moves only when the
  sheet is opened.
- **Counting.** Daily stats `school:shown` (a real page load, not a refresh, whose answer
  carried `school`) and `school:opened` (a wall request that passed the rule); GA event
  `school` (see "Analytics").
- **Apply migration 0012 before the deploy.** Without the column the upsert falls back to its
  pre-0012 statement (the instance then leaves `net` out for a minute, so combines do not each
  pay for a failed statement) and the lookup answers "not a school": a late migration only
  hides the feature and never loses loads, players or combines.
- **Tests.** No real network passes the rule in a test run, so `SCHOOL_MIN_FLEET` (see
  "Environment") replaces it there. It fails closed: `env.schoolTestFleet` honours it only
  when `DB_SCHEMA` is exactly `alchemy_e2e`, so it does nothing on the production schema even
  if it is set in the site environment. The `CONTEXT=production` check stays as a second
  line; alone it was not enough, because Netlify does not document `CONTEXT` as available to
  functions at runtime.

## The place ledger (`server/game/places.ts`)

A network is not a school: one school can sit behind several networks, and a district's
schools behind many. The ledger keeps, after `player_days.net` is cleared, which networks were
joined that day by the same players, so the check-in can group networks into places and see a
district, a new place or a place that went silent (I-28 of the 2026-12-18 review). Counts and
keyed hashes only, and nothing a player sees. A pair with `n` = 1 is not anonymous, though:
joined to `players.created_ip_hash` and `player_days`, it names the one player created on that
network who played that day, and so tells that player's network of the day, which `school.ts`
clears after two days. So pairs are kept only as long as the check-in reads them (9 days,
`EDGE_KEEP_DAYS`), a network's `last_at` is kept only where two or more combined, and the
privacy page says this in plain words.

- **What is written.** For each local day that is over everywhere (12:00 UTC the next day),
  Monday to Friday, two `INSERT ... SELECT` statements over that day's combining players with
  a network (the `(day, net)` index, at most 20,000 rows, bots and throwaways left out):
  - `place_edges (day, net_a, net_b, n)`: the network the player was created on
    (`players.created_ip_hash`) and the day's network, when they differ, smaller hash first,
    with how many players joined them. A day row holds one network, so that is the only pair
    a player can give. Only *glue* players make a pair: created on a Chromebook or an Apple
    device (`acq_ua_class` `'chromeos'` or `'mac'`, the devices of the school rule), with
    their last event of the day (`player_days.last_at`) between 12:00 and 22:00 UTC (US school
    hours, `SCHOOL_HOURS_UTC`). Home and phone networks seldom pass both.
  - `place_nets (day, net, mixing, new, school_dev, last_at)`: every network on either side of
    a glue player that day that had players combining on it, with how many (`mixing`, any
    device and hour), how many of those had no earlier day of play (`new`), how many were glue
    players (`school_dev`) and the latest event among them (`last_at`, for "stopped early";
    NULL where only one player combined, so no one child's last event is kept).
  Measured read-only on 2026-12-16 to 12-18: 86-110 pairs and 197-225 networks a day, 0.2-0.4 s
  per statement, and the check-in's lines (below) gave 14-17 places of 5+ with the largest
  72-112 combining players, the district (premise test: 78-117).
- **When.** `sweepOldNets` (school.ts; about 1 page load or wall request in 50, after the
  response) clears old networks first and then calls `capturePlaces`, so the clearing never
  waits on the ledger (the two touch different days). It writes the last day that is over and
  the one before, while their networks are still kept, so a day is written about 12 hours after
  it ends, before the sweep can clear it. Each day is written in one transaction with the meta
  row `places:captured:<day>` (claimed with `INSERT ... ON CONFLICT DO NOTHING`), so it is
  written once even when instances sweep together; the row then holds the counts written.
  An instance remembers the days it has seen written and asks nothing more for them; with
  nothing to write a sweep costs one primary-key read of `meta`. Once a UTC day per
  instance, pairs older than 9 days (`EDGE_KEEP_DAYS`: the check-in joins the last 7 local
  days, at most 8 days behind UTC) and `place_nets` and meta rows older than 35 days
  (`PLACE_KEEP_DAYS`) are deleted, in
  statements of at most 2,000 rows on each table's `day` prefix. A failed write is logged
  (`[places] ledger not written`) and tried again by a later sweep while the day's networks
  last; the clearing runs whatever the ledger did, so networks are never kept longer for it.
  It never throws and never fails a request. No scheduled function.
- **Switch.** `UPSERT INTO alchemy.meta (key, value) VALUES ('places:off', 'true')` stops the
  writing at once (deleting old rows goes on); `DELETE FROM alchemy.meta WHERE key =
  'places:off'` starts it again. Days missed while it was off are lost for good: their
  networks are gone.
- **The check-in** (`scripts/analytics/places.ts`, called from `checkin.ts` after the rest of
  the page) joins the networks of the last 7 days into places with a union-find over
  `place_edges`; a network with no pair is a place of its own. A place's combining players on
  a day are the sum of its networks' `mixing` (a player's day has one network, so nobody
  counts twice). Four lines:
  - "Places, <from> to <to>: N with 5+ combining players on a day, M new this week; the
    ledger was written for k of K school days." New: none of the place's networks had a
    combining player on a day the ledger holds before the week ("not known yet" until it
    holds one).
  - "Largest place: P combining players on <day>, x% of that day's T." with "!" above 250
    players or 40% of a day.
  - "District row (the place with the most records from a classroom platform): P combining
    players on <day>; of its records who combined this week, a came from a classroom
    platform, b by other links, c by search and d direct." Records are the real players
    created on one of the place's networks who combined in the week, by first-touch
    referrer (`referralOf`: learning platforms and sign-in portals such as
    classroom.google.com, Schoology, Canvas, ClassLink, Clever and a district's own
    `learn.` site; search engines as the client's `classifyEntry` has them).
  - "Silent or stopped early on <day>: ..." for the latest school day the ledger holds:
    places whose median over the 5 school days before it was 10+ combining players and that
    had 0, or had 5+ and whose latest event came 3 hours or more before their median one.
    Not judged when the whole day's combining players fell below half their median of those
    5 days, nor while the ledger holds fewer than 5 school days before it (the first
    judgement is on Mon 01-11). In the backtest on creation networks (11-16 to 12-18) the
    rule named exactly the two networks of the 12-04 block as stopped early, then silent,
    with about one false line in ten ordinary school days.
  `--json` carries the same summary as `places`; no network hash is ever output.
- **Kill or redesign** (the review's bar): a place above 250 combining players or 40% of a day
  (networks merged through carrier or VPN addresses, not a school); the district row more
  than 20% off the referrer-seeded district count on 3 of the first 5 school days (78-91 in
  December); or more than one false silent line a week with the whole-day rule on. First
  read on Tue 01-05, of 01-04.
- **Apply migration 0016 before the deploy.** Until the tables exist the write fails as a
  missing table, is not logged, and is not tried again on that instance for an hour; the
  check-in's place lines read "Places: not yet readable (<the error>)." History starts with
  the first school day after the deploy: earlier day networks are already cleared.

## Not saved (`server/game/forgetful.ts`)

A player is a cookie. On a few school networks (five found on production data, 2026-12) the
computers forget the player when the child signs out: every sitting is a new player with five
starters, and 0 of 116 children there without a lab key ever got a lab back, while 8 of 9 who
used one did. The lab key already opens a lab on any browser (see "Sessions & identity"), but
almost nobody takes one, because nothing tells the child that the lab will be lost. This
experiment tells them, on those networks only and in one arm, and turns the lab key into a Save
button. `SAVE_LAB` in `server/game/arm.ts` is its switch and holds its digit.

- **The rule** (`forgetsFor`, with its numbers in `FORGETFUL`). A network is the keyed hash of
  the client address (`ipHash`); every player keeps the one it was created on in
  `players.created_ip_hash`. A network forgets when (A) or (B) holds for the players created on
  it in the last 28 days.
  (A) Its labs do not come back. Of the players created there from 28 days ago up to 2 days
  ago, at least 10 are activated keyless records, created on at least 3 different UTC days, and
  at most 20% of those combined on a later local day than their first. An activated keyless
  record is a real
  new player as the check-in counts one (not a bot by `acq_ua_class`, `switched_away_at IS
  NULL`, `legacy_user_id IS NULL`, a first day within two days of its creation) that no key
  ever opened (`lab_key_used_at IS NULL`) and that combined on its first `player_days` day. A
  later day is any `player_days` row of that player with `combines > 0` and a `day` after the
  first.
  (B) Its children come back by key. At least 6 players created there in the last 28 days have
  `switched_away_at` set (fresh browsers that moved into a lab by key or link), created on at
  least 3 different UTC days. (B) holds only when (A)'s records do not contradict it, that is,
  not when the network has at least 10 activated keyless records and more than 20% of them
  came back (a keeping school where a few children type keys).
  Measured on production (2026-12, 28 days): the networks that forget sit at 0-13.5% on (A)'s
  share and the next network at 31%, so 20% falls in the gap. (B) keeps a network flagged once
  its children type their keys every day and (A) runs out of keyless records. Both count
  player records, not children, and the floors keep a home, or one class on one morning, from
  being judged on a handful of records. That is a measurement, not a guarantee: a network
  where many players start and almost none comes back for another reason passes the rule too,
  and its treatment arm is then told that its computer may forget the lab.
  One statement (`forgetfulSql`) reads only that network's players, the newest 3,000 of the
  window, through the partial index `players_created_net_idx` and each one's `player_days`
  rows by primary key. It names the index, so it can never scan the whole players table.
- **Bootstrap** carries `saveLab: {arm, forgets?}` (`BootstrapResponse.saveLab`). `arm` is on
  every response while `SAVE_LAB.enabled`: a pure function of the id, no query. `forgets: true`
  is only on the response of the request that created the player, and only when that request's
  network passes the rule. Both arms get it, and the client applies the arm. The rule runs
  alongside the other lookups and its answer is cached 10 minutes per network per function
  instance, shared by concurrent callers (a class opening the game together asks once). A
  failed read is logged with `console.warn`, answered as "does not forget" and not cached, so
  none of this can fail a page load, and only a load that creates a player waits for it. An
  older client ignores the field, and a client that gets none (an older server, the experiment
  off) is today's game.
- **What is stored.** On the server, when `forgets` is sent and after the response: one row in
  `forgetful_nets (net, day)` (migration 0014; `INSERT ... ON CONFLICT DO NOTHING`), the
  network's hash and the UTC date, so one row per network and day however many players were
  told, and nothing about a player; and the daily stat `save:flagged`, once per player told,
  both arms. The check-in reads the experiment's records from that table, so the cohort is what
  the server saw on the day, not a rule run again later on data the feature has since changed.
  Nothing sweeps the table: it goes with the experiment. The hash is never logged and never
  sent to a client. In the browser (`src/app/lib/saveLab.ts`): localStorage `ia:saveForgets`
  ("1" once a bootstrap response carried `forgets`; the game never clears it, and on a
  forgetting computer the storage is wiped with the cookie, so it lives for the sitting),
  localStorage `ia:saveLabs` (the public ids of the players whose lab is saved on this
  browser, the newest 20) and sessionStorage `ia:saveEntry` ("1" from a lab key opening a lab
  until the reload that follows has loaded it). A key entry is noted only on a browser whose
  `ia:saveForgets` is set (`switchWithLabKey` in `features/sheets/transfer.ts`), so on every
  other network a key entry stores what it stored before this experiment and nothing more. The
  key's words are never stored, logged, put in a toast or the address bar, or sent to GA.
- **Active.** The save surfaces show on a page when the stored flag is set and the latest
  bootstrap response says `arm === "treatment"` (`saveLabActive`, `game.saveLab`). When not
  active the game looks and behaves exactly as it did before: the control arm, every other
  network, and a server that sends no `saveLab`.
- **Saved.** The lab on screen counts as saved on this browser when the child passed the
  type-back check for it, or this browser entered it with a lab key. It is remembered per
  player id.
- **What the child sees**, when active:
  1. *The door* (the welcome sheet of a new player, `AboutSheet.tsx`): an amber notice at the
     top, "This computer may forget your lab when you sign out. A lab key brings it back.", and
     two full-width buttons: "Have a lab key?" (the four-word entry) and "Start a new lab"
     (what "Start mixing" does). When the browser's own player has made nothing (only the
     starters), a correct key opens the lab at once, without the "Open this lab here?"
     confirmation; that step stays whenever the browser's own lab has discoveries.
  2. *The pill* (`TopBar.tsx`), at viewport widths of 1024 px and up only: a key icon and
     amber "Not saved" while the lab is not saved, green "Saved" once it is. Tapping it opens
     the Save card. Below 1024 px the pill is not rendered and the top bar is unchanged; from
     1024 px it has to fit beside the "at school" chip.
  3. *The goal tip* (`features/workbench/actions.ts`): while the lab is not saved, the 25 and
     50 goal toasts carry "This computer may forget your lab when you sign out." and one
     button, "Save my lab", which opens the Save card. At 50 that stands in for the lab key
     tip and its "See my key" button, for these players only. The toast and its duration are
     those of the lab key tip; no toast stays until answered.
  4. *The Save card* (`features/sheets/SaveLab.tsx`, the sheet `saveLab`; the word grid and
     the entry boxes are those of `LabKey.tsx`). Not saved: step 1, "Save your lab", "Four
     words bring this lab back, on this computer or any other.", button "Show my lab key".
     Step 2, only after that tap (it is the existing `lab-key` request): the four words in
     the grid, "Write them on paper. Keep them to yourself.", button "I wrote them down". Step
     3, "Now type them": the words hidden and the entry boxes, with the button "Save my lab".
     The button is enabled once every box holds three letters or more
     (`labKeyReady(boxes, null)`), whether or not they are words of the list, and Enter in the
     last box sends the same: a misspelt word (OTER for OTTER) must reach the check, or the
     child sits before a dead button with no message and no way back to the words. The boxes
     still mark a word that is not on the list. The check (`sameLabKey`) is made in the browser
     against the words just shown: no request, nothing is redeemed. Right: "Saved. Next time,
     tap 'Have a lab key?' on the first screen and type these four words." with "Done"; the lab
     is saved and the pill turns green. Wrong, for any mismatch (a wrong word, a wrong order, a
     misspelt word): "Not quite. Look again." with "Show my lab key", back to step 2 with the
     same words. Opened from the green pill: "Your lab is saved under your lab key. Keep your
     four words on paper: they are the only way back to this lab." with "Show my lab key",
     which shows the grid as Stats does. The words are hidden again when the page is hidden or
     the card closes, and an answer to "Show my lab key" that arrives while the page is hidden
     (`document.hidden`) puts no word on screen, here and in Stats: the words are kept, so the
     next tap shows them with no second request. A closing card drops the words, the boxes and
     any error at once but keeps its step while the sheet animates out; the step is chosen
     again when the card next opens. On a touch screen (`pointer: coarse`) the card sits at
     the top of the screen while it is on step 3 (`typing` in `Sheet.tsx`,
     `.sheet[data-typing]` in `app.css`), where the key entry dialog sits, clear of the
     on-screen keyboard; with a mouse it does not move.
  5. *Welcome back*: when this browser has just entered a lab by key, one toast after the
     reload, "Welcome back! Your lab is here: N elements." (N is the library size; never the
     words).
- **The arm.** `armOf(publicId, SAVE_LAB.digit)`: treatment when the hex digit at 0-based
  index 28 of the public id string is odd (`substr(public_id::STRING, 29, 1)` in SQL). Never
  empty-handed splits on index 30, so the two experiments are independent. Nothing is stored.
  A wiped browser gets a new id at each sitting, so the split is by sitting, not by child: the
  same child can be in either arm on different days.
- **Counting.** GA events, by name only: `save_door`, `save_card`, `save_words`,
  `save_checked`, `save_wrong` (see "Analytics"). The daily stat `save:flagged`. The check-in
  has a block for the experiment (see "Reading them" under "Analytics").
- **The test's record.** One metric: of the activated new player records created on flagged
  network-days, the share with a combining day after day 0 within 7 days, treatment minus
  control. It is decided on the records created 2027-01-04 to 2027-01-22 and read on Sat
  01-30: keep it on those networks at +8 points or more with 120 or more activated records in
  each arm. Below +8 (amended 2026-12-19, before
  the January records): keep it as a small
  feature on the flagged networks if the share of records holding a lab key is 10 points or
  more higher in treatment, with 100 or more records in each arm; otherwise remove it. With
  fewer than 120 in an arm, run on to the hard stop, Fri 2027-02-26. With the Night Jar (amended
  2026-12-22, before the January records): if the gap that passes, of the later day or of the
  key share, is under its bar within the jar's control arm, the arms stay on and it is decided
  with the jar on Sat 02-27, on the first days 01-04 to 02-19, by the pooled gaps if the jar is
  kept and by those within its control arm if it is removed. If the jar is off by the day of a
  read, only its control arm decides, by the same rule and record counts; that arm never saw the
  jar, so its later records count too. On 02-27 nothing waits any longer: too few records means
  remove. The gap is read within each arm of the jar as well as pooled: in December 14 of
  the 15 returning treatment records were jar-treatment records too. The first week (live from local day 2026-12-15) reads only the mechanism, on Sat
  12-19: the share of treatment records that hold a lab key, against a bar of 30% (about 10%
  is expected in control).
  Two notes for that read, also on `SAVE_LAB_PLAN` in `scripts/analytics/checkin.ts`. The
  decision of 01-30 is read only on the networks that have a `forgetful_nets` row dated
  2026-12-15 to 2026-12-18: those were flagged on data from before the experiment and before
  the winter break. After a 16-day break an ordinary school that started in the last school
  week can pass the rule until its children come back, so a network first flagged in January
  says less. The check-in's lines "Decision records" (`save_lab.decided`) are that read, with
  only the first days whose 7 days are over. And the cohort is every activated record
  created on a flagged network and UTC day, which includes a few records created earlier that
  day than the first flagged creation there, who were never told.
- **Switching it off** is `SAVE_LAB.enabled` in `server/game/arm.ts` (and the test that pins
  the shipped state in `arm.test.ts`): no rule query, and no `saveLab` in any response, so
  each browser's surfaces go with its next page load or refresh. `SAVE_LAB_FROM` in
  `scripts/analytics/checkin.ts` stays, so the check-in keeps its reads. **Removing it** is
  one change: the flag, the door, the pill, the card (with the goal tip and the welcome back
  toast), the rule (`forgetful.ts`), the table `forgetful_nets` with the index
  `players_created_net_idx`, and the check-in block. Not before the reads of Sat 2027-02-27:
  the Night Jar's and Keep's leave the flagged network-days out by that table, so until then
  remove only what players see (send no `saveLab` from `bootstrap.ts`) and keep the rule, its
  notes and the table. The flag stops the notes too.
- **Apply migration 0014 before the deploy.** Before it the rule's statement fails at once,
  because it names the index, and the answer is "does not forget"; the note of a network-day
  is skipped; and the check-in block reads "not yet readable". The first two are only logged:
  a late migration hides the feature and never fails a page load.
- **The public pages** (generated: `privacy()` and `teachers()` in `scripts/build-pages.ts`,
  never edited in `public/`). Only the treatment arm is told anything, so both say "some". The
  privacy page: "When many players have started on one network and almost none of them was
  ever seen again, the game treats the computers there as ones that forget your player when
  you sign out. It then tells some players there so, and offers the lab key as a way to save
  the lab. To see whether that helps, the game keeps the scrambled address of such a network
  together with the day; that record holds nothing about any player." (`PRIVACY_UPDATED` is
  December 15, 2026.) The teachers page says that the lab key is shown in the game's Stats, and
  that on school computers that forget the player when a student signs out the game tells some
  students so and offers the key as "Save my lab".

## The Night Jar (`server/game/jar.ts`)

Return is lost in one night: most new players never come back, and nothing in the lab is both
personal and new tomorrow. The Night Jar is a jar on the workbench. The child leaves one of
their own elements in it, one new element comes out at once, and on any later local day the jar
holds three more. There is no countdown, no streak, no loss and no notification: the jar waits
as long as it takes. It is an experiment in one arm of the players, in place of the planned
"tomorrow's delivery" ("wild tiles" waits behind it). `NIGHT_JAR` in `server/game/arm.ts` is
its switch and holds its digit. Its two numbers and its one rule are in `src/shared/jar.ts`,
for both sides: `JAR_MIN_LIBRARY` (25 elements, the five starters included, from which the jar
shows), `JAR_GROWS` (3) and `jarReady(setDay, today)` (any later local day, with no limit).

- **What it never does.** Everything a jar gives is an element that already exists with its
  art, found through recipes other players already made. So a jar action makes no model call
  and no image call, and draws on no model or image budget. It is not activity: it writes no
  `player_days` row (no load, no combine, no active time), touches no combine or model limit,
  budget or stat, and completes no challenge tier. What it gives is never a world-first
  (`elements.discovered_by` is not written), and never a discovery by combining: every count
  of those reads `discoveries.source = 'combine'` (the check-in's row 8 and its experiment
  blocks, never empty-handed's measure, the "Your school today" wall), and the jar's rows have
  the source `'jar'`. The library count (`stats.mine`), the goals and the sorts do count them,
  as they count every element of the library.
- **The pick rule** (`pickFor`; its pure part is `choose` and `ranked`).
  1. Candidates are the results of active two-ingredient recipes that pair the planted element
     with one of the player's elements: the planted element itself, the starters and the
     player's 120 newest discoveries (`PARTNERS`; the statement `pairedSql`).
  2. A result is kept when it is active, its art is ready (`image_status = 'ready'`, with its
     key), the player does not have it, it is not the planted element, and its name passes
     `isSchoolSafe` and its emoji `emojiSafety` (`giveable`; `src/shared/schoolSafety.ts`, as
     the fresh feed does): the jar hands a child something a stranger made. Two more things
     are never given, and the next candidate takes their place:
     - *A skull.* An element whose emoji is the skull (U+1F480) or the skull and crossbones
       (U+2620), with or without a variation selector (`JAR_EMOJI_DENY` in
       `server/game/jar.ts`, compared as `emojiKey` compares). The shared list (`EMOJI_DENY`)
       lets both through, because it also decides challenge targets, the feed and the school
       wall, where the two have real false positives (Pirate). What a jar gives is a present
       in the game's own name, so the jar filters a little harder than the feed, and a false
       positive costs nothing here. The rule lives in `jar.ts` so that those other places do
       not change with it.
     - *A target of a daily challenge that is "today" somewhere* (`todayTargets`: the three
       targets of every day that is today in some time zone, UTC-12 to UTC+14, read from the
       instance's cached challenge rows as `isTodayTarget` reads them). The jar prefers
       shallow, recognisable elements, which is what an easy target is, and a child who is
       handed the target holds it unticked (the jar completes no tier) and has lost the
       moment of making it. The targets are asked once per jar action, before its
       transaction: for the one element of a planting, and again for the three of an
       opening, by the days that are today then. A failed lookup is logged and counts as no
       targets, so the jar still gives.
  3. If that leaves fewer than asked, a second statement (`newestSql`) adds the results of
     recipes that pair any two of the player's 14 newest elements (`NEWEST`), under the same
     filters.
  4. The order is shallowest first (`elements.depth` ascending, so the jar gives things a
     child would recognise; a missing or negative depth sorts last), ties broken by 32 bits of
     a SHA-256 hash of the player id and the element id (`tieBreak`), so two children who
     plant the same element do not get the same three. An element that several recipes make
     is given once, with the lowest of those recipe ids.

  Each statement reads the player's library once by the `discoveries` primary key (there is
  no index by time) and looks every candidate key up in the unique index of recipes
  (`ingredient_ids`): at most 126 keys in the first (120 partners, five starters, the element
  itself) and 105 in the second, never a scan of `recipes` (1.3 million rows). Lookup-join
  hints pin that plan whatever the statistics say. `EXPLAIN ANALYZE` on production, read-only,
  2026-12-15: for a library of 3,207 elements 8 and 9 ms and about 3,300 rows read by each
  statement, 3,207 of them the library; for one of 209 elements 7 ms and 300 rows; every
  recipe through `recipes_ingredient_ids_key`, then by primary key. The challenge rows behind
  `todayTargets` come from the instance's cache (`getChallenge`): no read while it is warm,
  else one row by its day for each of the two or three days that are "today" somewhere.
- **What is stored.** `jars` (migration 0015): one row per planting, with the primary key
  `(player_id, seq)`; `element_id` (which of the player's elements went in), `set_day` and
  `set_at` (the player's local day of planting, and the time); and `opened_day`, `opened_at`
  and `granted` (how many elements it gave), NULL while it grows. A player has at most one
  row with `opened_at` NULL. The elements a jar gives are ordinary rows of `discoveries` with
  the source `'jar'` and, in `recipe_id`, the recipe that makes the element, as a combine
  keeps the recipe it used. That is all: nothing else about the player, and nothing sweeps
  the table; it goes with the experiment. The browser stores nothing for the jar beyond the
  marker of its once-a-session GA event: the jar's state comes with every bootstrap answer.
- **Bootstrap** carries `jar: {planted, setDay}` (`BootstrapResponse.jar`, `JarState`) for a
  treatment-arm player while the experiment is on and not switched off, whatever the size of
  the library (the client shows the jar from 25 elements). `planted` is the element that is
  growing, or null for an empty jar; `setDay` is the local day it was put in. A planted
  element that was quarantined later (it is no longer active, for its name or its picture) is
  gone from the player's library, and the jar must not be the one place that still shows it.
  The jar keeps growing and can be opened, since the child put the element there, and
  `planted` is then a neutral stand-in (`plantedDTO`): the same id, the name "Your element"
  (the words the client's own copy uses for an element without a name), no emoji, no
  description, and no picture now or later (art `blocked`: the client shows its placeholder
  and never asks `/api/image`). So the popover reads "Your element is growing. ...". One statement
  (`jarSql`, called by `jarFor`) reads the growing jar and the off switch together, alongside
  the other lookups. The control arm runs no query and gets no field. It never fails a page
  load: a failed read, which is also what the missing table gives before migration 0015, is
  logged with `console.warn` and sends no jar. The silent refresh carries the field too. An
  older client ignores it, and a client that gets none (the control arm, the switch, an older
  server) is today's game.
- **The two actions** of `POST /api/player`. Both are for the treatment arm only: a player
  outside it, and everyone while the experiment is off, gets 404 `not_found` ("There is no
  Night Jar in this lab.") before any jar query and with no limit charged, and the same 404
  answers while the row `'jar:off'` exists. One limit counts both actions together:
  `jar.player`, 20 an hour per player. The local day is the request's `clientDate`, resolved
  and bounded as for a combine and for the school wall (`resolveDay`).
  - `{action: "jar-set", id, clientDate}` answers `{ok, action, jar, granted}`. One statement
    (`plantingSql`) reads the switch and everything there is to check: the element is the
    player's own and active, the library holds 25 active elements or more, and no jar is
    growing (a growing jar must be opened first). Otherwise the answer is 400 `bad_request`.
    Then one element is picked. If the pick finds nothing, nothing is stored, the daily stat
    `jar:refused` is counted, and the answer is the jar still empty with `granted: []`.
    Otherwise the `jars` row (`plantSql`: the player's next `seq`, written only while none of
    their jars is growing) and the discovery are written in the same transaction as the
    checks and the pick, `jar:set` is counted, and the answer is the growing jar and the one
    `LibraryEntry`. Two requests at once plant one jar and grant once: the second finds the
    first's row growing, or loses on the primary key, or is retried by the database (40001,
    `withTx`) and then finds it. When a combine in another tab discovered the picked element
    first, the transaction runs again with a new pick, up to twice.
  - `{action: "jar-open", clientDate}` needs a growing jar whose `set_day` is earlier than the
    request's local day (`jarReady`); otherwise 400 `bad_request` (nothing is growing, or it
    was planted today). It picks up to three elements now, not at the planting, so they are
    elements the player still lacks; inserts their discoveries; stamps `opened_day`,
    `opened_at` and `granted` (`openSql`: only a row that is still growing, so of two requests
    at once one opens the jar and the other finds nothing growing); and counts `jar:opened`,
    with `jar:short` too when fewer than three were found. None at all still opens the jar,
    so the child can plant another element. The answer is the empty jar and the entries.
- **The arm.** `armOf(publicId, NIGHT_JAR.digit)`: treatment when the hex digit at 0-based
  index 33 of the public id string is odd (`substr(public_id::STRING, 34, 1)` in SQL). The
  split is by player, new and returning alike, and nothing is stored. Never empty-handed
  splits on index 30 and not saved on index 28, so the three experiments run side by side and
  are independent.
- **The switch that needs no deploy.** A row with the key `'jar:off'` in the table `meta`
  (any value) switches the jar off at once: bootstrap sends no jar and both actions answer
  404. The first statement of every jar request reads it, so it costs no round trip, and
  nothing caches it. `UPSERT INTO alchemy.meta (key, value) VALUES ('jar:off', 'true')` sets
  it and `DELETE FROM alchemy.meta WHERE key = 'jar:off'` brings the jar back. Jars that were
  growing are kept. A page that is already open keeps its jar until its next page load,
  new-day refresh or jar request; a jar request's 404 takes the jar off the workbench with
  "The Night Jar is closed for now.". The check-in's block says when that row exists.
- **Active** (client). The game has a jar only while the latest bootstrap answer carried one
  (`game.jar` in `src/app/state/game.ts`, read by `jarFrom`), and the jar is on the workbench
  when the library also holds 25 elements or more and the lab will still be on this computer
  when the jar is ready (`jarActive`, which asks `jarShows` and `jarKept` in
  `src/app/lib/nightJar.ts`). So it appears in the same
  session with the 25th element, and it is simply there on load for a bigger lab.
  **Not on a computer that forgets the lab, until the lab is saved.** A browser that was told
  its computer forgets the player when the child signs out (`saveLab.forgets`, see "Not
  saved": sent to both arms of that experiment with the response that created a player on a
  flagged network, and kept in the browser's storage) has no jar while the lab on screen is
  not saved there. "3 more new elements tomorrow" is a promise that computer breaks: tomorrow
  starts a new lab with nothing growing in it. Once the lab is saved on that browser
  (`saveLab.saved`: its key was typed back in the Save card, or a lab key opened the lab
  there) the jar is there as anywhere. This holds in either arm of "Not saved", and with no
  arm at all (that experiment switched off): the browser keeps what it was told, and a lab is
  forgotten just the same where no Save card is shown. Where the jar is not
  shown there is no line about it on the 25 goal toast and no toast of its own. The server
  knows none of this: bootstrap still carries `jar` there. So the check-in leaves out the
  players created on a flagged network-day, by the table `forgetful_nets` (see "Analytics").
  Without the `jar` field nothing of the jar is rendered or reached, and the game looks and behaves exactly as
  it did before: the drag rule is then the one it had (`dropKind.ts`), and every rule of
  `styles/jar.css` starts at the jar or at a workbench that holds one.
- **What the child sees.** The copy is `JAR_COPY` in `src/app/lib/nightJar.ts`, which also
  holds the decisions (what the jar shows, what a tap or a drop does, what a failed request
  says); the button is `features/workbench/NightJar.tsx`, the requests are in
  `features/workbench/actions.ts`.
  1. *The jar*: a round button at the top right of the workbench, with two caption lines under
     it at every width ("Night Jar" and its state, item 3 on): 56 px on a phone, where it sits
     below the top toasts, and 64 to 72 px from 640 px. The box is 124 px wide and the jar, 4 px
     and the 36 px caption tall (96 px on a phone), and all of it is the button, so a finger has
     a comfortable target. Until 2026-12-19 a phone showed the jar alone, with no caption, and
     phones planted at 8 of 36 against 205 of 352 on computers (EXP-8 of the 12-18 review): the
     caption is what a computer shows the first time, so a phone shows it too. On a phone
     standing up, the empty-workbench hint (as wide as the space between the 68 px margins, so
     it would reach under the caption) starts 8 px below the jar's box instead of centring on
     the whole workbench. It is a real button: Tab reaches it, Enter and Space tap it, and
     its spoken name says what is in it ("Night Jar. Drop an element in."). It sits under the
     tile layer, so it never covers a tile, and its box is one of the workbench's obstacles
     like the toolbar: no tile comes to rest on it, Tidy lays its rows around it, and a tile
     that was resting where it appears moves out from under it. The ways onto the workbench
     that pass no placement keep clear of it too, by a step up or left (`clearOfJar` in
     `src/app/state/canvas.ts`): the tiles Undo and Redo put back, a tile dropped out of the
     library, the point a gathered stack is merged at, and a tapped library element on a
     workbench so crowded that no free cell is left. For a dragged tile the jar is
     smaller than its button: only its round orb and 6 px around it (`overOrb` and
     `JAR_REACH` in `features/workbench/dropKind.ts`; a finger is not a point), not its
     caption and not the margins of the button. A tile let go on those is placed or merged
     like anywhere else on the workbench. A tap anywhere on the button counts. On a phone on its side in the
     shelf layout (under 640 px wide and under 420 px tall), where the workbench is about as
     tall as the toolbar, it is not drawn until the phone turns back. What moves (the ready
     glow, the pulse while a request is out, the popover's entrance) holds still under
     reduced motion.
  2. *The 25 goal*: when that goal is reached and the jar appears, the goal toast gains one
     line, "New in your lab: the Night Jar.", with no button. Where "Not saved" has its own
     line on that toast (a computer that forgets a lab that is not saved yet), there is no
     jar to announce: it is not on the workbench there (see "Active" above).
  3. *Empty*: the caption "Night Jar" and under it "Drop an element in". A tap opens a small
     popover: "Night Jar. Drop one of your elements in. It grows new elements while you are
     away, ready tomorrow." A press anywhere closes the popover, a press on the popover
     itself included (it is a note with nothing in it to press), and so does Escape; a press
     on the jar is the jar's own tap, which closes it (`pressClosesPopover` in
     `lib/nightJar.ts`).
  4. *Planting*: the child drags any tile onto the jar's orb, from the workbench or from the
     library, or taps a tile to select it and then taps the jar. The tile springs back and
     nothing is used up. **A merge wins over the jar** (`dropKind`: library, merge, jar, in
     that order): a tile let go with its centre within the merge radius of another tile is
     merged with it, also when the pointer is over the orb, and never planted, because a
     planted element cannot be taken back until the next day and a tile may rest right beside
     the jar. While the pointer is over the orb the drag engine tracks only a tile the
     release would merge with (`targetOverJar`) and gathers nothing, so on screen either that
     tile is lit or the jar, never both. The jar shows that element's picture. The one new element arrives
     with the treatment of a new discovery (the sound, the "new" toast, a tile that flies out
     of the jar onto the workbench), then a toast: "<Name> is growing in the Night Jar. 3 more
     new elements tomorrow." The caption reads "Ready tomorrow". When the answer has `granted:
     []` and the jar still empty: "<Name> will not grow. Try another element." A gathered
     stack released over the jar, or a tap with two or more tiles selected, plants nothing:
     "The Night Jar takes one element at a time."
  5. *Growing*: a tap, or a tile dropped on it, opens the popover: "<Name> is growing. Open
     the jar tomorrow for 3 new elements. It waits for you as long as you need."
  6. *Ready*: once the local day is later than `setDay`, also when the day turns while the tab
     is open (the jar looks at the clock when the tab is shown again and every half minute),
     the jar glows, the caption reads "Ready: tap to open", and a toast says "Your Night Jar
     is ready." with the button "Open": once for each planting on a page load, and again when
     a tile is dropped on the ready jar.
  7. *Opening*: a tap on the ready jar, or the toast's button. The new elements arrive one by
     one, 0.6 s apart, each as a new discovery, and the jar is empty again ("Drop an element
     in"). A goal they reach gets its toast after the last of them. If the jar gave nothing:
     "The jar was empty this time. Try another element."
  8. *A request that fails* leaves the jar as it was, with one plain toast (`jarFailure`):
     offline "You're offline. The Night Jar needs a connection."; rate limited "The Night Jar
     needs a rest. Try again later."; 404 (the jar was switched off) "The Night Jar is closed
     for now.", and the jar leaves the workbench until a bootstrap answer carries one again;
     400 (the server's jar is not the one on screen: a lost reply, another tab) "The Night Jar
     changed. Take another look.", and the game asks for its state again, silently
     (`resyncJar` in `actions.ts`, which calls `refreshForJar` in `src/app/state/game.ts`);
     401 "Your session expired. Reload to keep playing."; anything else "The Night Jar did not
     answer. Try again." After a 400, the refresh may bring elements this screen did not
     have. One to three of them (`JAR_GROWS`, the most a jar gives at a time) are what a lost
     reply would have given, and they arrive the way they would have: as new tiles on the
     workbench and "new" toasts, one by one, with the goal they reach. More than three are no
     lost reply (another tab or device found them): they are folded into the library
     silently, with no tile on the workbench and no toast.
- **The new elements in the client** (`applyJar`) join the library through the same store
  path as a combine's new element: the catalog, the library, the library count and the pop of
  a fresh library tile, so goals and sorting follow as for any discovery. They are not
  world-firsts and no combine: no "First discovery" card, no recipe, no challenge tick, and no
  `combine`, `discovery` or `first_discovery` event. The gold seal follows the server's word
  alone (an element this player found first before a reset comes back with it).
- **Counting.** The daily stats `jar:set` (an element was left in the jar and one new element
  came out), `jar:refused` (nothing could grow from the element, so nothing was stored),
  `jar:opened` (a jar was opened on a later day) and `jar:short` (an opened jar gave fewer
  than three; also counted under `jar:opened`). They are counted after the transaction has
  committed. The GA event `jar` with `action` = shown | set | refused | open, and by device
  `jar_shown` and `jar_planted` (see "Analytics"), never an element name. The check-in has a block for the experiment (see
  "Reading them" under "Analytics").
- **The test's record.** Randomized by player on digit 33, new and returning players,
  alongside never empty-handed (digit 30) and not saved (digit 28). One metric: among the new
  players whose first day is a school day from 2027-01-04 to 2027-02-12, who combined on day
  0 and made 20 or more discoveries by combining that day, the share with a combining day
  after day 0 within 7 days, treatment minus control. That line of 20 is where the jar appears
  for a new player (25 elements with the five starters), so the jar cannot change who is in
  the cohort. The rule (amended 2026-12-19, before the January cohorts; it was a raw point
  estimate of +3.0, which at a standard error of about 1.6 points keeps a true +3 only half
  the time): keep it for everyone at a covariate-adjusted difference of +1.5 points or more, if
  both January mechanism bars pass (40% or more of the cohort's treatment players planted on
  day 0; 80% or more of the jars set from 01-04 whose owner combined on a later day were
  opened); otherwise remove the jar, its flag, its table and its check-in block in one change.
  A jar with no true effect is kept about 15-17% of the time under it, a cost the owner
  accepted. The adjustment is a linear probability model (least squares of the 0/1 outcome on
  the arm and covariates fixed at creation or at day 0's first event, before the jar can act:
  device class, a first event in US school hours 13:00-21:00 UTC, the referrer's source class
  search / classroom platform / direct / other, and day 0's weekday), with a standard error
  clustered by creation network (CR1; HC1 under 30 networks). First days whose 7 days of
  follow-up hold fewer than 4 school days (a mid-winter break in Presidents' week, 02-15 to
  02-19, counted for this rule only) are read apart and left out, and a first day whose 7 days
  are not all complete local days yet is pending: it joins the decision, the rule and the harm
  stop only on the read after its 7th day. It stops Fri 2027-02-26 and
  is read Sat 02-27. **The jar's code is frozen from 2027-01-04 to 02-12**, the decision
  cohort's first days, except for the off switch: a change to what a child sees or gets in that
  time would make the read a mixture of two jars. The phone caption and the GA events by device
  (2026-12-19) are the last change before it. Harm stop: from Sat 2027-01-23, on each Saturday read, stop if the
  adjusted difference of the decision cohort so far is -2.0 points or lower. Futility, read
  Sat 2027-01-23: remove it if under 40% of the treatment players who reached 20 discoveries
  on day 0 planted that day. This week (live from local day 2026-12-16) only
  the mechanism is read, on Sat 12-19: the planted share of treatment players with 25 or more
  elements (go at 40%; rework it over the winter break at 25 to 40%; stop under 25%), the
  jars opened by owners who combined on a later day (bar 80%), the players who planted again
  after opening (bar 60%), and the plantings refused (under 3%). One harm screen with it: the
  day-0 median of discoveries by combining, within 15% between the arms.
  Five notes for those reads, also on `NIGHT_JAR_PLAN` in `scripts/analytics/checkin.ts`.
  The decision is read on school-day first days 2027-01-04 to 2027-02-12 only, while the
  page's line reads every first day since 2026-12-16, the last school days of December
  included, whose 7 days run into the winter break: the decision's own numbers are the
  block's "Decision cohort" line and `night_jar.decided` in `--json`. The cohort's line is a count, and never empty-handed gives
  its treatment arm more discoveries per combine, so a player there reaches 20 a little
  sooner; the two split players on different digits, so both arms of the jar hold the same
  mix, but the January read should also be made within each never-empty arm
  (`decided.never_empty_control` and `decided.never_empty_treatment`). The harm screen is
  inside ordinary noise this week. It compares two medians of a count with a long tail:
  before the jar existed, the two arms of digit 33 stood at 48 and 56 over the first days
  12-07 to 12-14 (642 and 648 activated new players, +16.7%, already past the screen), at 45
  and 55 over 12-10 to 12-14 alone, and at 57 and 58 the week before. So a gap past 15% after
  three days is no finding by itself, and is to be read against those weeks before it is
  called harm.
  The fourth is the clock. `jar-open` accepts any later local day, and a local day is the
  device's date: the server takes any date that is today somewhere on Earth (`resolveDay`).
  A child can reach "tomorrow" by changing the device's time zone, open the jar within the
  same lesson, and leave a `player_days` row dated tomorrow. Nothing in the game stops that,
  and the jar gives only what exists already, so it costs nothing; but it would make the
  metric and the mechanism read as returns that never happened. So the check-in counts a
  later day, in the cohort's line and in "whose owner combined on a later day", only when
  the server's clock agrees: that day's last event (`player_days.last_at`) came 8 hours or
  more after day 0's first event (`first_at`), or after the jar's `set_at`, the same in both
  arms. And its jars line carries a tripwire, "opened within 6 hours": the jars opened less
  than 6 hours after they were set. A jar planted late in the evening and opened after
  midnight is among them honestly, so a few mean nothing; many mean that children have found
  the clock, and the mechanism's reads of that week are then of a jar that does not wait a
  night. The fifth is the computers that forget the lab: the jar is not shown there until
  the lab is saved (see "Active" above), so the check-in leaves the players created on a
  flagged network-day out of the mechanism, the cohort and the day-0 medians, in both arms.
  The few of them who saved their lab did see a jar and are left out all the same: only
  their browser knows that the lab is saved.
- **Switching it off** in code is `NIGHT_JAR.enabled` in `server/game/arm.ts` (and the test
  that pins the shipped state in `arm.test.ts`): no query, no `jar` in any response, 404 for
  both actions, so each browser's jar goes with its next page load, refresh or jar request.
  `NIGHT_JAR_FROM` in `scripts/analytics/checkin.ts` stays, so the check-in keeps its reads.
  Without a deploy it is the row `'jar:off'` above. **Removing it** is one change: the flag,
  `server/game/jar.ts`, the two actions with the limit `jar.player`, the bootstrap field, the
  client's jar (`lib/nightJar.ts`, `NightJar.tsx`, `styles/jar.css`, the jar cases of
  `dropKind.ts` and `drag.ts`, the goal line, the GA events `jar`, `jar_shown` and
  `jar_planted`, the dev fake's modes; the header
  of `lib/nightJar.ts` lists every place), `src/shared/jar.ts`, the table `jars`, the
  check-in block and the three places of the public pages (below). The rows of `discoveries`
  with the source `'jar'` stay: they are elements in children's libraries. Before the reads of
  Sat 2027-02-27 the digit and the check-in's split by it stay too: "Not saved" and "Keep" are
  decided on it.
- **Apply migration 0015 before the deploy.** Before it the bootstrap read fails and is
  logged, so no jar is offered and no page load fails; no page has a jar then, so the game
  makes no jar request; and the check-in block reads "not yet readable".
- **The dev fake** (`src/app/dev/fakeApi.ts`): `?fake=jar` is a mid-game player with an empty
  jar (planting gives one element at once, nothing grows from Air, and a jar planted today
  opens tomorrow, as on the server); `?fake=jar-ready` the same player with Steam planted
  yesterday; `?fake=jar-24` a 24-element player, whose next discovery is the 25th, where the
  jar appears with its line on the goal toast.
- **The public pages** (generated: `privacy()` and `teachers()` in `scripts/build-pages.ts`,
  never edited in `public/`). The privacy page, in its list of what the game stores about
  play: "If you use the Night Jar, the game keeps which of your elements you put in it, when
  you put it in, when you opened it and how many new elements it gave." (the columns of
  `jars`), and under "Start over", among what stays after a reset: "what the game keeps about
  your Night Jar". A reset deletes no row of `jars` (`resetLibrary` in
  `server/game/player.ts`): a growing jar waits, and can be opened once the library is back
  at 25 elements. The teachers page, where it says what the game is: "Some students see a Night
  Jar: they leave one element in it and find a few new ones the next time they play on a
  later day. It has no countdown, streak or reminder, and it waits as long as it takes." Only
  the treatment arm has a jar, so it says "some".

## Keep (`server/game/keep.ts`, `src/app/lib/keep.ts`)

About four in ten Chromebook children who came from a search engine on their first day come
back the next day through a search again: there is no door of their own yet. A child who has
one (an installed icon) starts 83% of later days from it. "Keep" tests whether a standing
door, offered once, causes return. It is an experiment on its own digit, tested alone:
`KEEP_DOOR = { enabled: true, digit: 31 }` in `server/game/arm.ts` (the eighth hex digit of
the last group; never empty-handed holds 30, "Not saved" 28, the Night Jar 33). The control
arm gets nothing.

- **Who.** Bootstrap sends `keep: true` only to the treatment arm, and never to a player
  created on a network-day flagged by "Not saved" (in either of its arms): that experiment
  decides on January's cohorts, so its children are shown nothing new. On every load of a
  treatment player one statement (`keepExcludedSql`: two primary-key reads, the player's
  `created_ip_hash` and then `forgetful_nets` by its key with the player's UTC day of creation)
  answers that; a player the request itself creates is left out when the request told it that
  its network forgets (its network-day's row is written after the response). The control arm
  runs no query. A failed read sends no `keep` for that load. The client also offers nothing
  on a browser that was told its computer forgets (`saveLab.forgets`), whatever the server
  said. The response carries `keep` on a refresh too; the game keeps the latest answer
  (`GameState.keep`).
- **Which offer, by device** (`keepDevice`, from `navigator.userAgent` through the same
  `classifyUserAgent` the server stores as `players.acq_ua_class`, now in `src/shared/ua.ts`):
  a Chromebook (`chromeos`) gets the card; Android, Windows and a Mac get the install toast; an
  iPad (Safari calls itself a Mac, but has touch points), an iPhone, Linux and anything else
  get nothing (Safari has no install dialog to open). An installed app (`display-mode:
  standalone`) gets nothing.
- **The card (Chromebook).** Once per player, at the 15th discovery of the player's first local
  day (the day of `player.createdAt`; discoveries are the library without its starters, so the
  library holds 20), and never at or after the library's 25th element, which is the Night
  Jar's moment. A docked card (`features/shell/KeepDock.tsx`, `styles/keep.css`) that never
  covers the workbench, its tools, the jar or its tiles: on a phone over the library sheet at
  the bottom, from 640 px over the foot of the library rail on the left (256 px wide, 288 px
  from 1024), from 1280 px over the foot of the right panel (268 px), with "Keep your lab one key away" and "Press Ctrl + D to bookmark it. Next
  time, open the bookmark.", and Close. It never blocks play (no backdrop, no focus taken,
  `role="status"`) and goes by itself after 20 seconds. While it is open the address carries
  `?b=1` (`history.replaceState`, the rest of the query and the fragment kept), the tab title is
  the short "Infinite Alchemy" (what a bookmark made then is called), and a `keydown` listener
  counts Ctrl + D or Cmd + D, once per card, without stopping the browser's own bookmark
  dialog. Closing it puts the address and the title back.
- **The `kept` entry.** A page load whose address has `b=1` and that is not a reload (the
  navigation entry's `type`, `isKeptLoad`: a reload while the card is open, F5 or Ctrl + R
  pressed for Ctrl + D, would otherwise count) sends the bootstrap hint `entry: "kept"`
  (`classifyEntry`, ahead of every other value: a bookmark opens with no referrer), and the
  parameter leaves the address bar at startup (`captureKeptEntry` in `main.tsx`), so a
  bookmark or link made later is plain. A link copied from the address bar while a card was
  open still counts, so `kept` is an upper bound on bookmark returns. `kept` is one more value of
  `BOOT_ENTRIES`; the server stores `entry` as passed (`player_days.entry`, the day's first load
  that sent one), so a reload while the card is open never marks the day it was made on.
- **The install toast (Android, Windows, Mac).** Chrome-family browsers fire
  `beforeinstallprompt` when the game can be installed. `watchInstall` (started in `main.tsx`)
  keeps the event for both arms and never holds it back (no `preventDefault`), so a browser
  that shows its own install bar shows it as before, in both arms. Once per player, at the first
  discovery that leaves the library at 30 elements or more while the browser has made its
  offer, the dock shows "Put Infinite Alchemy on your home screen" (Android; "Put Infinite
  Alchemy on this computer" on Windows and Mac, `keepOfferText`) with Add and Close, for 15
  seconds. Add calls the event's `prompt()` straight from the click (the browser needs the
  gesture); the event works once.
- **Once per player** is per browser: `ia:keep` in localStorage holds the public ids (never
  anything else) of the players shown the card and the toast, the newest 20 of each.
- **Counting.** GA events, treatment arm only: `keep_card_shown`, `keep_card_ctrl_d` (once per
  card), `install_offer_shown`, `install_offer_accepted` (`outcome` = accepted | dismissed |
  failed: what the browser's dialog came to). The same moments go to the day's totals through
  `POST /api/player {action: "keep", event}` (`card`, `ctrl_d`, `offer`, `installed` for an
  accepted dialog; daily stats `keep:<event>`; 404 outside the treatment arm, limit
  `keep.player` 10 a day), best-effort and fire-and-forget. Bootstrap counts `keep:kept` for a
  load with the entry `kept` of a treatment-arm player (not for a refresh, and not in the
  control arm, which never sees the card), after the response. Nothing about a player is
  stored beyond the entry value.
- **Reading it.** The outcome is a later combining day within 7 days of day 0, by arm of digit
  31, with the players created on flagged network-days left out of both arms. The check-in reads
  it on the first days 2027-01-04 to 02-12 whose 7 days are over, whole and within each arm of
  the Night Jar, and on every first day since it began; it is read on Sat 02-27. The block (from
  `KEEP_DOOR_FROM`, the deploy's local day) starts with the first read: Chromebook new players
  in each arm who reached the card's moment (15
  discoveries by combining on day 0), and the `keep:*` counters against the bars below. The
  mechanism bars (`RESULTS.md` of 2026-12-18): Ctrl + D presses per
  card after about 1,000 shows (go at 15%, stop under 5%); `kept` entries as a share of the
  treatment arm's return days by day 10 (go at 10%, stop under 3% at day 14), counted from 01-04
  as the later days of the Chromebook new players whose first load has the entry `kept`; icons
  per 100 toasts by 01-03 (go at 8, stop under 3, in between the offer stays on until 02-27).
  Harm stop, each Saturday: -5 points on 300 an arm, on those first days or on every one
  since it began, the winter break's included. The
  decisions are made on their dates, but the code changes after 02-12 (the Night Jar's frozen
  first days), a harm stop or a complaint aside. What cannot be
  known before it ships: whether managed Chromebooks show the bookmarks bar.
- **Switching it off** is `KEEP_DOOR.enabled` and the test that pins it in `arm.test.ts`: no
  query, no `keep` in any response, 404 for the action, so no page makes an offer.
  **Removing it** is one change: the flag, `server/game/keep.ts`, the action and the limit
  `keep.player`, the bootstrap field and the `keep:kept` count, the client's `lib/keep.ts`,
  `state/keep.ts`, `KeepDock.tsx`, `styles/keep.css`, the two lines in `main.tsx`, the call in
  `features/workbench/actions.ts`, the four GA events, `ia:keep` and the dev fake's mode. The
  entry value `kept` stays in `BOOT_ENTRIES`: old rows carry it.
- **No migration.** It reads `forgetful_nets` (migration 0014) and writes only counters.
- **The dev fake:** `?fake=keep` is a brand-new player in the treatment arm.

## The Ask (`server/game/feedback.ts`, `src/app/lib/ask.ts`, `src/app/state/ask.ts`)

One question, once per player, ever: "what would make this game better?", asked only of proven
repeat players, in a calm moment right after a new discovery. It is an idea and growth source
(what would make the best players play more, and show the game to others). It began as a test of four
wordings, withdrawn on 2026-12-21: `ASK.wording` (d) now gives everyone the same one, and the draw
by digit below runs only while it is null. Its answers are stored for the owner to read and are never shown to anyone, never
sent to GA and never to a model (no new OpenAI spend).

- **Arms.** `ASK = { enabled: true, digit: 29, wording: "d" }` in `server/game/arm.ts` (the sixth hex digit of
  the last group: apart from 28, 30, 31 and 33, the hyphens, the version digit 14 and the
  variant digit 19). The arm is `variantOf(publicId, 29, ASK_ARMS)`: the digit's value mod 4,
  so 0,4,8,c → a; 1,5,9,d → b; 2,6,a,e → c; 3,7,b,f → d. Every arm is asked; only the wording
  differs (`ASK_COPY` in `lib/ask.ts`): a "What would make this game better?" (the plain
  baseline), b "If you had a magic wand, what would you add?" (imagination, no realism bar),
  c "You've found {n} things!" with "You know this game really well. What should we add next?"
  (earned recognition: the real count of discoveries; it falls back to arm a's words below 40,
  which the server's bar rules out), d "What would make you show this game to a friend?" (the
  growth question as a condition, never "who"). The chips ("More things to make", "Harder
  challenges", "Play with friends", "Show off my finds", "Something else"), the hint, the
  reassurance and the thanks are the same in every arm. A chip opens the box empty under its
  own follow-up question (`ASK_CHIP_FOLLOW`: "make" asks what the player tried to make that did
  not work, "friends" how they would play together), so a tap leads to the idea behind it. The
  tap is an answer by itself, sent at once (`ask-sent` with the chip); words sent after it are
  added to the same row, once, and not counted as another answer. From 2026-12-21; before it the chip pre-filled its label, which the
  server still strips.
- **Who** (the server decides, `askFor` on bootstrap): 40 or more discoveries beyond the
  starters (any source), 3 or more days in `player_days`, 30 or more active minutes in all
  (`ASK_MIN`), not a crawler, not switched away, no row in `feedback` yet, and no `ask:off` row
  in `meta`. Bootstrap asks the database only when its library already holds 45 elements and
  the player is a day old (three local days span more than 24 hours): one statement
  (`askSql`, the off switch cross-joined as the jar's), after the `Promise.all` because it needs
  the library's size, and never on a refresh. A failed read sends no `ask`. The response
  carries `ask: { arm }`; the client keeps it for the load (`GameState.ask`; a refresh leaves it).
  Tuning: the check-in's line shows who is over the bar now. Loosen to 2 days / 25
  discoveries if fewer than about 40 are shown per arm a week; tighten to 60 if more than about
  20% of returning players qualify. Arm c's line counts on the 40.
- **When** (`state/ask.ts`). After each new discovery `askAfterDiscovery` counts it, and arms
  the Ask (`due`) only when bootstrap sent `ask`, it is not the player's first local day, the page
  has been open 3 minutes (`performance.now()`), this load made 2 new discoveries, this browser
  has not shown it to the player, and Keep's dock has not opened on this load. Arming opens
  nothing. The watcher (`startAskWatch`, from `AskDock`) waits for 20 s of calm, or 1.5 s at a
  natural break (a card or sheet just closed, the board cleared; the next press ends it): every combine,
  press, key, drag, store change and page show restarts it, and it opens only with no
  celebration, sheet, welcome sheet, quick actions, toast, drag, pending tile, Keep dock or jar
  popover (`useUi.jarPop`, set by `NightJar.tsx`), and the page in view. `due` lives in memory
  only. Keep makes no offer while the Ask's card is open.
- **The row first.** At the calm moment the client sends `ask-shown`; the server re-checks the
  bar and the switch and writes the player's one row (`INSERT … ON CONFLICT (player_id) DO
  NOTHING`). Only `first: true` shows the card; a failure or `first: false` marks the browser
  (`ia:ask`, newest 20 public ids) and shows nothing. If the player got busy while the answer
  was on its way, the card waits for the next calm moment.
- **Step 1, the card** (`features/shell/AskDock.tsx`, `styles/ask.css`): where Keep's dock sits
  (bottom right on phones, off the workbench from 640 px), `role="status"`, no backdrop, no
  focus taken: the headline, the subline, the chips, "Tell us" and Close. It closes itself
  after 45 s only while untouched (a press or focus inside keeps it): `ask-dismiss` timeout.
  Close is `ask-dismiss` close. A chip or "Tell us" opens step 2.
- **Step 2, the sheet** (`features/sheets/AskSheet.tsx`, `typing` so the keyboard does not
  cover it): the headline as its title, "Don't write your name, email or where you live." always
  on screen above the box, the box (the arm's placeholder, started with the chip's words, at
  most 1,000 characters, a counter from 900), "Only the people who make the game read this.",
  Send and No thanks. It never closes by itself. Send is `ask-sent`, then the toast "Got it, thank
  you! We read every idea."; a failure keeps the text and says "Couldn't send. Try again?".
  Closing it with nothing stored (No thanks, Escape, a swipe, the overlay) is `ask-dismiss` write. Every
  dismiss is final: nothing asks again. Reset progress does not clear the row.
- **Actions** (`POST /api/player`, limit `ask.player` 6 a day for the three together, 404 while
  off in code, while `ask:off` is set, for a player who may not be asked, and once answered):
  `ask-shown {clientDate}` → `{first}`; `ask-sent {clientDate, text?, chip?}` (text or a chip
  required, text over 1,000 characters a 400); `ask-dismiss {how: close | timeout | write}`. The
  arm is always the server's, from the public id.
- **The scrub** (`scrubFeedback`, before anything is stored): NFKC, invisible and control
  characters dropped, line breaks read as spaces; emails (also spaced, spelled out a letter at a
  time, "at … dot com", "at gmail.com" and "at gmail"), links, bare domains and any host with a
  path, phone-like runs of 7 or more digits (up to 3 separators apart, so "555 - 1234"),
  @handles (also "@ name" and "kid@gmail") and name#1234 tags each become
  `[removed]` (counted in `scrubbed`). Nothing left but removed pieces stores no text. The text
  is stored without the chip's words (the chip is its own column), so a chip with nothing added
  stores `body = NULL` (chip-only). A row is `flagged` (kept, not refused) when something was
  removed or a word fails `isSchoolSafe`. Names, schools and towns cannot be caught: the
  visible hint, never showing the text, a review that prints no ids and the retention cover
  them.
- **The table** `feedback` (migration 0018): one row per player (`UNIQUE (player_id)`, the
  internal anonymous id, no foreign key), the local day and the arm when shown, the outcome
  (shown, sent, dismissed, timeout), whether the sheet was reached, the chip, the scrubbed text
  and its length, `scrubbed`, `flagged`, and the context the server fixed when it was shown:
  discoveries, days played, active minutes, `players.acq_ua_class` and whether the network was
  a school that day. No IP, user agent or network hash. **Retention:** about one page load in
  200 runs `sweepOldFeedback` after bootstrap's response, which clears the text of up to 500
  answers older than 365 days; the row stays. It is not behind `ASK.enabled` or `'ask:off'`,
  so switching the Ask off never stops old text being cleared.
- **Counting.** Daily stats `ask:shown|sent|text|dismissed|timeout:<arm>` and
  `ask:chip:<chip>`. GA `feedback` (see "Analytics"). The check-in's Ask line and
  `npm run feedback` (see "Analytics").
- **No wording decision:** withdrawn with the test; the answers are read weekly.
- **Review cadence:** weekly, `npm run feedback -- --since <the last review's day>`.
- **The switch, without a deploy:** off is
  `UPSERT INTO alchemy.meta (key, value) VALUES ('ask:off','true')`; back on is
  `DELETE FROM alchemy.meta WHERE key='ask:off'`. Read in the same statement as the bar and in
  every action. In code: `ASK.enabled`, `ASK_FROM` in `scripts/analytics/checkin.ts` and the
  test "ask ships switched on, on digit 29" in `arm.test.ts`.
- **Migration order:** apply 0018 BEFORE deploying the code that reads it; until the table
  exists bootstrap's read fails, is caught, and nobody is asked. Then set `ASK_FROM` to the
  deploy's local day.
- **The dev fake:** `?fake=ask-a` … `?fake=ask-d`, a returning player (created 5 days ago, 60
  discoveries) in that arm; its `ask-shown` answers `first: true` once.
- **Removing it** is one change: the flag, `server/game/feedback.ts`, the three actions and the
  limit, the bootstrap field, `src/shared/ask.ts`, the client's `lib/ask.ts`, `state/ask.ts`,
  `AskDock.tsx`, `AskSheet.tsx`, `styles/ask.css`, the GA event, `ia:ask`, the fake's modes,
  the check-in block and `scripts/analytics/feedback.ts`. The table stays until its rows are
  no longer wanted.

## Lab secrets (`src/app/lib/secrets.ts`)

Hidden easter eggs, meant to travel by word of mouth. One rule: when every ingredient of a mix is the
same element and that element has a secret, the workbench plays a short show (`SECRET_MS`, 3 to 6 s).
The mix answers exactly as it always does. For everyone; the game never lists them.

- **Which.** `LIST` maps 13 effects to 300+ element names (by `nameKey`); today's challenge targets
  always have one (their own emoji rains if the list has nothing). The starters and a few popular
  doubles are left out on purpose, the latter as the yardstick for the read in the check-in playbook.
- **When.** `succeedMerge` calls `secretAfterMix` (`state/secret.ts`), which waits for any celebration
  card to close. `SecretLayer` marks the canvas `data-secret`, gives each tile its way to the middle
  (`--sx`, `--sy`, `--sr`) and draws the tint and emoji; `styles/secrets.css` does the rest with
  `translate`, `rotate` and `scale` on `.ct .tile`, never `transform` (the springs' and hover's), so
  positions, hit areas and saved boards never change. A tile being dragged, mixed or removed is left
  alone. No sound, no flashing, no press taken. Reduced motion: a still tint and the note only.
- **Found** secrets are remembered per browser (`ia:secrets`): the first time shows a note with the
  count, and Stats shows it. GA `lab_secret` (effect, fresh, found), never the element's name.
- **Off without a deploy:** meta row `secrets:off` (bootstrap then sends `noSecrets`).

## Others made yours (`server/game/made.ts`)

How many other players have made an element this player was first in the world to make. A number only:
never who. `first_makers` (migration 0019) has one row per element, counted up after a combine adds
someone else's first to a library (`noteMade`, not awaited, never throws); `scripts/backfill-makers.ts`
sets the counts from `discoveries`. Bootstrap sends `made` (`madeFor`: the player's 1,000 most made);
the client (`src/app/lib/made.ts`) tells one line a local day, about the first that gained the most
since the last line, and shows the count in the element's menu, a total in Stats, and a promise on the
gold card (not on a computer that will forget the child). GA `made_news` (shown, open; n). Known: a
forgotten or reset player who makes it again counts again.

## Analytics

Two sources, used together. Neither may ever affect gameplay (failures are swallowed/logged).

- **Reading them.** `npm run checkin` (`scripts/analytics/checkin.ts`, read-only) prints one
  page: the latest school week against the four before it, by week, with a "!" on a value
  outside its normal range (`NORMAL`). The first week back after the winter break (2027-01-04)
  is never a reference week, though it is a full one (`NOT_REFERENCE_WEEKS`): earlier winters
  ran it at 65-85% of the week before the break. Its eight rows: players who loaded, per
  school day ("1 Players who loaded, per school day"; it was "Active players", which read as
  players who played), with "who mixed (1+ combine)" under it, those with a combine that day,
  no range of its own yet; new
  players who combined on day 0, with the Google-referred share; day-0 activation of
  Google-referred and of direct new players; new players back on any of days 1-7; players first
  seen 7 or more days earlier, per school day; schools (networks with 10 or more players who
  combined); failed model calls as a share of model calls; players given art: of the players
  who met an unpainted tile on a UTC day (a discovery by combining of an element with no ready
  art then, blocked art aside), the share with one of those painted within an hour of the
  discovery (normal: at least 90%; never marked under 100 such players). Until 2026-12-02 the
  eighth row was world-firsts painted within an hour, which under a fixed image cap can only
  fall as players grow; it is still in the `--json` output (`art_by_day`), unmarked.
  Then the last two for the latest school days (with GA's users who saw a real combine error or
  were refused by the platform rule, when the Google key in `.env` exists) and a line each for
  mixing players ("Mixing players (1+ combine, local days): Mon 12-14 483, ...; through Thu
  12-17: WAU 1,751, MAU-28 4,106, 67.6% of whom mixed on one day only.": real players with a
  combine on each of the last school days by local day, the `mixing` column of the activity
  query; WAU and MAU-28 are the real players with a combine on one of the 7 or the 28 local
  days that end on the last complete one, and the share is of those 28-day players who mixed on
  exactly one of the 28, in one statement that counts each player's days before it counts
  players, so it needs no `count(DISTINCT)`), the model fallback (shares of the shown school days' `budget.llm` calls. A window that
  starts on or after UTC day 2026-12-16, `FALLBACK_FROM`, the first full day with the
  fallback model, reads "Model fallback, <from> to <to>: X% of calls got a fallback call at
  5 s, the fallback won Y% of those, Z% answered after 5 s." A window that holds an earlier
  day, when the second call was an identical one after 3 s, keeps the old words over the
  same arithmetic: "Model hedging, <from> to <to>: X% of calls hedged, the hedge won Y% of
  those, Z% answered after 5 s." X is `llm:hedged` of the calls, Y `llm:hedge_won` of
  `llm:hedged` and Z `llm:late` of the calls; `llm:retried`, a fallback call after a
  failure, is not in those shares. Under either wording the line ends "The fallback ceiling
  of 12,000 a day was reached ! on <days>." when a shown UTC day from 2026-12-18 on has
  `llm:hedged` plus `llm:retried` at or above 12,000 (`FALLBACK_DAILY_MAX`, the check-in's
  copy of the server's number, which a test keeps equal; see "The model call"): for the rest
  of such a day a slow or failed call got no fallback call, so its late and failed calls are
  not those of a day with the fallback. 2026-12-16 and 12-17 are read against the ceiling
  they had (`fallbackMaxOn`), in a sentence of their own: "The fallback ceiling of 6,000 a
  day was reached ! on 12-17." The five shown school days all fall on or after
  12-16 from the check-in of Wed 2027-01-06, the winter break lying between; until then the
  fallback's own days are in `llm_by_day` of `--json`), server denials, element reports, cost, function
  calls (the database count
  for Netlify's billing period through the last finished UTC day, and a projection to the
  period's end: each day left at the median of the last 5 school days, or of the last 4 other
  days for a weekend or closure; "!" only when the projection passes the 2,000,000 allowance),
  data checks (`dataChecksSql`: counts that must be 0, each marked "!" otherwise: corrupt element
  costs, active recipes with a missing or inactive part, bad image/counter/player_days states,
  incomplete challenge days in the next 7, a day being complete with its three step counts and
  three targets that are each an active, costed element, so a target id with no element row is
  a gap; and the largest value in a growing INT4 column, marked past a tenth of the range.
  `elements.steps` is not among those columns: combine saturates it at 2,147,483,647
  (`STEPS_MAX`), so it cannot overflow, and its rows at the cap are counted apart with no mark,
  "; steps at the cap: N rows." Six such rows from one player's chain held the line at "!"
  every day until 2026-12-19, which would have hidden a real overflow elsewhere. One
  statement, which reads the elements table once. If it fails, the rest of the page still
  prints and the line reads "Data checks: could not be read ! (<the error>)."),
  the lab key (daily stats `labkey:*` over the last 7 finished UTC days; the labs those
  redemptions opened, which are the players whose `lab_key_used_at` falls in those days; and
  the moves to a fresh browser by transfer link or lab key over the same days, counted from
  `players.switched_away_at`: "N issued, N redeemed into N labs, N failed tries; N moves to a
  fresh browser (link or key)". Redemptions count uses, not labs or children: the 95 of
  2026-12-08..14 were 25 labs opened again and again. The labs are a floor, since
  `lab_key_used_at` keeps only a lab's last use: one opened in those days and again after
  them is not counted) and "Your school today" (`school:shown` and `school:opened` over the same days: "N loads
  showed the chip, N wall opens (X per 100 loads)"; both count events, not players, so a
  reload is another load and a reopened wall another open). Last come the experiments, each
  one line or a block of its own. First never empty-handed (see "The model call"): one line
  while `NEVER_EMPTY_FROM` is null, else a block with its reads by arm over the complete
  local days since that day (players who combined,
  discoveries per answered combine as a mean over players with the difference and a 95%
  interval, day 0 of activated new players as medians only, the `neh:*` counters and the
  school days left to the next stop date). Day 0 has no means because discoveries and active
  minutes are heavy-tailed: with no treatment at all the two arms' means were about a fifth
  apart (16-29 Nov) while the medians agreed. Once `NEVER_EMPTY_TO` is set (2026-12-18, the
  last local day it was on) its reads stop on that day, the title reads "Experiment: never
  empty-handed (off for everyone after 12-18; final read 12-07 to 12-18, reversal read 12-19
  to 01-16)", and the stop line gives way to "Reversal read, digit 30 with the feature off
  (expected near zero): 12-19 to <last day>, x control, y treatment, difference +d (95%
  interval lo to hi)." (or "no complete local day yet."): the yields statement again, over the
  complete local days of `NEVER_EMPTY_REVERSAL` so far, one query more from the first of them. The counters line reads "Second asks: N made, N
  of them used (X%), N of those for a brand-new element; N first answers kept, N of them with
  no second ask (a slow first answer)". After it comes the not saved experiment (see "Not
  saved"): one line while `SAVE_LAB_FROM` is null or its one query fails ("Experiment: not
  saved is not yet readable (<the error>)." until migration 0014 has made the table
  `forgetful_nets`; the rest of the page still prints), else a block. Its records are the real
  new players created on a network and UTC day that have a row in `forgetful_nets`, whose day 0
  is a complete local day since `SAVE_LAB_FROM` and who combined on it, split by the digit at
  index 28 of the public id: "Since 12-15 on N flagged networks: A control and B treatment
  activated new records." (or "no records yet."), "Holding a lab key: x% control, y%
  treatment, gap +g points (this week's bar: 30% in treatment).", "Opened again by key: a
  control, b treatment.", "Played on a later day within 7 days: x% (a of A) control, y% (b of
  B) treatment, difference +d points (95% interval lo to hi).", the same later days within
  each arm of the Night Jar ("Within the jar's control arm: later day ..." and "Within the
  jar's treatment arm: ..."; the statement groups the records by both arms, and the pooled
  numbers add them up), the same reads over the decision's records alone ("Decision records
  (first days 01-04 to 01-22, networks flagged 12-15 to 12-18): ..." or "none yet", with the
  records not followed for 7 days yet, then within each arm of the jar; from the day after 01-30
  also "Late read", the first days to 02-19), and the rule of the 01-30 read (see the test's
  record under "Not saved"). A later day is a day with a combine among the 7 after day 0. A
  record has
  those 7 days to gain one, so the shares of recent records are still rising, in both arms
  alike. The interval is the normal approximation for two shares (`shareOfArm` into
  `armDifference`), left out until an arm has a share between 0 and 100%. After the first
  week the bar reads "the first week's bar was 30% in treatment". The first lines read every
  record since `SAVE_LAB_FROM`; the statement also groups them by first day and by whether the
  network was flagged 12-15 to 12-18, and the decision's lines are picked out of the same rows.
  Last comes the Night Jar (see "The Night Jar"): one line while
  `NIGHT_JAR_FROM` is null or one of its three queries fails ("Experiment: night jar is not
  yet readable (<the error>)." until migration 0015 has made the table `jars`; its statements
  read `forgetful_nets` too; the rest of the page still prints), else a block under
  "Experiment: night jar (decided on new players of 01-04 to 02-12, read Sat 02-27; futility
  read Sat 01-23)". Two rules hold in the whole block (notes (d) and (e) on `NIGHT_JAR_PLAN`
  say why). *Flagged networks are left out*: on a computer that forgets the lab the jar is
  not shown until the lab is saved (see "The Night Jar"), so the players created on a flagged
  network-day (a row of `forgetful_nets` with their network and UTC day of creation, the
  match the not saved block joins on) are in none of its reads, in either arm; only the
  daily stats `jar:*` behind "refused" and "short" cannot leave anybody out. *A later day
  needs the server's clock*: a player's local day is the device's date, and `jar-open`
  accepts any later one, which a child can reach by changing the device's time zone
  (`resolveDay` takes any date that is today somewhere on Earth). So a later day counts, on
  the jars line and on the cohort's line, only when the last event of that day's
  `player_days` row (`last_at`) came 8 hours or more (`laterHours`) after day 0's first
  event (`first_at`), or after the jar's `set_at`. All three are `now()` on the server, and
  the rule is the same in both arms. First the mechanism, counted
  as it is now over the real treatment players (the digit at index 33 of the public id):
  "Since 12-16: N treatment players with 25+ elements, P planted (x%; this week's bar 40%)."
  N are those with a `player_days` row since `NIGHT_JAR_FROM` whose library holds 25 active
  elements now, which stands for "held 25 on a day they played" (a player who has reset since
  is left out), and P those of them with a row in `jars`; after the first week the bar reads
  "the first week's bar was 40%". Then "Jars: S set, O opened (opened within 6 hours: q); of
  J whose owner combined on a later day, K opened (y%; bar 80%); R players planted again
  after opening (z% of M who opened; bar 60%); refused r of n plantings (v%; bar under 3%),
  short s of o openings (w%)." The jars are every row of such a player, whenever it was
  planted. q is a tripwire: the jars whose `opened_at` is less than 6 hours
  (`tripwireHours`) after their `set_at`. A jar planted late in the evening and opened after
  midnight is among them honestly, so a few mean nothing; many mean that children open the
  jar by moving the device's date, and the mechanism's reads of that week are then of a jar
  that does not wait a night. A later day is a local day after `set_day` with a combine, up
  to today, by the rule above; planted again is a later `seq` than an opened jar's; refused
  and short are the daily stats `jar:*`, every day added up,
  refused as a share of the plantings tried (`jar:set` + `jar:refused`) and short as a share
  of `jar:opened`. Then the metric's cohort
  over the complete local days since `NIGHT_JAR_FROM`: "New players with 20+ discoveries on
  day 0 (A control, B treatment): a later combining day within 7 days x% and y%, difference
  +d points (95% interval lo to hi), adjusted +a points (95% interval lo to hi)." The adjusted
  difference is the rule's (see "The Night Jar"): a fourth statement counts the same players
  by first day, arm, device class, school hours, source class and creation network (the
  network leaves it only as a `dense_rank` number of that run), and `adjustedGap` fits the
  linear probability model on those cells, exactly as on the players (`olsArm`: least squares
  by Cholesky, a column the others fix dropped, the sandwich clustered by network). These are the real
  new players, legacy excluded, who combined on day 0 and made 20 or more discoveries by
  combining that day, counted as the day-0 query of never empty-handed counts them; a later
  day is one of the 7 days after day 0 with a combine, by the rule above; the
  interval is the one of not saved, left out until an arm has a share between 0 and 100%; and
  a player has 7 days to gain a later day, so the shares of recent players are still rising,
  in both arms alike. Then "Day 0 discoveries by combining, median: c control, t treatment
  (treatment +g%; harm screen: within 15%)." over every activated new player of the same
  days, whatever they found, in a statement of its own (on this database `count(DISTINCT
  ...)` beside a percentile returns the row count). In its first week that screen is inside
  ordinary noise: before the jar existed the two arms of digit 33 stood at 48 and 56 (see
  the test's record under "The Night Jar"). Then the decision's cohort so far, the school-day
  first days 01-04 to 02-12 whose follow-up holds 4 school days or more ("Decision cohort so
  far (A control, B treatment): later day x% and y%, raw +d points (95% interval lo to hi),
  adjusted +a points (95% interval lo to hi); planted on day 0 p% (bar 40%), returning owners
  opened o% (bar 80%)." with "!" after the adjusted interval on a harm stop, or "Decision
  cohort: no first day of 01-04 to 02-12 yet."), a line for the first days read apart when
  there are any ("Read apart (under 4 school days in the 7 after day 0: <days>): ..."), a line
  for the pending first days ("Not yet followed (the 7 days after day 0 are not over: <days>):
  N players, not in the decision yet."), and the
  rule in one line ("Rule on Sat 02-27: keep at an adjusted difference of +1.5 points or more,
  if 40%+ of treatment players planted on day 0 and 80%+ of returning owners opened; otherwise
  remove it. Harm stop from Sat 01-23, each Saturday: stop at -2.0 or lower. Adjusted for
  ..."). The rule compares the adjusted difference as the page prints it, to one decimal. The
  opened bar counts the jars set from 01-04 (`decided_later` and `decided_later_opened` in the
  mechanism statement). The block ends with "It is switched off
  now (...)" when the flag is off or the meta row `'jar:off'` exists. Its cohort line reads
  every first day since `NIGHT_JAR_FROM`; the cohort the decision is on is its "Decision
  cohort" line and `night_jar.decided` in `--json` (see `night_jar` below). The cost line counts second asks as model calls, since
  `budget.llm` does not. Fallback calls, corrective retries and the hedges of earlier days
  are in neither its model calls nor its total: when the 7 days have any (`llm:hedged` +
  `llm:retried` + `llm:third` + `llm:corrected`; a stat that does not exist reads as 0, and
  `llm:third` exists for 2026-12-15 alone) the line adds "Extra model calls: N (fallback
  calls from 12-16, which the image cap counts from 12-18; corrective retries from 12-15;
  hedges before), about $X." The clause began "Not counted in that" while no budget counted
  any of them; the OpenAI budget pays for the fallback calls now (see "Images"), and still
  counts no corrective retry and none of the earlier hedges. X prices
  `llm:hedged` and `llm:retried` of the UTC days from 2026-12-16 (`FALLBACK_FROM`) as calls
  to the fallback model, at `FALLBACK_CALL_USD` ($0.0005), and every other call at the price
  of a main call ($0.0001): the same two stats of earlier days, which counted identical
  calls to the main model, the third calls, and every corrective retry. A corrective retry
  that follows an answer of the fallback model goes to that model, and no counter tells it
  from one that goes to the main model, so X reads a little low by those. Under row 8 of
  the school days the page gives the images used of
  each day's cap (see "Images"; the same `imageCapFor`, over the counters it already loads).
  It prints the cap that applied on each day, so it follows the server's rule by date: the
  cap of a UTC day from 2026-12-18 (`FALLBACK_BUDGETED_FROM`, the deploy that put fallback
  calls into the arithmetic) counts, for each of its 7 days from 2026-12-16
  (`FALLBACK_FROM`), `FALLBACK_CALL_WEIGHT` (5) times `llm:hedged` + `llm:retried`, and the
  cap of an earlier day is worked out without them. The weight and the first counted day
  are the check-in's copies of `FALLBACK_CALL_WEIGHT` and `FALLBACK_COUNTED_FROM` in
  `server/ratelimit.ts`: tests keep them equal, and compare the caps from 12-18 with
  `imageCapToday` over the same counters. The images used are
  one line, "images used of 2,000", while no shown day's cap is below `IMAGE_DAILY_CAP`.
  Once model calls have lowered one, the caps get a line of their own ("of the day's image
  cap"), with "!" on a day at the floor of 500, and the cost line ends "OpenAI budget $16.50 a
  day: model calls come first, so the image cap was N on <day>." (the lowest cap shown, on
  its latest day). `-- --json <file>` also writes the data the page is built from
  (`function_calls` by billing period: `period_from`, `period_to`, `period_to_date`,
  `per_school_day`, `per_other_day`, `projected` and `projected_pct`, in place of the old
  calendar-month and 30-day fields; `lab_key.labs`, `lab_key.failed`, `lab_key.moves`,
  `school_today`, the image cap as `days[].image_cap`, `image_cap_by_day`
  for every UTC day through today (its `busiest_model_calls` holds 5 for each fallback call
  in a cap from 2026-12-18) and `cost.image_cap_lowered`, `cost.uncounted_calls` (the extra
  model calls: in neither `cost.model_calls` nor `cost.total_usd`),
  `cost.fallback_calls` (those of them priced at `cost.fallback_call_usd`) and
  `cost.uncounted_usd`, `hedging.fallback` (the window starts on or after `FALLBACK_FROM`),
  `hedging.ceiling_days` (the shown days from `FALLBACK_FROM` that reached the fallback
  ceiling they had),
  the day's `corrected` in `llm_by_day` (the fields for the third call and for uncached
  answers are gone from `hedging` and from the day; the counters of 2026-12-15 are still
  under `stats.llm`), `data_checks`, which
  is `{error}` when the checks could not be read, under
  `never_empty.counters` the keys `new` and `not_asked`, which was `no_time`, and `save_lab`:
  `networks`, each arm's `records`, `keyed`, `opened` and `later` with the two shares,
  `later_difference`, `unread` (the error, when the records could not be read) and `plan`;
  and `night_jar`: `mechanism` with its three shares and `opened_early` (the tripwire: jars
  opened less than `plan.tripwireHours` hours after they were set), `counters` (the four daily stats with
  `refused_pct` and `short_pct`), each arm's `players`, `later`, `planted_day0` (those who
  planted on day 0) and the two shares, `later_difference`, `day0` (each arm's activated new
  players and their median, with `median_gap_pct`), `decided` (the same reads of the arms
  over the school-day first days 2027-01-04 to 2027-02-12 that the decision is on, and again
  within each arm of never empty-handed as `never_empty_control` and
  `never_empty_treatment`), `cohort_days` (the cohort by first day, arm of the jar and arm
  of never empty-handed, which the futility read's "negative on most cohort days" is read
  from), `switched_off` (the meta row `'jar:off'` exists), `unread` and `plan` (the record,
  with `laterHours` and `tripwireHours`, the 8 and the 6 of the two rules above), and from
  2026-12-19 `later_adjusted` (the adjusted difference with `se`, `errors` ("network" or
  "hc1"), `players`, `clusters` and `columns`), `decided.later_adjusted`,
  `decided.short_follow_up` (the first days read apart, with both arms), `decided.pending`
  (the first days whose follow-up is not over, `days` and `players`) and `rule`
  (`planted_pct`, `opened_pct`, `bars_met`, `keep`, `harm_stop`). Also from 2026-12-19:
  `mixing` (`school_days`, `through`, `wau`, `mau28`, `one_day`, `one_day_pct`),
  `weeks[].mixing_per_school_day`, `data_checks.steps_at_cap`, `never_empty.to` and
  `never_empty.reversal`, and `save_lab.keyed_difference` and `save_lab.by_jar` (both arms of
  not saved and the two differences within each arm of the jar)), and `places` (the place
  lines). Also from 2026-12-19, three short reads after the experiment blocks, each printed
  only once it has data: **Keep** (`keep`: from `KEEP_DOOR_FROM`, the Chromebook new players
  off flagged network-days who reached 15 discoveries by combining on day 0, by arm of digit
  31, from `collectKeep`, three statements of its own; the daily stats `keep:*` added up, with
  Ctrl + D per 100 cards and installs per 100 install offers against their bars; the 'kept'
  share of the treatment arm's return days from 01-04, `keep.returns`; and the outcome,
  `keep.outcome`, on the followed first days 01-04 to 02-12, whole and within each arm of the
  jar, then on every first day, with "!" on a harm stop, then the rule; a later statement that
  fails takes only its own lines away), the **avoid-list
  draw** (`avoid_draw`: `llm:avoid:first|corrected|fizzle:<arm>` added up, corrective retries
  per 100 first questions by arm and treatment's change relative to control, against the ship
  bar of -20%; and `llm:corrected:<kind>` of the latest complete UTC day, with the
  subset_collision share against the draw's 20% gate; while the draw is off and before 01-04,
  "Gate met: switch the draw on ..." or "Gate not met: leave the draw off.", and a "!" line if it
  is still drawn after 01-03) and the **proof-of-work draw**
  (`pow_draw`: `pow:issued|redeemed:<bits>` added up since their first UTC day as the funnel,
  the share redeemed at each difficulty and the fewest bits minus the most with a 95% interval;
  then `pow_draw.decision`, the same on the plan's days alone, the first 15 complete school
  days from 01-04, so neither the winter break nor weekends dilute it; and the rule, which
  reads the decision; new records per network in each arm are read by hand).
  After the page, the four place lines (see "The place ledger").
  `npm run analytics:pull` is the on-demand deep
  dive: GA4, Search Console and Bing into about a dozen JSON files under the gitignored
  `.analytics/`, for a question that needs traffic, funnel or search detail.
  `npm run feedback` (`scripts/analytics/feedback.ts`, read-only, at a follower-read
  timestamp) is the Ask's review: per arm shown, opened, sent, text answers of 15+
  characters, chip-only, dismissed and timed out, the useful-answer and any-answer rates with
  Wilson 95% intervals and the median length; the chips by arm; and the latest answers with
  text (day, arm, device, school, a discoveries bucket, days played, chip, flagged, text), with
  no id of any kind. `--since`/`--until` pick the days, `--arm` one arm, `--flagged` only
  flagged rows, `--blind` hides the arm and shuffles with a fixed seed for tagging, `--json`
  writes it under `.analytics/`. Weekly, since the last review. The check-in's Ask line
  (`ASK_FROM`) has the counters by arm and the real players over the bar now, never any text.
- **Server (ground truth for retention; ad blockers can't hide it).** Migrations 0006 and 0007.
  - `player_days (player_id, day, loads, combines)`: one row per player per **local** calendar day
    with activity (the validated client date, as daily challenges use; rows before 2026-11-09 are
    UTC-dated). Bootstrap counts a load (`touchPlayer`), each server-answered combine counts a
    combine (`countActivity`). Cohort day = a player's first `player_days.day`; a return =
    activity on any of the 7 days after it.
  - `player_days` timing (migration 0009), in the same upsert (`activitySql`, no extra round
    trip): `first_at` / `last_at` = first and latest counted event; `sessions` = 1 + pauses over
    30 minutes; `active_secs` = sum of gaps of at most 5 minutes; `entry` = how the day's first
    bootstrap that sent one was reached (`search` | `direct` | `standalone` | `other`, classified
    client-side from `document.referrer` at page load, never the URL; or `kept`, a page opened
    from a bookmark made while the "Keep" card was open, whose address carried `?b=1`; NULL on a day that began with
    a combine from a tab left open; a resumed-tab refresh counts nothing). Combines the client answers from
    its recipe cache never reach the server, so `active_secs` runs slightly low. Rows begun before
    0009 have no `first_at` and are skipped by timing analyses. The same upsert writes
    `player_days.net` (migration 0012; see "Your school today").
  - Bootstrap `hint` (`BootstrapHint`; each malformed field dropped, never a 400): `touch`
    (`maxTouchPoints > 1`), `standalone` and `entry`. On player creation: `players.acq_touch`
    (with `acq_ua_class = 'mac'` it marks an iPad; `acq_ua_class` itself is unchanged). Any
    bootstrap with `standalone` stamps `players.standalone_at` once, in the `last_seen_at`
    update the load writes anyway. `players.acq_wide` and `acq_prior_local` (also 0009) keep
    their old rows and are not written. Every writer falls back to its pre-0009 statement on
    `undefined_column`, so **apply 0009 before the deploy**; a late migration loses signals,
    never loads, players or combines.
  - `players.acq_*`: first-touch referrer host, landing path and UTM tags, written once at player
    creation. The inline page-head script (`index.html`, `src/shared/pages.ts` → generated
    `public/*.html`) stores `ia:acq` in localStorage on the first page with an external (or no)
    referrer; bootstrap sends it and the server drops anything malformed (never a 400). Shared
    links carry `utm_source=share&utm_medium=social&utm_campaign=share_<surface>` (`shareUrl`).
  - `players.acq_ua_class`: coarse platform of the creating browser (`src/shared/ua.ts`, which
    the client's "Keep" also reads: bot, chromeos,
    android, ios, windows, mac, linux, other, unknown), never the raw User-Agent.
    `players.pow_bits` (migration 0017): the bits of the proof-of-work challenge that created
    the player, 12 or 16 while the proof-of-work draw runs (see "Abuse & cost defenses"); NULL
    before 0017 and for adopted legacy players. The server's own draw, nothing the browser says.
    `players.switched_away_at`: the browser redeemed a transfer code or a lab key for another
    player while this one had nothing in its library beyond the starters, so it was a
    throwaway, typically created moments earlier on the new device. A player that has made
    something is never flagged: it can be a real lab (a shared computer, a visit to a
    classmate's lab) that is played again later, and nothing clears the flag. Player metrics
    exclude both, plus internal players; the school count leaves both out too.
  - Already there: `discoveries.discovered_at` (new elements), `challenge_completions`, `elements.discovered_by`.
  - Model-call corrections and the avoid-list draw (daily stats in `counters`, `stat:<name>:<UTC
    day index>`, written by `invent` in `server/game/combine.ts`; see "The model call"):
    `llm:corrected:<kind>` (why a first answer got its corrective retry; the kinds add up to
    `llm:corrected`), and per arm of the per-call draw `llm:avoid:first:<arm>`,
    `llm:avoid:corrected:<arm>` and `llm:avoid:fizzle:<arm>`, plus the log line
    `[combine] avoid-draw arm=<arm>` (ingredient names = result name) for the 200-name read.
    About calls, not players: nothing about who asked is recorded. The read: corrective
    retries per first ask, treatment against control, and the names of each arm. The
    check-in's "Avoid-list draw" line reads them (see "Reading them").
- **Google Analytics 4** (property `377917905`, stream `G-PYCZGBX322`, production host only,
  `src/app/lib/analytics.ts`). `user_id` = `players.public_id` (random UUID) and the user
  property `legacy_player`, both set right after bootstrap, so a GA export joins to the DB.
  Params are only queryable in GA reports/API once registered as custom dimensions/metrics (not
  retroactive: register on ship day).
  `track()` drops GA4-reserved param names (`source`, `medium`, `campaign`, `page_*`, `user_id`,
  …) because GA reads them as something else; an event param named `source` once re-attributed
  sessions. Key events: `first_combine`, `challenge_complete`.
  Event semantics (count with these in mind):
  - `app_ready`: bootstrap succeeded and the game is playable. `pow` = this load created the
    player (brand-new), `boot_ms` = navigation start to playable (retries and error-screen time
    included), `boot_band` = it bucketed (`<2s`, `2-4s`, `4-8s`, `8-15s`, `15-30s`, `30s+`;
    `latencyBand` in `src/shared/api.ts`), `elements` = library size, `returning_legacy` = this
    load brought a 2023 player's progress over, `wide` = the right panel (challenge card) is on
    screen, `standalone` = installed app.
  - `load_failed`: the boot ended on the error screen (after the automatic retry, if it got one).
    `code` (ApiFailure code, or `network`), `phase` (where it failed: bootstrap1 | pow |
    bootstrap2 | render), `status` (HTTP status, 0 = no response) and `online` (boolean,
    `navigator.onLine`). Share of boots that fail = `load_failed` ÷ (`app_ready` + `load_failed`).
  - `onboarding`: the first-run welcome sheet. `action` = shown | start ("Start mixing", or
    "Start a new lab" on the door of "Not saved") | dismiss (Esc, backdrop, ×) | link
    (`target`; `lab_key` is "Have a lab key?", also on that door), with `secs` open (capped at
    600).
  - `first_tile`: the first tile placed this tab session, `via` = tap | drag.
  - `sheet_open`: a sheet opened, `sheet` = challenges | stats | settings | about | customSort |
    school | saveLab (the Save card of "Not saved").
  - `combine`: a **successful** combine, once per result. `inputs` = how many elements,
    `cached` = answered from the client's recipe cache (no request), `new` = new for this
    player. A failed attempt is `combine_failed` (`code` = ApiFailure code or `network`; `limit` = the server rule that refused, e.g.
    `llm.player`, or `platform` for a bare 429; `retry_s` = the retry hint bucketed `<5` | `5-30` |
    `30-120` | `120+`) instead, so attempts = `combine` + `combine_failed`.
  - `first_combine`: the first successful combine **per browser-tab session** (sessionStorage),
    with `inputs`: an activated session, not once per player. Player activation = new users (or
    `app_ready.pow`) who reach it.
  - `discovery`: a combine whose result is new for this player (`first` = also a world-first).
    `first_discovery` = a **world-first** (no player made this element before), not the player's
    first discovery; it fires alongside `discovery` with `first: true` and carries `rarity` and
    `notable`.
  - `challenge_complete`: once per tier a combine answer ticks on the screen (`tier` =
    easy/hard/expert; `tiersDoneHere`): a tier the answer calls done (`done`) that the loaded
    challenge still shows open, so a completion whose reply was lost is still counted. The
    server dedupes completions on `challenge_completions`, but a second tab or device that
    still shows the tier open counts it again when it makes the target. One player finishing
    all three tiers = 3 events.
  - `share`: `surface` (details/celebration), `outcome` (shared/downloaded/cancelled/failed), `first`.
  - `custom_sort`: a custom sort applied or activated (see "Custom sort"): `kind` (rank |
    groups), `groups` (how many), `from` (where it was picked: typed | example | recent | search |
    select), `size` (library size bucket), `cached` and `outcome` (ok, or the failure code).
    Never the prompt or the group text.
  - `lab_key`: `action` = show (the player's own four words came up) | redeem (typed words
    opened a lab on this browser; it also fires when a player types their own key on their
    own browser, which the daily stat `labkey:redeemed` does not count). Never the words.
  - `school`: `action` = open (the "Your school today" chip was tapped; `sheet_open` with
    `sheet` = school fires too). The chip shows only on school networks, so this counts players
    who looked at their school's wall, against the daily stat `school:shown`.
  - `save_door`, `save_card`, `save_words`, `save_checked`, `save_wrong` (see "Not saved"):
    names only, no params, and only from the treatment arm on a computer that forgets its
    player. `save_door` = the welcome sheet showed its notice and its two buttons; `save_card`
    = the Save card was opened (`sheet_open` with `sheet` = saveLab fires too); `save_words` =
    the four words were shown in the card; `save_checked` = the type-back check passed, so the
    lab counts as saved on that browser; `save_wrong` = it failed. Never the words.
  - `jar` (see "The Night Jar"), from its treatment arm only: `action` = shown (the jar was
    on the workbench, once per browser session) | set (an element was planted and one came
    out) | refused (nothing can grow from the element offered) | open (a ready jar was
    opened, whatever it gave). Never an element name. The elements a jar gives fire no
    `combine` and no `discovery`.
  - `jar_shown` and `jar_planted` (since 2026-12-19; `lib/nightJar.ts`), the Night Jar by
    device, from its treatment arm only, beside `jar`, which they do not replace. Their one
    param is `device`, the device class (`deviceClass` in `lib/analytics.ts`, the rule
    `deviceClassOf` in `src/shared/ua.ts`): the user-agent class the server stores as
    `players.acq_ua_class` (chromeos | android | ios | windows | mac | linux | other | unknown |
    bot), except that a "mac" with a touch screen (`navigator.maxTouchPoints > 1`) is `ipad`,
    as the check-in reads `acq_ua_class` and `acq_touch`. GA's own device category cannot be
    used for this: it files an iPad under "desktop". Never the User-Agent itself.
    `jar_shown` = the jar was drawn on the workbench, once per page load (a jar on the page but
    not drawn, on a phone on its side or under the phone's open library sheet, sends it when
    it is drawn); `jar_planted` = a planting succeeded (the moment of `jar` set; a refused
    element sends none). Planted share by device = users with `jar_planted` ÷ users with
    `jar_shown`, split by `device`: why iPads plant less (25 of 60 against 205 of 352 on
    computers, EXP-8) was not measured before them.
  - `keep_card_shown`, `keep_card_ctrl_d`, `install_offer_shown`, `install_offer_accepted`
    (see "Keep"), from its treatment arm only. `keep_card_shown` = the Chromebook card came up
    (once per player on a browser); `keep_card_ctrl_d` = Ctrl + D or Cmd + D was pressed while
    it was open (once per card); `install_offer_shown` = the install toast came up (once per
    player on a browser); `install_offer_accepted` = its Add button was pressed, with `outcome`
    = accepted | dismissed | failed. The daily stats `keep:*` count the same moments on the
    server, and `keep:kept` the loads reached through a bookmark from the card.
  - `feedback` (since the Ask shipped; `state/ask.ts`, see "The Ask"): `action` = shown (its
    card was on screen: drawn, in view and the page visible, once per card) | open (the sheet
    opened from "Tell us" or "Something else") | chip (it opened from a chip) | sent (an
    answer was stored) | dismiss (with `how` = close | write) | timeout, with `arm` (a-d),
    `device` (`deviceClass()`), `chip` (0-3, on chip and on sent when there was one) and
    `len_band` on sent (0, 1-20, 21-100, 101-300, 301-1000: the player's own words, without the
    chip's). Never the text. Sent with `track`: the once-ness is the store's. Rates by arm
    are read from the table `feedback` (`npm run feedback`), not from GA, which ad blockers thin.
  - `challenge_complete_easy|hard|expert`, `element_combined` and `element_cleared` come from the
    2023 app (replaced 2026-11-06), not this code; they only appear in history.
- **Feed.** The "fresh from the lab" feed (`recentElements`) lists the 20 newest active elements
  whose art is ready, not the raw newest (which almost never had art yet), whose name passes
  `isSchoolSafe` (which fails every `NAME_DENY` name) and whose emoji passes `emojiSafety`
  (`src/shared/schoolSafety.ts`; the emoji shows until the art loads): every player,
  classrooms included, sees what strangers just made. It reads 60 rows from the partial covering index `elements_fresh_idx` (migration 0009;
  without it, a full scan of `elements`) and keeps the newest 20 that pass, cached 60 s per
  instance; a skipped element stays fully playable. The daily stat `feed:hidden` adds up the
  elements skipped on each cache refresh, by name or by emoji, so one that stays among the
  newest is counted again every minute on every instance: it tells whether the filter does
  anything, not how many elements it hid. The details of a feed row the player does not own
  offer "Report this element" (see `POST /api/report`). `schoolSafety.ts` is for the server
  and scripts only: an import from `src/app` would put the whole word list in the game
  bundle, and `schoolSafety.test.ts` fails on one.

## Goals and world-first celebrations (client)

- **Goals** (`MILESTONES` 25, 50, 100, 150, 250, 500, then every 250; `src/app/lib/format.ts`).
  For every player the stats chip shows the library count toward its next goal as a ring and
  "/50" (`TopBar.tsx`), and the Stats sheet and the right panel show "47/50" next to the
  world-firsts count. The Stats
  sheet also gives the world total as a plain number ("Found by all alchemists"). A combine that
  takes the library across a rung shows an inline `milestone` toast ("Goal reached: 50 elements!
  Next goal: 100."), never a modal. The 50 goal toast carries one extra line, once per browser
  (localStorage `ia:labKeyTip`): "Tip: a lab key opens this lab on any computer.", and a "See
  my key" button that opens Stats, where the key card is near the top (its words still show
  only after "Show my lab key"). The screen-reader announcement adds "Your lab key is in Stats."
  On a computer that forgets its player, while the lab is not saved, the 25 and 50 goal toasts
  carry "This computer may forget your lab when you sign out." and a "Save my lab" button
  instead (see "Not saved"); the lab key tip of the 50 goal is then not used up. On a page
  whose workbench has a Night Jar, the 25 goal toast carries "New in your lab: the Night
  Jar.", with no button. Where that save line is due there is no jar and no line about it:
  the jar is not shown on a computer that forgets a lab that is not saved (see "The Night
  Jar"). A goal that the jar's own new elements reach gets its toast after the last of them.
- **The card's first 0.7 s** (`GRACE_MS` in `CelebrationCard.tsx`) ignore presses, which were meant for the
  board; Escape always closes. Focus starts on "Keep playing", never Share. GA `first_card_closed` (secs).
- **World-firsts** (`chooseCelebration`, `features/workbench/celebrate.ts`). A fixed rule: the
  full-screen "First discovery" card for the tab's first world-first of each local day (sessionStorage
  `ia:wfSeen`), for notable names and for epic and legendary finds; an inline gold `first` toast
  for every other world-first. Either way the tile keeps its gold seal and Share stays in its
  menu.

## Testing

- Unit: Vitest (`*.test.ts`) for names, rarity, dates, PoW, recipe keys, rate-limit math.
- E2E: Playwright against `netlify dev` with `AI_MODE=mock` and `DB_SCHEMA=alchemy_e2e`
  (seeded by `scripts/seed-e2e.ts`; never the production schema). Projects: desktop Chrome,
  Pixel 7, iPhone 15 and iPad (Chromium device emulation with real CDP touch drags), plus
  WebKit iPhone for layout screenshots. Includes a returning-legacy-player journey that
  first installs a CRA-style service worker and legacy localStorage on the same origin. The
  adopt-once journey (`e2e/legacy-claim.spec.ts`) binds a legacy player in one browser, gets a
  copy of the elements only in another, and re-adopts with the first browser's claim token.
  `e2e/lab-key.spec.ts` opens a lab on a fresh device with its four words and meets the reset
  pause; `e2e/school-today.spec.ts` checks the chip and the wall, then a classmate in a fresh
  browser reports a wall element they do not have (the E2E env sets `SCHOOL_MIN_FLEET=1`,
  since every test shares one address); `e2e/layout.spec.ts` also fits the top bar on a
  360 px phone with the chip showing.
  `e2e/save-lab.spec.ts` is "Not saved": the e2e server never flags the test network, so each
  test rewrites the bootstrap answers to say `saveLab: {arm, forgets}`. Treatment gets the
  door, the pill from 1024 px and the Save card (an answer on a hidden page shows no word, a
  closing card keeps its step, the right words in the wrong order and a misspelt word that is
  not on the list both get "Not quite. Look again.", the right words save the lab), then a
  fresh browser opens the lab at the door with no confirm step and gets the welcome back; on
  every device the 25 goal toast opens the card, which sits at the top of a touch screen while
  its boxes are up; control on the same computer is today's game; and the bar holds the pill
  beside the school chip.
- The Night Jar asks no model, so it needs no mock. `server/game/jar.test.ts` pins the pure
  part of the pick rule and the text of its statements, and `server/game/player.jar.test.ts`
  runs the two actions over an in-memory world that answers each statement with what it
  means. In the client: `lib/nightJar.test.ts` (the copy, the decisions and the GA events by
  device; `src/shared/ua.test.ts` the device class),
  `features/workbench/dropKind.test.ts` (off the jar, a drop does what it did before the jar
  existed), `features/workbench/actions.jar.test.ts`, `state/canvas.test.ts` (tiles keep out
  from under the jar's box) and `styles/jar.test.ts` (the sheet touches nothing but the jar,
  sits under the tile layer and holds still under reduced motion). The check-in block is in
  `scripts/analytics/checkin.test.ts`, which also pins its two rules in the text of the
  statements: a later day counts 8 hours on by the server's clock, and no player of a
  flagged network-day is read. For the e2e world the seed paints eight more elements
  from the start (`JAR_PAIRS` in `scripts/seed-e2e.ts`), because a jar gives only elements
  whose art is ready, and wipes `jars` with the players.
  `e2e/night-jar.spec.ts` is the jar on every device. The arm is a digit of the player's
  random id, so each test opens fresh browsers until one is in the arm it needs, and it makes
  a library of 25 through the API. A jar opens on a later local day, so the browser's clock
  is set to one of two days that the server takes as today (the move the check-in's tripwire
  is there for: run on the e2e schema on 2026-12-15, it read all 6 opened jars as "opened
  within 6 hours" and none as a later day). Treatment: no jar at 24; at 25
  the goal toast carries the jar's line and the jar is there; a barren element will not grow;
  a planted one gives one element at once and, a day later, up to three more; a tile dragged
  onto the jar is planted while every other drag does what it did; a jar request answered
  404 takes the jar off the workbench and play goes on, and a reload has it back. Control: no
  jar at 24, at 25 or after, and the goal toast is today's. A layout test fits the jar on a
  360 px phone and on its turned workbench, clear of the hint, the toolbar and every tile; on
  the phone its two caption lines show, whole and inside its box, and the box is a tap of 100
  by 90 px or more. A recording `gtag` stands in for Google Analytics, which is not loaded on
  localhost: the `jar` events are checked, `jar_shown` and `jar_planted` once each with their
  `device`, and that the jar's elements fire no `combine`. `styles/jar.test.ts` pins the
  caption at every width, the box and the phone's hint below the jar.
- The Ask: `server/game/feedback.test.ts` (the scrub's removals and keeps, the 1,000-character
  cap, the bar and the statement text), `server/game/player.ask.test.ts` (the three actions
  against an in-memory table: one row, `first: false` after, the arm from the public id, 404s,
  the scrubbed body, chip-only, 400s), `bootstrap.test.ts` (no query below the gate or on a
  refresh, every bar short by one, a failed read), `arm.test.ts` (digit 29, the mod-4 map, the
  split), `lib/ask.test.ts`, `state/ask.test.ts` (arming, the calm spell against every busy
  signal, the row before the card, the 45 s timeout only while untouched, the sheet that never
  closes, no text in GA), `styles/ask.test.ts`, the check-in's block and
  `scripts/analytics/feedback.test.ts` (Wilson, no id columns). `e2e/ask.spec.ts` rewrites
  bootstrap answers to carry `ask` and stubs the ask-* actions, with `performance.now()` read
  185 s later for the Ask's own calls (the 6 s of calm pass in real time): a chip answer sent and no second card after a reload, Close
  final, nothing on the first day or during a celebration, and (against the real server) a
  player under the bar refused with 404 and never shown the card; a layout test snapshots the
  card and the sheet on a phone.
- Mock sort hooks (`server/ai/mock.ts`, AI_MODE=mock): a rank prompt or a group containing
  `mock unavailable` throws `AiUnavailable` (503), `mock slow` answers after 2.5 s, and
  `mock partial` sends every third element to `retry`. Live Jev is checked only by the manual
  `npx tsx scripts/jev-smoke.ts` and the sort eval `npm run eval:sort` (labelled rank and groups
  cases, cached, with a spend cap; never `*.test.ts`, so `npm test` never spends money).

## Environment

| Var | Purpose |
|---|---|
| `DATABASE_URL` | CockroachDB connection string (`sslmode=verify-full`). |
| `OPENAI_API_KEY` | LLM + images. |
| `TYPESAFE_API_KEY` | Jev (custom library sort). Set it in the Netlify site environment with Functions scope. |
| `SESSION_SECRET` | ≥32 random bytes (hex/base64) for cookies, PoW salts, transfer codes, IP hashing. |
| `DB_SCHEMA` | `alchemy` (default) or `alchemy_e2e`. |
| `AI_MODE` | `live` (default) or `mock` (forbidden in production). |
| `LLM_DAILY_CAP`, `IMAGE_DAILY_CAP`, `PLAYER_DAILY_CAP`, `JEV_DAILY_CAP`, `POW_BITS` | Optional overrides. Defaults (`server/env.ts`): 200,000, 2,000, 20,000, 2,500,000 and 16. |
| `OPENAI_DAILY_USD` | Optional override, default 16.5: OpenAI dollars per UTC day for model calls and images together. Model calls come first, a fallback call counting as five, and the day's image cap is what they leave, between 500 and `IMAGE_DAILY_CAP` (see "Images"). A value that is not a positive number is ignored. The check-in reads it from `.env`, so keep that equal to the Netlify setting. |
| `SCHOOL_MIN_FLEET` | Tests only (`env.schoolTestFleet`); **honoured only when `DB_SCHEMA` is exactly `alchemy_e2e`**, and never when `CONTEXT=production`. When set there, a network counts as a school once that many players have combined on it today, whatever the weekday and their devices, and the school lookups are not cached. The E2E env sets `1`; unset, or any other schema, is the real rule (see "Your school today"). |
