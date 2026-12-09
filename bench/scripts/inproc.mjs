import { Bench } from 'tinybench';

import { Stock, StockQueries } from '@pazos-dev/inventory-core';

// Lo que el camino de lectura paga ademas de Postgres, medido sin I/O: mapear la fila a la entidad,
// o pedir la existencia por el caso de uso con un lector falso. La diferencia entre las dos columnas
// es lo que el motor agrega arriba del adaptador, y sirve para leer las tablas de `load`: si `engine`
// tarda 0,9 ms mas que `direct` por llamada y aca el motor cuesta 0,002 ms, el resto es la consulta.

const ROWS = [
  {
    article_id: 'ART-1',
    warehouse_id: 'WH-1',
    lot_id: 'LOT-1',
    location_id: 'LOC-1-1',
    quantity: 42,
  },
  {
    article_id: 'ART-1',
    warehouse_id: 'WH-1',
    lot_id: null,
    location_id: 'LOC-1-2',
    quantity: 7,
  },
  {
    article_id: 'ART-1',
    warehouse_id: 'WH-2',
    lot_id: 'LOT-2',
    location_id: null,
    quantity: 13,
  },
  {
    article_id: 'ART-2',
    warehouse_id: 'WH-1',
    lot_id: null,
    location_id: null,
    quantity: 0,
  },
  {
    article_id: 'ART-3',
    warehouse_id: 'WH-3',
    lot_id: 'LOT-3',
    location_id: 'LOC-3-1',
    quantity: 250,
  },
];

function toStock(row) {
  return new Stock({
    articleId: row.article_id,
    warehouseId: row.warehouse_id,
    lotId: row.lot_id,
    locationId: row.location_id,
    quantity: row.quantity,
  });
}

function toPlainObject(row) {
  return {
    articleId: row.article_id,
    warehouseId: row.warehouse_id,
    lotId: row.lot_id,
    locationId: row.location_id,
    quantity: row.quantity,
  };
}

/** Un lector que ya tiene la existencia construida: aísla el caso de uso del adaptador. */
const reader = { findMany: async () => ROWS.map(toStock) };

function benchOptions(argv) {
  let time = 1000;
  let iterations = 0;

  for (const argument of argv) {
    // `pnpm run inproc -- --time=500` llega con el separador adentro de los argumentos.
    if (argument === '--') {
      continue;
    }

    const [name, value] = argument.replace(/^--/, '').split('=');

    if (name === 'time') {
      time = Number(value);
    } else if (name === 'iterations') {
      iterations = Number(value);
    } else {
      throw new Error(`flag desconocido: ${argument}`);
    }
  }

  if (!Number.isFinite(time) || time <= 0) {
    throw new Error('--time espera milisegundos por tarea');
  }

  if (!Number.isFinite(iterations) || iterations < 0) {
    throw new Error('--iterations espera un entero, 0 para que mande --time');
  }

  return { time, iterations };
}

async function main(argv) {
  const options = benchOptions(argv);
  const bench = new Bench({ ...options, retainSamples: false });

  bench
    .add('row -> plain object (5 filas)', () => {
      const mapped = ROWS.map(toPlainObject);
      return mapped.length;
    })
    .add('row -> Stock (5 filas)', () => {
      const mapped = ROWS.map(toStock);
      return mapped.length;
    })
    .add('StockQueries.get (lector falso)', async () => {
      await StockQueries.get(reader, {
        articleId: 'ART-1',
        warehouseId: 'WH-1',
        lotId: 'LOT-1',
        locationId: 'LOC-1-1',
      });
    });

  await bench.run();

  console.log(
    `tinybench: ${bench.tasks.length} tareas in-process, ${options.iterations || options.time} ` +
      `${options.iterations ? 'iteraciones' : 'ms'} cada una`,
  );
  console.log('');
  console.log(
    ['tarea'.padEnd(34), 'ops/s'.padStart(12), 'p50'.padStart(9), 'p99'.padStart(9), 'p999'.padStart(9), 'muestras'.padStart(10)].join(
      '  ',
    ),
  );
  console.log(
    ['-'.repeat(34), '-'.repeat(12), '-'.repeat(9), '-'.repeat(9), '-'.repeat(9), '-'.repeat(10)].join(
      '  ',
    ),
  );

  for (const task of bench.tasks) {
    const result = task.result;

    if (result.state !== 'completed') {
      console.log(`${task.name.padEnd(34)}  ${result.state}`);
      continue;
    }

    console.log(
      [
        task.name.padEnd(34),
        result.throughput.mean.toFixed(0).padStart(12),
        result.latency.p50.toFixed(3).padStart(9),
        result.latency.p99.toFixed(3).padStart(9),
        result.latency.p999.toFixed(3).padStart(9),
        String(result.latency.samplesCount).padStart(10),
      ].join('  '),
    );
  }

  console.log('');
  console.log('latencia en ms. Sin base de datos: el bench no mide I/O, mide lo que corre en el proceso.');
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
