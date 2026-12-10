import { InventoryDb } from '@pazos-dev/inventory-postgres';

import { UsageError, help, parseArgs, resolveOptions } from '../src/args.mjs';
import { benchDatabaseUrl, BENCH_COMPANY, databaseSize, openPool } from '../src/database.mjs';
import { directOperations } from '../src/direct.mjs';
import { runLoad } from '../src/driver.mjs';
import { engineOperations } from '../src/engine.mjs';
import { REBUILD_PAGE_SIZE, REBUILD_RUNS, measureRebuild } from '../src/rebuild.mjs';
import { printRebuild, printSetup, printTable, summarize } from '../src/report.mjs';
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
  // La reconstruccion se corre aparte del driver: no es una llamada que se repita hasta una cuota,
  // es una operacion que lee el historial entero una vez y termina. Mezclarla con las demas daria
  // una latencia de segundos en la misma tabla que mide milisegundos.
  const rebuild = options.operations.some(({ name }) => name === 'rebuild');
  const driven = options.operations.filter(({ name }) => name !== 'rebuild');

  const url = await benchDatabaseUrl();
  const seeder = openPool(url, 2);
  let db = null;
  let loadPool = null;

  try {
    const seeding = await seed(seeder, plan, { reseed: options.reseed });
    const samples = await sampleIdentities(seeder, { ...options, rows: plan.rows });

    printSetup({
      mode: options.mode,
      plan,
      seeding,
      options,
      samples,
      url,
      poolSize,
      databaseBytes: await databaseSize(seeder),
    });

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
        operations: driven,
      });
    } else {
      db = InventoryDb.connect(
        {
          connectionString: url,
          max: poolSize,
          // La reconstruccion pagina por keyset, asi que ninguna lectura se pasea por el indice; lo que
          // puede pasarse del default de 30 s del adaptador es la escritura entera de la proyeccion en un
          // millon de filas, y cortarla mediria el timeout, no la reconstruccion.
          ...(rebuild ? { statement_timeout: 120_000 } : {}),
        },
        // La empresa es el alcance del motor y se entrega una sola vez, al armarlo. El bench simula
        // una sola, la misma que siembra y por la que filtra el modo `direct`.
        BENCH_COMPANY,
        // El bench se conecta como dueno de las tablas, que es justo el rol que una instancia acotada
        // rechaza: mide el aislamiento de las consultas, no la politica. Lo que la politica tiene que
        // probar lo prueba `tests/isolation-app-role.test.mjs`, con un rol que no es el dueno.
        { applicationRole: 'not-checked' },
      );

      if (rebuild) {
        // Una sola operacion en la corrida es la reconstruccion: `--iterations` pasa a ser cuantas
        // veces se repite, que es la unica forma de medir un millon de movimientos sin esperar tres
        // reconstrucciones de veinte minutos.
        const runs =
          driven.length === 0 && options.iterations > 0 ? options.iterations : REBUILD_RUNS;

        printRebuild({
          results: await measureRebuild({ db, runs }),
          pageSize: REBUILD_PAGE_SIZE,
        });
      }

      operations = engineOperations({ db, samples, operations: driven });
    }

    if (operations.length === 0) {
      return;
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
