// Set first_makers from the discoveries table ("Others made yours", server/game/made.ts).
//
//   npx tsx scripts/backfill-makers.ts --dry-run          # counts only
//   npx tsx scripts/backfill-makers.ts                    # writes
//   npx tsx scripts/backfill-makers.ts --schema=alchemy_e2e
//
// Run once after the deploy that starts counting. Safe to run again: it sets each count to what
// the discoveries say (a few combines landing during the run can be missed or left as they are).
import "./lib/env.ts";
import { parseArgs } from "node:util";
import { isMain, runMain } from "./lib/cli.ts";
import { chunk, createPool, fmt, resolveSchema, retrying } from "./lib/db.ts";

const BATCH = 2_000;

if (isMain(import.meta.url)) {
  runMain(async () => {
    const { values } = parseArgs({ options: { schema: { type: "string" }, "dry-run": { type: "boolean" } } });
    const schema = resolveSchema(values.schema);
    const pool = createPool(4);
    try {
      const { rows } = await pool.query<{ id: string; makers: string }>(
        `SELECT e.id, count(*) AS makers
           FROM ${schema}.elements e
           JOIN ${schema}.discoveries d ON d.element_id = e.id
          WHERE e.discovered_by IS NOT NULL AND e.status = 'active' AND d.source = 'combine' AND d.player_id <> e.discovered_by
          GROUP BY e.id`,
      );
      const total = rows.reduce((n, r) => n + Number(r.makers), 0);
      console.log(`[${schema}] ${fmt(rows.length)} world first(s) made by others, ${fmt(total)} time(s) in all.`);
      if (values["dry-run"]) return;
      const batches = chunk(rows, BATCH);
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          for (let b = batches.shift(); b; b = batches.shift()) {
            const rowsNow = b;
            await retrying("makers upsert", () =>
              pool.query(`UPSERT INTO ${schema}.first_makers (element_id, makers) SELECT * FROM unnest($1::INT8[], $2::INT8[])`, [
                rowsNow.map((r) => r.id),
                rowsNow.map((r) => r.makers),
              ]),
            );
          }
        }),
      );
      const after = await pool.query<{ n: string; s: string }>(`SELECT count(*) AS n, coalesce(sum(makers), 0) AS s FROM ${schema}.first_makers`);
      console.log(`first_makers now holds ${fmt(Number(after.rows[0]!.n))} row(s), ${fmt(Number(after.rows[0]!.s))} in all.`);
    } finally {
      await pool.end();
    }
  });
}
