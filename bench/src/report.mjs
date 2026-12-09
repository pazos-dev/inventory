const INTEGER = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0 });

/** Percentil por rango mas cercano: el indice no se interpola, es la latencia de una llamada real. */
export function percentile(sorted, fraction) {
  if (sorted.length === 0) {
    return 0;
  }

  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));

  return sorted[index];
}

export function summarize(result) {
  const rows = result.stats.map((stat) => {
    const sorted = [...stat.latencies].sort((left, right) => left - right);

    return {
      name: stat.name,
      weight: stat.weight,
      total: stat.total,
      errors: stat.errors,
      firstError: stat.firstError,
      opsPerSecond: stat.total / (result.elapsedMs / 1000),
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      p99: percentile(sorted, 0.99),
      p999: percentile(sorted, 0.999),
    };
  });

  const all = result.stats.flatMap((stat) => stat.latencies).sort((left, right) => left - right);
  const total = result.stats.reduce((sum, stat) => sum + stat.total, 0);
  const errors = result.stats.reduce((sum, stat) => sum + stat.errors, 0);

  return {
    elapsedMs: result.elapsedMs,
    rows,
    total: {
      name: 'total',
      weight: result.stats.reduce((sum, stat) => sum + stat.weight, 0),
      total,
      errors,
      opsPerSecond: total / (result.elapsedMs / 1000),
      p50: percentile(all, 0.5),
      p95: percentile(all, 0.95),
      p99: percentile(all, 0.99),
      p999: percentile(all, 0.999),
    },
  };
}

export function printSetup({ mode, plan, seeding, options, samples, url, poolSize, databaseBytes }) {
  const seeded = seeding.seeded
    ? `sembradas ahora en ${(seeding.elapsedMs / 1000).toFixed(1)} s`
    : 'ya estaban sembradas';

  console.log(`base: ${url}  tamano: ${megabytes(databaseBytes)}`);
  console.log(
    `modo: ${mode}  filas: ${INTEGER.format(plan.rows)}  ` +
      `movimientos: ${INTEGER.format(plan.movements)} (${seeded})  ` +
      `articulos: ${INTEGER.format(plan.articles)}  almacenes: ${plan.warehouses}`,
  );
  console.log(
    `claves: ${options.keys}  concurrencia: ${options.concurrency}  pool: ${poolSize}  ` +
      `duracion: ${options.durationSeconds} s  iteraciones: ${options.iterations || 'sin cota'}`,
  );
  console.log(
    `operaciones: ${options.operations.map(({ name, weight }) => `${name} x${weight}`).join(', ')}`,
  );
  console.log(
    `muestras: ${samples.keys.length} existencias, ${samples.pairs.length} pares, ` +
      `${samples.register.length} identidades de registro`,
  );
  console.log('');
}

const COLUMNS = [
  ['operacion', 18, (row) => row.name],
  ['peso', 5, (row) => String(row.weight)],
  ['llamadas', 10, (row) => INTEGER.format(row.total)],
  ['ops/s', 10, (row) => row.opsPerSecond.toFixed(1)],
  ['errores', 8, (row) => INTEGER.format(row.errors)],
  ['p50', 8, (row) => row.p50.toFixed(3)],
  ['p95', 8, (row) => row.p95.toFixed(3)],
  ['p99', 8, (row) => row.p99.toFixed(3)],
  ['p999', 8, (row) => row.p999.toFixed(3)],
];

export function printTable(summary) {
  const header = COLUMNS.map(([title, width]) => title.padStart(width)).join('  ');
  const rule = COLUMNS.map(([, width]) => '-'.repeat(width)).join('  ');

  console.log(header);
  console.log(rule);

  for (const row of [...summary.rows, summary.total]) {
    console.log(COLUMNS.map(([, width, value]) => value(row).padStart(width)).join('  '));
  }

  console.log('');
  console.log(
    `medido: ${(summary.elapsedMs / 1000).toFixed(2)} s  ` +
      `latencia en ms; percentiles sobre las llamadas que terminaron`,
  );

  const failed = [...summary.rows, summary.total].filter((row) => row.errors > 0);
  for (const row of failed) {
    const first = row.firstError === undefined ? '' : ` — primera: ${row.firstError}`;
    console.log(`errores de ${row.name}: ${row.errors}${first}`);
  }
}

function megabytes(bytes) {
  return bytes === null ? 'sin medir' : `${INTEGER.format(Math.round(bytes / 1024 ** 2))} MB`;
}

/**
 * La reconstruccion se reporta linea por linea y no en la tabla de latencias: no es una llamada que se
 * repita hasta una cuota, es una operacion que lee el historial entero una vez y termina.
 */
export function printRebuild({ results, pageSize }) {
  console.log(`reconstruccion de existencias (StockRebuild.run, paginas de ${pageSize}):`);

  results.forEach((result, index) => {
    console.log(
      `  corrida ${index + 1}: ${INTEGER.format(result.movements)} movimientos aplicados, ` +
        `${INTEGER.format(result.stocks)} existencias escritas, ` +
        `${INTEGER.format(result.calls)} llamadas a listAfter, ${seconds(result.elapsedMs)} ` +
        `(${INTEGER.format(result.movements / (result.elapsedMs / 1000))} movimientos/s)`,
    );
  });

  const last = results[results.length - 1];

  if (last !== undefined) {
    const perMillion = last.movements === 0 ? 0 : (last.calls / last.movements) * 1_000_000;

    console.log(
      `  llamadas a listAfter por millon de movimientos: ${INTEGER.format(Math.round(perMillion))} ` +
        `(piso de ${INTEGER.format(Math.round(1_000_000 / pageSize))}: una por pagina)`,
    );
    console.log(`  memoria: ${megabytes(last.rssBytes)} de RSS del proceso al terminar`);
  }

  console.log('');
}

function seconds(elapsedMs) {
  return elapsedMs < 10_000
    ? `${(elapsedMs / 1000).toFixed(2)} s`
    : `${(elapsedMs / 1000).toFixed(1)} s`;
}
