# End-to-end tests (Playwright)

The suite drives the real stack: `netlify dev` (Vite SPA + Functions) on port 8888 with
`AI_MODE=mock`, `DB_SCHEMA=alchemy_e2e`, `POW_BITS=8`, `CREATE_IP_HOURLY=1000` and
`SCHOOL_MIN_FLEET=1` (`E2E_ENV` in `e2e/support/env.ts`), against the small deterministic world
that `scripts/seed-e2e.ts` writes into the `alchemy_e2e` schema. It never touches the production
schema `alchemy` (see "Safety").

```
npm run e2e                                   # everything, all projects (~4 min, 3 workers)
npx playwright test --project=desktop-chrome  # one device
npx playwright test e2e/legacy-player.spec.ts # the returning-legacy-player journey
npx playwright show-report e2e/.artifacts/report
```

Environment knobs:

| Var | Effect |
|---|---|
| `E2E_REUSE_SERVER=1` | Use a `netlify dev` already listening on 8888 instead of starting one. It must run the E2E env; the safety guard checks the PoW bits and the world, not the other variables. |
| `E2E_SKIP_SEED=1` | Skip the reseed (fast reruns of tests that don't need a pristine world; "first discovery" tests need a reseed). The seed also applies new migrations to `alchemy_e2e`, so skip it only on a schema that already has them: without 0011 `lab-key` and `reset-progress` get 500s, and without 0012 the school chip never shows. |
| `E2E_WORKERS=n` | Parallel workers (default 3). |

To run against a server you start yourself, give it every variable of `E2E_ENV`:

```
AI_MODE=mock DB_SCHEMA=alchemy_e2e POW_BITS=8 CREATE_IP_HOURLY=1000 SCHOOL_MIN_FLEET=1 BROWSER=none npx -y netlify-cli@27.16.2 dev --port 8888
E2E_REUSE_SERVER=1 npm run e2e
```

`CREATE_IP_HOURLY=1000` lifts the hourly player-creation limit for the one address every test
shares; without it the last tests of a run get `429` on bootstrap. `SCHOOL_MIN_FLEET=1` makes
that address a school as soon as one player has combined today, on any weekday and device, with
the school lookups uncached; without it `school-today` fails with a message that says so. It is
a test-only variable: the server honours it only when `DB_SCHEMA` is exactly `alchemy_e2e`, so
a server on any other schema keeps the real school rule whatever the variable says.

## Projects

| Project | Engine | Emulation | Runs |
|---|---|---|---|
| `desktop-chrome` | Chromium | 1440x900, mouse | everything |
| `pixel-7` | Chromium | Pixel 7 (touch, DPR 2.625) | everything; drags are real CDP touch events |
| `iphone-15` | Chromium | iPhone 15 viewport/DPR/UA, `hasTouch`, `isMobile` | everything; CDP touch drags |
| `ipad` | Chromium | iPad (gen 7) 810x1080, touch | everything; CDP touch drags |
| `webkit-iphone` | WebKit | iPhone 15 viewport/DPR/UA, no touch (WebKit on Windows cannot emulate it) | only tests tagged `@layout` |

## Suites

| Spec | Journey |
|---|---|
| `first-visit` | onboarding, 401 `pow_required` then 200 (PoW in a worker), five starters, the stats chip counting them toward the first goal (its accessible name is "Your elements: 5. Next goal: 25." and `goal-next` reads "/25"), an empty board, dismissal persists across reload |
| `combine-drag` | drag Water to the canvas and Fire onto it: Steam, inputs consumed, "new" toast, library +1; an unknown combo (mock AI): first-ever card |
| `tap-select` | tap to place, tap to select/deselect, tap another to combine (WCAG 2.5.7 alternative) |
| `daily-challenge` | today's easy target from known recipes: tier complete, celebration, persists after reload |
| `library` | search, long-press (touch) / right-click (mouse) quick actions, pin moves to front and persists, unpin |
| `canvas` | clear, undo from the snackbar and the toolbar, tiles back in the same places |
| `reset-progress` | a quick tap does nothing; a 2 s hold resets to the starters; firsts and challenge history kept |
| `legacy-player` | the returning 2023 player (below) |
| `legacy-claim` | (desktop-chrome only; its own seeded legacy user) adopt-once: browser A adopts the legacy player and keeps its claim token (`ia:legacyClaim`, sent before the response); browser B with the same id and inventory gets a new player with a copy of the elements only (no firsts, no history, one `legacy-claimed` notice, no onboarding, nothing dated `now()`); a purge-quarantined (`review`) inventory element stays hidden but is kept in the library (read-only DB check); A with its cookie cleared re-adopts the same player with its token |
| `resilience` | injected `rate_limited` / `budget_exhausted` combines and a rate-limited bootstrap: friendly copy, nothing lost, game recovers |
| `layout` | no horizontal scroll, finger-sized key controls (44 px touch, 24 px mouse), canvas tiles in bounds and uncovered after rotate/resize; when the `school-chip` is showing (any player of the run has combined today) it meets the same size rule and `menu-button` stays on screen. A second test sets a 360 px wide viewport and patches the bootstrap answer to the bar at its fullest (`school.players` 14, a 12-day streak, 1,234 elements): the chip is its icon alone with the count in its accessible name ("14 at school today"), and the brand button, `school-chip`, `challenge-chip`, `stats-chip` and `menu-button` are each at least 44 px, left to right without overlap, ending inside the viewport with no horizontal scroll. Both are `@layout`, so they are the checks of the chip on real WebKit |
| `custom-sort` | "Sort by anything" with the mock scorer (weather words score 850+): rank "weather" puts Cloud/Storm/Rain first, every tile weighed, the details line, and a reload restores the order from the session mirror with no `/api/sort`; a discovery (Water + Earth = Mud) is scored inside `/api/combine` (`sortScore`, no `/api/sort`), or, with `sortScore` stripped, by exactly one batched `/api/sort {ids:[Mud]}`; an injected 503 shows the calm error (after the silent retry) with the Recent order kept and Retry recovers, a 429 shows the countdown; groups Weather/Space: bucket chip counts, a chip filters, starters in Other, the Other switch is "Done" with no request; reverse/clear/re-select make no request (every tile keeps a numeric score, and the order really inverts); a search that finds nothing offers "Rank everything by …" (Matches bucket on, search cleared, the `library-empty` Matches state says so); `@layout`: the sheet and bar fit, 44 px targets, the ✦ peek button on phones |
| `head-meta` | (desktop-chrome only) one title/description of search-friendly length, canonical, Open Graph/Twitter cards; the og:image exists at its advertised URL and size; manifest + every icon resolves as a real image of its declared size; font preloads; `robots.txt`, `llms.txt`, sitemap, `.well-known/ai-catalog.json`; every other sitemap page is a real, indexable, cookie-free page with its own canonical, a unique title/description and resolving og:image, stylesheet, fonts and icons; `/daily` names today's seeded targets; the 2023 `/manifest.json` and `/logo*.png` URLs 301 to the new files |
| `transfer-qr` | (desktop-chrome + iphone-15) Settings shows the code as a QR `/#transfer=<code>` link (~200 px, whole-pixel modules) and Copy link copies it; a fresh device opening it bootstraps, sees the confirm (no onboarding), switches and has player A's library; the hash is gone at once; Cancel keeps the device's player; garbage gets the friendly error with no request; a forged code is refused after Switch; your own link only says you're already that player |
| `lab-key` | (desktop-chrome + iphone-15) Stats shows "Your lab key" with no words until "Show my lab key": four words of 3 to 6 capital letters, the write-down line and "Keep them to yourself: anyone who has these words can open your lab.", never in a toast or the address bar, with focus on the words; Hide (focus back on "Show my lab key"), and closing and reopening the sheet, hide them again; Settings shows the same four words, and a `pagehide` event hides them; a fresh device follows "Have a lab key?" on the welcome sheet (the visible one of its two links: the title line from 640 px, under "Start mixing" below that), types the words (four letters and a tap on the one suggestion, or the whole word in small letters, a wait for the box to read `word`, and Enter), confirms with the transfer confirm, reloads with player A's library and no onboarding; Reset progress on that lab then answers 403 with the paused toast and the library is kept. A second test: on desktop-chrome the welcome sheet's link is wholly inside the viewport as soon as the sheet opens; typing "cat" and tapping the CATNIP suggestion leaves CATNIP in the first box (not CAT) with focus on the second; a word that is not on the list marks its box `unknown` and "Open my lab" stays disabled; four real words that are nobody's key (ZEBRA four times) get 400 and the friendly error with the boxes still filled; four words pasted into the first box replace all four; Cancel keeps the device's player, with one `/api/player` call in all; Settings offers the same entry, Escape closes only the boxes and focus returns to the link |
| `school-today` | (the four Chromium projects; needs `SCHOOL_MIN_FLEET=1` on the server and migration 0012) after a world-first combine and a reload, bootstrap carries `school.players` of at least 1 and the `school-chip` shows with the accessible name "N at school today" and the tooltip "N alchemist(s) is/are mixing at your school today", its words "at school" visible from 768 px (desktop, iPad) and hidden below; the chip, `challenge-chip`, `stats-chip` and `menu-button` meet the size rule inside the viewport with no horizontal scroll; tapping the chip gets 200 from `/api/player` action `school` with `players`, `discoveries` and `firsts` at least 1 and at most 36 elements; `school-summary` reads the count line and `school-wall` is `ready`; the player's own discovery is a `school-tile` with `data-owned="true"` named "<name>, in your library"; tapping it closes the sheet and opens the normal details. Then a classmate, a fresh browser context on the same address that has not combined, gets the chip too, finds the same discovery as a `school-tile` with `data-owned="false"` named by its name alone, opens its details ("Discovered recently by another alchemist") and reports it with "Report this element" and "Not appropriate": `/api/report` answers 200 for `{id, reason: "inappropriate"}` although they do not have the element, and the thanks toast shows |
| `save-lab` | (the four Chromium projects; its `@layout` test on WebKit too) "Not saved". The e2e server never flags the test network, so each test turns the feature on by rewriting every `/api/bootstrap` answer on its way into the page (`saveLab: {arm, forgets}`), and a recording `gtag` stands in for Google Analytics. The same rewrite deletes `jar` from the answer: half of the players made here are in the Night Jar's treatment arm, and this spec tests "Not saved" alone (the two together are in `night-jar`). Treatment: the door on the welcome sheet (`save-door`: the notice `save-notice`, "Have a lab key?" and "Start a new lab", `save-door-start`); from 1024 px the amber `save-pill` "Not saved", reached with Tab, opens `save-card`: `save-step` goes `intro`, `words` (the one `lab-key` request, behind `save-show`), `type` (after `save-wrote`), then `wrong` or `done` (`save-outcome`) from `save-check`, which is enabled from three letters in every box. An answer that comes while the page is hidden puts no word on screen and the next tap needs no request; a closed card keeps its step while it animates out and starts at `intro` again; the right words in the wrong order, and a misspelt word that is not on the word list (sent with Enter), both get "Not quite. Look again." and "Show my lab key"; the right words in small letters save the lab, `save-done` closes the card and the pill is green (`data-saved`) over a reload, with the player's id in `ia:saveLabs` and no word in storage or analytics. Then a fresh browser types the key at the door: the lab opens at once with no confirm step, one `save-welcome` toast, the pill green. A second test, on every device: the 25 goal toast carries the tip and "Save my lab", which opens the card; on a touch screen the card sits at the top while its boxes are up (12 px under the top, centred) and with a mouse it stays centred; a misspelt word gets "Not quite"; once saved, the 50 goal is today's (the lab key tip and "See my key"). Control on the same flagged computer: today's welcome sheet, top bar, key entry and goal toast, and no `save_` event. `@layout`: the pill only from 1024 px, on one line beside the school chip at 1024, 1280 and 1366 px, and the door at 200% zoom (683x384). It makes five players and one redeem per Chromium project, and one player on WebKit |
| `night-jar` | (the four Chromium projects; its `@layout` test on WebKit too) The Night Jar. The arm is a digit of the player's id, so each journey opens fresh browsers until one is in the arm it needs (bootstrap carries `jar` for treatment and nothing for control, checked against the hex digit at index 33 of the id; two tries expected, sixteen allowed, which leaves about one full run in 5,500 without its arm), and makes its library through `/api/combine` with the page's cookies, in rounds of recipes whose ingredients are there. A jar opens on a later local day, so the browser clock is set with `page.clock` to tomorrow for the opening, or to yesterday for the planting where tomorrow has not begun anywhere. What a jar gives depends on the art painted so far, so the names are read from the answers. Treatment journey: no jar at 24 elements; the 25th by hand brings the 25 goal toast with `milestone-tip` "New in your lab: the Night Jar." and no button, and `night-jar` in state `empty`; a tap opens `night-jar-popover`, and Escape, a press on the popover itself and a second tap on the jar each close it; Pottery (which no recipe uses) is refused with "Pottery will not grow. Try another element." and the jar stays empty; Time planted by tap gives one new element (`art` ready, a `new` toast, a tile on the workbench beside the Time tile, which stays) and the toast "Time is growing in the Night Jar. 3 more new elements tomorrow."; a reload keeps the growing jar; the day turns while the tab is open (clock, then a `visibilitychange` event) and the jar is `ready` with the `jar-ready` toast; a tap opens it for three new elements, one `new` toast and one tile each, and the jar is `empty` again; the recorded `jar` events are `shown`, `refused`, `set`, `open`, with one `jar_shown` when the jar appeared and one `jar_planted` for the planting (each with the one param `device`, a device class from `src/shared/ua.ts`), and the page counted one `combine`. Second treatment journey: a 25-element lab has the jar on load; one tile dragged onto another still merges (with a mouse, the drag out of the library too); the merge wins beside the jar: Earth rests just left of it, and Water, held 6 px from its right edge, is let go on Earth with the pointer 4 px inside the jar's box (the margin beside the round jar, at every width), which makes Mud and no request; a tile released 14 px beside the jar is placed clear of it with no request; a tile released on the jar's caption is placed clear of it too, with no request and no popover; released over the round jar (`.nj-orb`) it springs back within 3 px and is planted; dragged onto the growing jar it springs back and the popover says when it is ready; on the next day's load the jar is ready with its toast; with `/api/player` routed to answer the jar actions 404, "Open" gets "The Night Jar is closed for now.", the jar leaves and a combine by tap still works; unrouted, a reload has the ready jar back; then the reply to `jar-open` is lost (the route lets the request reach the server and aborts the answer): "The Night Jar did not answer. Try again.", the jar still ready and the library unchanged; a tap on the jar gets 400, "The Night Jar changed. Take another look." and a refresh bootstrap, and the three elements of the lost reply arrive with a `new` toast and a tile each, the jar `empty`; a reload shows no `new` toast again; with a mouse, a tile dragged from the library onto the empty jar is planted and leaves no tile, and one dragged from the library onto the jar's caption is placed clear of the jar. Control: no `jar` in bootstrap, no jar on the page at 24, 25 (today's goal toast, no `milestone-tip`) or 26 elements, both jar actions answer 404 `not_found`, a tile dragged onto another merges, and no `jar` event is sent. `@layout` (the jar is put on the page by patching the bootstrap answer: `jar` and `stats.mine` 30): at 360x740 the jar is a `<button>` named "Night Jar. Drop an element in.", at least 100 by 90 px (the whole box is the button), on the workbench, clear of the toolbar, the empty-workbench hint (which starts below the jar there) and every tile, with its two caption lines "Night Jar" and "Drop an element in" showing, wholly in view and inside the jar's box (screenshot `caption`), and its popover wholly in view; it is hidden while the library sheet is open; seven tiles and Tidy leave none under it or covered; the same at 740x360 (the rail layout, caption showing, the hint beside the jar) and back; a press on the popover closes it. Two more tests patch the bootstrap answer in the same way and run on the four Chromium projects. "Not saved" with the jar (`jar`, `stats.mine` and `saveLab: {arm, forgets: true}`): in the control arm the 25th element brings today's goal toast with no `milestone-tip` and no jar, at 30 elements on load none either; in the treatment arm the 25 goal toast carries the save tip, not the jar's line, and there is no jar; its "Save my lab" opens the real Save card, and once the four words are typed back the jar is on the workbench at once (`empty`, `data-jar`), and after a reload. The ready toast in a tab that stays open: a jar planted before the first day is ready on load with one `jar-ready` toast; the tab shown again says nothing new; the next day's refresh brings a jar planted on the first day, and a second `jar-ready` toast shows. It makes about six players per Chromium project (two tries per journey), one per project for `@layout` and one each for the two patched tests, and one lab key |
| `ask` | the Ask, with bootstrap rewritten to carry `ask` and a player created 5 days ago, the ask-* actions stubbed and recorded, and `performance.now()` read 185 s later for calls from `state/ask.ts` only (an installed clock would leave the undo snackbar on screen); the 6 s of calm pass in real time: after two new discoveries the card (`ask-dock`, `role=status`) shows arm b's magic wand; a chip opens the sheet with its words and the hint, it never closes by itself, Send records `ask-sent` with the chip and the text and shows the thanks; GA `feedback` (shown, chip, sent) carries no text; a reload shows nothing (`ia:ask`). Close is final, on the load and after a reload. Nothing on the first local day; nothing while a challenge card is open, the card 6 s after it closes. Against the real server, `ask-shown` for a fresh player is 404 and the card never renders. `@layout`: the card and the sheet on a 360 px phone |

Every test also fails on any uncaught page error.

### The returning legacy player

`legacy-player.spec.ts` controls its own origin (`localhost:8890 + project index`):

1. **2023:** `e2e/legacy-fixture/server.ts` serves a fake Create React App build: a precached shell
   whose bundle writes `alchemy:userId` / `elements` / `infomodal:closed` like the old hooks and
   registers a Workbox-like `service-worker.js` (precache `/`, `/index.html`, bundle; cache-first app
   shell for navigations; `clients.claim()`). The test waits until the worker controls the page and
   closes the browser (persistent profile).
2. **v2 goes live:** the fixture server stops and a transparent proxy (HTTP + WebSocket, Host header
   preserved) binds the same port in front of the suite's `netlify dev`, so the browser sees one
   origin switch deployments. The reopened profile navigates as the player would: the first response
   comes from the old worker's cache; the kill-switch `public/service-worker.js` must take over and
   land the tab on v2 with at most one automatic reload, leaving no registrations and no caches.
3. Asserts the legacy payload was sent and adopted, mapped elements present, quarantined ones absent,
   no duplicates, legacy first discovery still credited, legacy history rows in the challenges sheet,
   exactly one non-blocking welcome-back notice (the board is usable without dismissing it), no
   onboarding, and that a second reload sends no legacy payload, imports nothing and keeps the legacy
   keys untouched.
4. The adopted player keeps playing on that origin: a combine through the proxy succeeds, and the
   result is still in the library after a reload.

## Layout

```
playwright.config.ts          projects, webServer (netlify dev), reporters
e2e/global-setup.ts           reseeds alchemy_e2e (npm run db:seed-e2e) + safety guard against the server
e2e/fixtures.json             written by scripts/seed-e2e.ts; consumed, never edited here
e2e/support/env.ts            ports, E2E env, project order
e2e/support/fixtures.ts       zod-validated loader for fixtures.json + recipe-path / unknown-combo helpers
e2e/support/gestures.ts       CDP touch drag / long-press, mouse drag, tap
e2e/support/game.ts           page object: selectors + game flows (incl. custom sort: openSortControls, openCustomSort, applyCustomSort, nextSort, recordSorts; lab key: openStats, labKeyCard, showLabKey, openLabKeyEntry, labKeyBoxes, fillLabKey, submitLabKey)
e2e/support/test.ts           `test` with game/fixtures/device fixtures, screenshots, page-error guard
e2e/support/node-api.ts       Node API client (PoW + bootstrap) used by the guard
e2e/legacy-fixture/           fake 2023 app (index.html, main.legacy.js, service-worker.js) + server/proxy
e2e/*.spec.ts                 the suites
e2e/.artifacts/               screens/<project>/<test>--<step>.png (taken once short animations settle), test-results (traces), report (gitignored)
```

## Safety

- Global setup reseeds with `DB_SCHEMA=alchemy_e2e` forced (the seed itself refuses any other schema),
  then calls the running server's `/api/bootstrap` without a cookie and **aborts the run** unless
  the PoW challenge asks for exactly 8 bits (the server got the E2E env) and the world it reports is
  the small seeded one (it reads `alchemy_e2e`, not the production world).
- Each test is a fresh browser context, i.e. a fresh anonymous player (about 149 players per full
  run, an estimate from the specs; `lab-key` makes three per project, `school-today` two,
  `layout` two and `night-jar` about nine, since it opens browsers until one is in the arm it needs). The E2E env raises the per-IP hourly creation limit (`CREATE_IP_HOURLY=1000`); the daily
  one (`create.ip.day`, 300) still applies, and the reseed clears the e2e counters. A new suite
  that creates players must stay inside that budget: past it, the last tests to run get `429` on
  bootstrap ("Lots of alchemists right now").
- Tests that need a "first discovery" claim a distinct `unknownCombos` entry per project, so projects
  never race: the first-discovery specs take theirs from the start of the list (`unknownCombo`, two
  per project) and `school-today` takes one from the end (index `length - 1 - project index`; it
  needs at least 14 entries), so a new spec must not take from the tail as well. Retries are
  off: a retried first discovery would no longer be first. The same goes
  for legacy players: one can be adopted once per reseed (adopt-once), so a rerun of
  `legacy-player` or `legacy-claim` needs a reseed. Adoption attempts are limited to 10/hour per IP
  (`adopt.ip`); a run uses 8 (one per project in `legacy-player`, four in `legacy-claim`, whose
  second browser also creates one player).
- Every test shares one address, which `SCHOOL_MIN_FLEET=1` turns into a school as soon as any
  player has combined today: from then on nearly every player gets the `school-chip`; below
  600 px the wordmark text gives way to the logo mark while it shows, and below 400 px the chip
  is its icon alone. `school-today` also assumes its world-first stays among the newest 36
  school finds from its combine until its classmate's wall request, some seconds later.
- Lab keys: a run makes 2 redeem tries per project (`labkey.redeem.ip` allows 150 an hour), and
  a lab that a key opened cannot be reset for 24 hours, which `lab-key` asserts on its own
  players only.
- Unseeded runs (`E2E_SKIP_SEED=1`) must not span several days: `lab-key`, `transfer-qr` and
  `save-lab` leave switched-away players on the one address every test shares, and with those
  from three or more days the "not saved" rule could read that address as a network that forgets,
  which puts the door on the welcome sheet of half of every spec's new players. A reseed wipes
  them.
- The Night Jar gives only elements whose art is ready, through recipes that pair the planted
  element with the player's own. The seed paints eight results that pair Time with other elements
  (`jar` in `fixtures.json`), and art that tests paint as they run adds to what a jar can give,
  so `night-jar` reads the names from the answers. It counts on two things a new spec must keep:
  no spec combines one of those `jar` pairs, and no recipe, seeded or made by a spec, uses
  Pottery (the element it plants to see "will not grow"), and none pairs two of the elements its
  25-element lab makes after the four starter pairs into a painted element the lab lacks (the
  jar's second look takes the fourteen it made last).
- One run at a time per machine, even against different servers: every run reseeds the shared
  `alchemy_e2e` schema (deleting the other run's players, so their sessions answer `pow_required`),
  the per-IP creation limit is shared, and the legacy journey binds ports 8890-8893.

## Contract with the app: `data-testid`s

Implemented by the frontend; `e2e/support/game.ts` is the single place that uses them.

| test id | element | attributes / notes |
|---|---|---|
| `app` | app root | `data-ready="true"` once bootstrap succeeded |
| `onboarding` | first-run onboarding | dismiss button `onboarding-dismiss`; never again after dismissal |
| `welcome-back` | one-time notice after a legacy import | non-blocking |
| `legacy-claimed` | one-time notice: the legacy player is bound to another browser, elements were copied | non-blocking toast |
| `toast` | each toast | `data-kind` = `new` \| `error` \| `undo` \| `info` \| `first` (a world-first shown inline instead of the card: one that is not the tab's first of the local day, not notable and not epic or legendary) \| `milestone`; actions are buttons ("Undo") |
| `first-toast`, `milestone-toast` | the body of a `first` toast; of a `milestone` toast (`data-rung`) | |
| `jar-ready` | the toast of a ready Night Jar, "Your Night Jar is ready.", with an "Open" button (it stands in for `toast` on that one toast) | `data-kind="info"`; once for each planting (the jar's `setDay`) on a page load, so a tab that stays open says so again when the next jar is ready, and again when a tile is dropped on a ready jar; opening the jar takes it away |
| `milestone-tip` | the extra line of the 50 goal toast: "Tip: a lab key opens this lab on any computer.", with a "See my key" button that opens `stats-sheet` | once per browser (localStorage `ia:labKeyTip`); no spec reaches 50 elements, so check it by hand or with the dev fake API; in the Night Jar's treatment arm the 25 goal toast carries "New in your lab: the Night Jar." with no button (`night-jar` asserts it); on a computer that forgets a lab that is not saved there is no jar and no line about it, in either "Not saved" arm (the treatment arm has its save tip there) |
| `goal-next`, `stat-goal`, `firsts-count` | the stats chip's "/next goal" (in the DOM at every width, shown from 430 px) and world-firsts count (shown from 480 px, only with at least one); the Stats sheet's goal stat | `first-visit` asserts `goal-next` |
| `quick-action-report`, `report-choices` | "Report this element" in the details menu and its reason choices | shown for the player's own elements, today's targets, and feed or school-wall elements the player does not have |
| `discovery-card` | first-ever discovery card (dialog) | element name + "first" wording |
| `challenge-complete` | challenge-completed card (dialog) | `data-tier` |
| `challenge-chip`, `challenges-sheet` | top bar button and its sheet | |
| `challenge-target` | today's target card | `data-tier`, `data-completed="true\|false"` |
| `challenge-history`, `challenge-history-day` | full history (incl. legacy days) and its rows | `data-day`, `data-completed="easy,hard"` |
| `school-chip` | top bar "Your school today" button, only while bootstrap carried `school` | accessible name "n at school today", `title` "n alchemist(s) is/are mixing at your school today"; it shows "n at school" from 768 px, the count alone below that, and below 400 px its icon only (the count stays in the accessible name); opens `school-sheet` |
| `school-sheet`, `school-wall` | the "Your school today" sheet and its body | `school-wall`: `data-state` = `loading` \| `ready` \| `quiet` (the network is not a school any more; the chip goes) \| `error`, `aria-busy` while loading |
| `school-summary` | the count line: "14 alchemists are mixing at your school today. 212 discoveries, 9 world firsts." | "No discoveries yet." when there are none |
| `school-tile` | an element on the wall (a button that closes the sheet and opens `quick-actions`) | `data-name`, `data-owned="true\|false"`; accessible name "<name>, in your library" when owned, else the name; unowned tiles come first, and their details offer `quick-action-report` too |
| `stats-chip`, `library-count` | top bar stats button; my element count | `data-count="<n>"`; the button's accessible name is "Your elements: n. Next goal: m." (plus " World firsts: k." with at least one) |
| `stats-sheet` | the Stats sheet | holds a `lab-key` card |
| `lab-key` | the "Your lab key" card, in Stats and in Settings | no word is in the DOM until `lab-key-show` is tapped |
| `lab-key-show`, `lab-key-words`, `lab-key-word`, `lab-key-hide` | "Show my lab key"; the `<ol>` of the four words; each word; "Hide" | the first show posts `/api/player` action `lab-key`; the card then also reads "Keep them to yourself: anyone who has these words can open your lab."; closing the sheet hides the words again, and so does `pagehide` or a hidden tab; focus goes to `lab-key-words` after Show and to `lab-key-show` after Hide |
| `lab-key-link` | "Have a lab key?" on the welcome sheet and in Settings (next to "Play on another device") | opens `lab-key-entry`, and gets the focus back when that closes without a key being sent. The welcome sheet holds two, one of them hidden by CSS at any width: in the title line from 640 px, under "Start mixing" below that. Take the visible one, as `openLabKeyEntry` does |
| `lab-key-entry`, `lab-key-box` | the dialog with the four word inputs | each box: `data-state` = `empty` \| `typing` \| `word` \| `unknown`, accessible name "Word n"; text is upper-cased; Enter or a space finishes a word and moves on, but only once the word list (its own chunk) has loaded, so wait for `word` before Enter; a pasted key fills the boxes from that one on; on a touch screen the dialog sits at the top of the screen, clear of the keyboard |
| `lab-key-suggestions`, `lab-key-suggestion` | the list words that start with what was typed in the focused box, up to 8 | the list is `aria-live="polite"`; each: `data-word`; a tap fills the box with that word (after "cat", a tap on CATNIP leaves CATNIP) and moves to the next one, keeping the keyboard up |
| `lab-key-open`, `lab-key-error` | "Open my lab" (disabled until all four boxes hold words of the list); the failure line | error: `role="alert"`; the confirm step reuses `transfer-confirm` |
| `save-door`, `save-notice`, `save-door-start` | "Not saved" (`save-lab`; only while a bootstrap answer said `forgets` and the arm is `treatment`): the block at the top of the welcome sheet, its notice "This computer may forget your lab when you sign out. A lab key brings it back.", and "Start a new lab" | the block also holds the sheet's one `lab-key-link` then ("Have a lab key?", full width); `save-door-start` starts play like `onboarding-dismiss`; with only the starters on the browser a right key opens its lab with no `transfer-confirm` |
| `save-pill` | top bar button "Not saved" / "Saved", from 1024 px only (not rendered below) | `data-saved=""` once the lab is saved on this browser, absent before; accessible name "Not saved: save your lab" / "Saved: see your lab key"; opens `save-card` |
| `save-card`, `save-step` | the Save card (a sheet) and its body | `save-step`: `data-step` = `intro` \| `words` \| `type` \| `wrong` \| `done` \| `saved` (opened from the green pill: it holds a `lab-key` card); the card carries `data-typing=""` on `type`, which on a touch screen puts it at the top of the screen; a closing card keeps its step |
| `save-show`, `save-wrote`, `save-check` | "Show my lab key" (steps `intro` and `wrong`); "I wrote them down" (`words`); "Save my lab" (`type`) | `save-show` posts `/api/player` action `lab-key` once per opening of the card and shows the words as `lab-key-words` / `lab-key-word`, unless the page is hidden when the answer comes; `save-check` is disabled until every `lab-key-box` holds three letters or more (not only words of the list) and checks in the browser, with no request; Enter in the last box does the same |
| `save-outcome`, `save-done` | the result of the check: "Not quite. Look again." (`wrong`) or "Saved. Next time, tap 'Have a lab key?' on the first screen and type these four words." (`done`); "Done" | the outcome takes the focus; `save-done` closes the card |
| `save-welcome` | the toast after a lab key opened a lab on a flagged browser, when that lab's player is in the treatment arm: "Welcome back! Your lab is here: N elements." | `data-kind="info"`; once, on the load that follows the key entry |
| `library`, `library-search` | library scroller, search input | `data-sort-state` = `idle` \| `scoring` \| `ready` \| `error` while a custom sort is on (absent otherwise). When a new custom order lands (epoch) while a tile has focus, focus moves to the first tile (`data-index="0"`) |
| `library-empty` | the library's empty state (grid or phone peek row) | `data-state` = `matches` \| `group` (a custom-sort bucket emptied it) \| `search` \| `pinned` \| `new` \| `firsts` \| `empty`; in the peek row the bucket copy says "Open the library to see everything." |
| `library-tile` | library element | `data-element-id`, `data-name`, `data-pinned`; with a custom sort on: `data-cs` = `pending` \| `rank` \| `group` \| `other`, `data-score` = `0..1000` \| `pending`, `data-group` = `0..7` \| `other` (absent while unscored) |
| `sort-select` | the library sort `<select>` (rail; on phones in the expanded shelf; DOM id `library-sort`) | values `recent`, `az`, `rarity`, `custom` (only once a spec is stored; text `✦ {short}`), `__edit` ("Custom…": opens the sheet, never a sort). A pick (`selectOption`, mouse, touch, the option list) of `__edit` opens the sheet at once; stepping onto it, or onto `custom` while another sort is active, with Arrow/Page/Home/End or type-ahead ("c") only arms it: `data-armed` = `__edit` \| `custom`, the value shows that option, Enter/Space applies it (opens the sheet / applies the stored sort), Escape or blur snaps back to the real sort; nothing is sent to `/api/sort` while armed. Focus lands here after `custom-sort-clear` (keyboard or mouse; a tap leaves focus alone so iOS never pops the picker) |
| `custom-sort-sheet` | "Sort by anything" sheet | on a fine pointer, closing it (Escape, Cancel, Apply) puts focus back on the control it was opened from (`sort-select` or `custom-sort-edit`) |
| `custom-sort-mode` | Rank / Groups radiogroup | child buttons carry `data-mode` = `rank` \| `groups` |
| `custom-sort-input` | rank prompt field | `maxLength` 80; Enter applies |
| `custom-sort-use-groups` | "Looks like a list" hint button | |
| `custom-sort-group`, `custom-sort-remove-group`, `custom-sort-add-group` | group fields (3 empty rows to start; blank rows are dropped), their remove buttons (more than 2 rows only), "+ Add group" (hidden at 8) | |
| `custom-sort-other` | "Put weak fits in Other" switch | `role="switch"`, `aria-checked` |
| `custom-sort-example` | example chips (fill the form, never apply) | `data-example` = `spookiest`, `biggest`, `cutest`, `hottest`, `kitchen`, `ocean`, `dangerous`, `oldest` (rank); `animals-food-weather`, `classical`, `land-sea-sky-space`, `living-nature-made-ideas`, `heroes-villains` (groups; the first and last turn Other on) |
| `custom-sort-recent` | recent sorts (apply and close) | `data-kind` = `rank` \| `groups` |
| `custom-sort-error` | validation message | `role="alert"`; "Describe an order first." / "Add at least two groups." appear after an apply attempt (Apply or Enter), which also focuses the field to fix |
| `custom-sort-loading` | "Loading your library…" (role `status`) while the game is still booting | Apply is disabled and its label has no count meanwhile |
| `custom-sort-apply`, `custom-sort-cancel` | footer buttons | apply: `data-action` = `apply` \| `done` ("Done": only the Other switch changed, no request); enabled for an incomplete form (a tap shows `custom-sort-error`); disabled only while budget-blocked and not cached, or while the library loads |
| `custom-sort-bar` | the active custom sort under the library controls | `data-status` = `idle` \| `scoring` \| `ready` \| `error`, `data-kind` = `rank` \| `groups` |
| `custom-sort-edit` | the lens chip (opens the sheet; DOM id `custom-sort-lens`) | 44 px tall hit area; focus lands here after `custom-sort-retry` (Retry) and after `custom-sort-from-search` (keyboard or mouse only) |
| `custom-sort-matches` | "Matches n" bucket chip (rank) | `aria-pressed` |
| `custom-sort-reverse`, `custom-sort-clear` | reverse (rank only) and turn off | reverse: `aria-pressed` |
| `custom-sort-bucket` | group bucket chips (groups) | `data-bucket` = `all` \| `0..7` \| `other`, `aria-pressed` |
| `custom-sort-message`, `custom-sort-retry` | the bar's one message line and its Retry / Reload / Edit button | `role="alert"` for failures, `role="status"` otherwise |
| `custom-sort-peek` | ✦ button in the phone shelf's peek row (custom sort on) | opens the shelf to half |
| `custom-sort-from-search` | "Rank everything by “q”" in an empty search result | non-compact empty state, query 2–80 chars |
| `quick-actions-custom-sort` | the custom-sort line in the details popover | `#r of n for “label” · Level`, `In {group}`, `In Other · closest: …`, `Weighing for “label”…` |
| `quick-actions`, `quick-action-pin` | long-press / right-click menu and its Pin/Unpin item | |
| `canvas`, `canvas-tile` | play surface; element on it | `data-name`, `data-selected="true\|false"`, `data-pending="true"`; the canvas carries `data-jar=""` while the Night Jar is on it |
| `night-jar` | the Night Jar: a `<button>` at the top right of the workbench, only while bootstrap carried `jar`, the library holds 25 elements, and this is not a computer that forgets a lab that is not saved on it ("Not saved": `ia:saveForgets` set and the player's id not in `ia:saveLabs`) | `data-state` = `empty` \| `growing` \| `ready`; `data-busy=""` while a jar request is out; `data-over=""` while a dragged tile would go into it if released (the pointer over its round orb `.nj-orb` or within 6 px of it, and the tile on no other tile); accessible name "Night Jar. Drop an element in." / "Night Jar. <name> is growing. Ready tomorrow." / "Night Jar. Ready: tap to open."; `aria-expanded` follows its popover. A tap anywhere on the button plants the one selected tile, opens a ready jar, or opens the popover; a single tile released with the pointer over the round orb is offered to it, unless the tile's centre is within the merge radius of another tile (then the two merge); the caption and the margins of the button are not a place to drop. Under the tile layer, so a tile can cover it and never the other way; hidden (CSS `visibility`) while the phone's library sheet is open |
| `night-jar-caption`, `night-jar-popover` | the line under "Night Jar" ("Drop an element in" / "Ready tomorrow" / "Ready: tap to open"), shown at every width (a phone too); the popover of an empty or growing jar | the popover closes with Escape, a press anywhere (on the popover itself too), or a second tap on the jar |
| `canvas-undo`, `canvas-tidy`, `canvas-clear` | toolbar | |
| `menu-button`, `settings-sheet`, `reset-progress`, `reset-confirm` | settings and the hold-to-confirm reset | |
| `transfer-share`, `transfer-qr`, `transfer-code` | Settings transfer block once a code is shown: the QR card (an `<svg>`) and the code text | |
| `transfer-confirm`, `transfer-switch`, `transfer-cancel` | confirm dialog after opening a `/#transfer=<code>` link, and before a typed lab key is redeemed (`SwitchConfirm.tsx`) | title "Continue as another player?" for a link, "Open this lab here?" for a lab key |

## Contract with the seed: `e2e/fixtures.json`

Validated by `e2e/support/fixtures.ts` (the schema there is authoritative): `starters`, `recipes`
(pairs, incl. Water + Fire = Steam), `unknownCombos` (no recipe yet, distinct mock answers; the
schema asks for 8, `school-today` for 14, and its mock answers must pass the school name and emoji filter),
`challenge` (`easy`/`hard`/`expert` for local today ±3, `easyPath`), and `legacyUsers` (one per
Chromium project: `userId`, legacy-shaped `elements`, `expectPresent`, `expectAbsent`,
`firstDiscovery`, `history`; a sixth entry is the adopt-once user of `legacy-claim`), plus
`reviewQuarantined` (a purge-quarantined element that only that sixth user's inventory holds).
The seed also writes `jar` (`planted`, and `recipes`: the pairs whose painted results a Night Jar
with `planted` in it can give). The shared loader does not carry it: `night-jar` reads it from
the file, and needs at least four of those pairs to be makeable from the first twenty `recipes`.
