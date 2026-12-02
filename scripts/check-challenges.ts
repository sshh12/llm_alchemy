// Check that every daily challenge from today on is still valid and solvable in the current world
// (scripts/lib/challenges.ts checkDays):
//   broken (re-picked by --fix): inactive, unreachable (over active 2-ingredient recipes),
//     school-unsafe (name or emoji), unsafe-path (every route within steps + 1 goes through a
//     denied element), art-blocked, challenge-deny (CHALLENGE_DENY), twin-trap (a spelling twin is
//     at least as widely made), not-recognizable and out-of-season.
//   warnings (never re-picked): steps-raised (the target now needs more steps than the row
//     stores, and the stored number is what players see; a purge can do that), tier-order (steps
//     no longer increase easy < hard < expert), score-order, reach-order, gap (weekday expert <
//     hard + 2 steps), steps-range, art-not-ready (easy 3 days out, others 7), twin-near (a twin
//     made by >= 25% as many players for easy, 50% above), near-name (C12). Steps and reach move
//     as the world grows; such a day is still fine to play.
//
// No routine run is needed: run it after a purge or a denylist edit.
//   npm run db:check-challenges                  # read-only report, every stored day from today
//   npm run db:check-challenges -- --fix         # also re-pick broken days after the frozen window
//   npm run db:check-challenges -- --fix --fix-from=2026-12-01
//   npm run db:check-challenges -- --days=120    # optional: only days before today (UTC) + 120
// The report, --fix and the exit code cover every stored day from today on (a denylist edit can
// break a day years out). --days=N narrows all three and prints how many later days it skipped.
//
// The report reads ONE read-only snapshot (the same inputs as generate-challenges: active world,
// fresh steps, reach as of now). It never needs a planning-sized cohort or full pools
// (prepareContext): on a fresh schema it still lists broken days, with a warning.
// --fix re-picks only the broken days strictly after the write-frozen day
// (generate-challenges APPLY_FREEZE_MARGIN_MS), in ONE generate-challenges --replace-generated
// --only=... run (one plan + one transaction: it refuses frozen days and days with completions,
// and records the old row in meta.replaced). It re-picks the WHOLE row, so good tiers on a broken
// day change too. Broken days in the frozen window are only reported.
import "./lib/env.ts";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { addDays, isDay, utcDay } from "../src/shared/dates.ts";
import { BROKEN_PROBLEMS, brokenDays, checkDays, liveWindow, repickDeadline, splitRepickable, type Problem } from "./lib/challenges.ts";
import { createPool, resolveSchema } from "./lib/db.ts";
import { prepareContext, readSnapshot, writeFrozenThrough } from "./generate-challenges.ts";

const WARNINGS: Problem[] = ["steps-raised", "tier-order", "score-order", "reach-order", "gap", "steps-range", "art-not-ready", "twin-near", "near-name"];

const { values } = parseArgs({
  options: { fix: { type: "boolean" }, "fix-from": { type: "string" }, schema: { type: "string" }, days: { type: "string" } },
});
const schema = resolveSchema(values.schema);
const now = new Date();
const today = utcDay(now);
const { firstLive, lastLive, frozenThrough } = liveWindow(now);
const days = values.days === undefined ? null : Number.parseInt(values.days, 10);
if (days !== null && !(days > 0)) throw new Error("--days must be a positive integer");
const until = days === null ? null : addDays(today, days); // exclusive
const fixFrom = values["fix-from"];
if (fixFrom !== undefined && !isDay(fixFrom)) throw new Error("--fix-from must be YYYY-MM-DD");

