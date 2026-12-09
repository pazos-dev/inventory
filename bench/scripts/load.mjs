import { InventoryDb } from '@pazos-dev/inventory-postgres';

import { UsageError, help, parseArgs, resolveOptions } from '../src/args.mjs';
import { benchDatabaseUrl, openPool } from '../src/database.mjs';
import { directOperations } from '../src/direct.mjs';
import { runLoad } from '../src/driver.mjs';
import { engineOperations } from '../src/engine.mjs';
import { printSetup, printTable, summarize } from '../src/report.mjs';
import { sampleIdentities } from '../src/samples.mjs';
import { seed, seedPlan } from '../src/seed.mjs';
import { explainAll } from '../src/sql.mjs';

// Dos modalidades y un solo driver: `direct` manda el SQL del adaptador y `engine` recorre el motor
// completo. La diferencia entre las dos tablas es lo que cuesta el motor sobre el mismo Postgres.
async function main(argv) {
  const parsed = parseArgs(argv);

  if (parsed.help) {
    console.log(help());
    return;
  }

  const options = resolveOptions(parsed);
  const plan = seedPlan(options);
  const poolSize = options.concurrency + 2;

  const url = await benchDatabaseUrl();
  const seeder = openPool(url, 2);
  let db = null;
  let loadPool = null;

  try {
    const seeding = await seed(seeder, plan, { reseed: options.reseed });
    const samples = await sampleIdentities(seeder, { ...options, rows: plan.rows });

    printSetup({ mode: options.mode, plan, seeding, options, samples, url, poolSize });

    if (options.explain) {
      await explainAll(seeder, {
        keys: samples.keys.slice(0, options.keys),
        pairs: samples.pairs.slice(0, options.keys),
        articleId: samples.articles[0],
        warehouseId: samples.warehouses[0],
      });
      return;
    }

    let operations;

    if (options.mode === 'direct') {
      loadPool = openPool(url, poolSize);
      operations = directOperations({
        pool: loadPool,
        samples,
        keys: options.keys,
        operations: options.operations,
      });
    } else {
      db = InventoryDb.connect({ connectionString: url, max: poolSize });
      operations = engineOperations({ db, samples, operations: options.operations });
    }

    const result = await runLoad({
      operations,
      concurrency: options.concurrency,
      durationSeconds: options.durationSeconds,
      iterations: options.iterations,
    });

    printTable(summarize(result));
  } finally {
    await db?.close();
    await loadPool?.end();
    await seeder.end();
  }
}

main(process.argv.slice(2)).catch((error) => {
  if (error instanceof UsageError) {
    console.error(`${error.message}\n\n${help()}`);
  } else {
    console.error(error);
  }

  process.exitCode = 1;
});