const pool = createPool(2);
try {
  const snap = await readSnapshot(pool, schema, now);
  const prep = prepareContext(snap);
  if (prep.smallCohort) console.warn(`WARNING: ${prep.smallCohort} The checks below still run; reach-based ones are noise.`);
  const rows = snap.stored.filter((r) => r.day >= firstLive && (until === null || r.day < until));
  const unchecked = until === null ? 0 : snap.stored.filter((r) => r.day >= until).length;
  const name = (id: string) => prep.names.get(id) ?? `#${id}`;

  const missing: string[] = [];
  const last = rows.at(-1)?.day ?? firstLive;
  const byDay = new Set(rows.map((r) => r.day));
  for (let d = firstLive; d <= last; d = addDays(d, 1)) if (!byDay.has(d)) missing.push(d);

  const issues = checkDays(rows, prep.ctx, { today });
  const broken = brokenDays(issues);
  const { fixable, frozen } = splitRepickable(broken, now);
  const gens = new Map<string, number>();
  for (const r of rows) gens.set(r.generator ?? r.source, (gens.get(r.generator ?? r.source) ?? 0) + 1);

  console.log(
    `[${schema}] ${rows.length} challenge days from ${firstLive} to ${last}${until ? ` (--days=${days}: before ${until}; ${unchecked} later stored day(s) NOT checked)` : ""}; ` +
      `live window ${firstLive}..${lastLive}, frozen through ${frozenThrough}; generators: ${[...gens].map(([g, n]) => `${g} ${n}`).join(", ")}`,
  );
  console.log(`  missing days: ${missing.length}${missing.length ? ` (${missing.slice(0, 10).join(", ")}${missing.length > 10 ? ", ..." : ""})` : ""}`);
  const line = (ps: readonly Problem[]) => ps.map((p) => `${p} ${issues.filter((i) => i.problem === p).length}`).join(", ");
  console.log(`  broken: ${line([...BROKEN_PROBLEMS])}`);
  console.log(`  warnings: ${line(WARNINGS)}`);
  console.log(`  -> ${broken.length} broken day(s): ${fixable.length} re-pickable (after ${frozenThrough}), ${frozen.length} frozen`);

  if (broken.length) console.log(`\n  broken days (re-pick deadline = D-2 10:00 UTC):`);
  for (const day of broken) {
    const why = issues.filter((i) => i.day === day && i.severity === "broken");
    const when = day <= frozenThrough ? "FROZEN" : `fix by ${repickDeadline(day).toISOString().slice(0, 16).replace("T", " ")} UTC`;
    console.log(`    ${day} [${when}] ${why.map((i) => `${i.tier} ${name(i.id)}: ${i.problem} (${i.detail})`).join("; ")}`);
  }
  const raised = issues.filter((i) => i.problem === "steps-raised");
  if (raised.length) {
    console.log(`\n  steps-raised (players see the stored number; --fix leaves these alone):`);
    for (const i of raised) console.log(`    ${i.day} ${i.tier} ${name(i.id)}: ${i.detail}`);
    const open = splitRepickable([...new Set(raised.map((i) => i.day))], now).fixable;
    if (open.length) console.log(`    a re-pick stores new targets with their current steps: npm run db:challenges -- --replace-generated --only=${open.join(",")} --reason=steps-raised`);
  }
  const warn = issues.filter((i) => i.severity === "warning" && i.problem !== "steps-raised");
  if (warn.length) {
    console.log(`\n  warning sample:`);
    for (const i of warn.slice(0, 12)) console.log(`    ${i.day} ${i.tier} ${name(i.id)}: ${i.problem} (${i.detail})`);
  }

  if (values.fix) {
    if (frozen.length) console.log(`  NOT fixing ${frozen.length} broken day(s) through ${frozenThrough}: ${frozen.join(", ")}`);
    const writeFrozen = writeFrozenThrough(new Date());
    const late = fixable.filter((d) => d <= writeFrozen);
    if (late.length) console.log(`  NOT fixing ${late.length} broken day(s) that freeze within the write margin: ${late.join(", ")}`);
    const todo = fixable.filter((d) => d > writeFrozen && (!fixFrom || d >= fixFrom));
    if (fixFrom) console.log(`  --fix-from=${fixFrom}: leaving ${fixable.length - late.length - todo.length} re-pickable day(s) before it as they are`);
    if (todo.length) {
      console.log(`  re-picking ${todo.length} day(s) in one plan: ${todo.join(", ")}`);
      execFileSync(
        process.execPath,
        ["--import", "tsx", "scripts/generate-challenges.ts", "--replace-generated", `--only=${todo.join(",")}`, "--reason=check-fix", "--schema", schema],
        { stdio: ["ignore", "inherit", "inherit"] },
      );
      console.log(`  re-picked ${todo.length} day(s); run again to confirm.`);
    }
  }
  process.exitCode = missing.length || broken.length ? 1 : 0;
} finally {
  await pool.end();
}
