// Los flags de las dos modalidades son los mismos a proposito: la comparacion entre `direct` y
// `engine` solo vale si lo unico que cambia es el camino, no la carga.

/** Operaciones que cada modalidad sabe correr, con su peso por defecto de 1. */
export const OPERATIONS = {
  direct: ['findMany', 'findByPairs', 'findByArticle', 'existsInWarehouse'],
  engine: [
    'get',
    'levels',
    'register-in',
    'register-out',
    'register-transfer',
    'rebuild',
  ],
};

/**
 * Las que corren cuando no se pasa `--ops`.
 *
 * `rebuild` queda afuera del modo `engine`: no es una llamada de peticion y respuesta como las otras
 * —una sola corrida tarda segundos, no milisegundos— y ademas toma las tablas del historial y su
 * proyeccion en exclusiva, asi que mezclarla con las operaciones de registro no mediria ni la
 * reconstruccion ni el registro, y su latencia arruinaria los percentiles de las demas. Se pide con
 * `--ops=rebuild`.
 */
export const DEFAULT_OPERATIONS = {
  direct: OPERATIONS.direct,
  engine: ['get', 'levels', 'register-in'],
};

export const DEFAULTS = {
  mode: 'direct',
  rows: 100_000,
  quantity: 0,
  movements: 0,
  articles: 2000,
  warehouses: 8,
  keys: 10,
  concurrency: 1,
  duration: 10,
  iterations: 0,
  ops: null,
  weights: null,
  explain: false,
  reseed: false,
  help: false,
};

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { ...DEFAULTS };

  for (const argument of argv) {
    // `pnpm run load -- --flag` llega con el separador adentro de los argumentos.
    if (argument === '--') {
      continue;
    }

    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }

    if (!argument.startsWith('--')) {
      throw new UsageError(`argumento inesperado: ${argument}`);
    }

    const equals = argument.indexOf('=');
    const name = equals === -1 ? argument.slice(2) : argument.slice(2, equals);
    const value = equals === -1 ? true : argument.slice(equals + 1);

    switch (name) {
      case 'mode':
      case 'ops':
      case 'weights':
        options[name] = text(name, value);
        break;
      case 'rows':
      case 'quantity':
      case 'articles':
      case 'warehouses':
      case 'keys':
      case 'concurrency':
      case 'duration':
      case 'iterations':
      case 'movements':
        options[name] = integer(
          name,
          value,
          name === 'duration' || name === 'iterations' || name === 'movements' || name === 'quantity'
            ? 0
            : 1,
        );
        break;
      case 'explain':
      case 'reseed':
        options[name] = boolean(name, value);
        break;
      default:
        throw new UsageError(`flag desconocido: --${name}`);
    }
  }

  return options;
}

/** Valida lo parseado y arma la lista de operaciones con sus pesos. */
export function resolveOptions(options) {
  if (!Object.hasOwn(OPERATIONS, options.mode)) {
    throw new UsageError(`--mode tiene que ser direct o engine, no ${options.mode}`);
  }

  // Sin ninguna de las dos cotas, el driver no tendria cuando parar.
  if (options.duration === 0 && options.iterations === 0) {
    throw new UsageError('--duration=0 necesita --iterations para acotar la corrida');
  }

  const available = OPERATIONS[options.mode];
  const names =
    options.ops === null
      ? DEFAULT_OPERATIONS[options.mode]
      : options.ops.split(',').map((name) => name.trim()).filter(Boolean);

  if (names.length === 0) {
    throw new UsageError(`--ops no puede quedar vacio: ${available.join(',')}`);
  }

  for (const name of names) {
    if (!available.includes(name)) {
      throw new UsageError(
        `--ops=${name} no existe en modo ${options.mode}: ${available.join(',')}`,
      );
    }
  }

  // Reconstruir sin historial no mide nada: el historial vacio produce cero existencias y la
  // reconstruccion deja la tabla vacia.
  if (names.includes('rebuild') && options.movements === 0) {
    throw new UsageError('--ops=rebuild necesita --movements: no hay historial que reconstruir');
  }

  return {
    mode: options.mode,
    rows: options.rows,
    quantity: options.quantity,
    movements: options.movements,
    articles: options.articles,
    warehouses: options.warehouses,
    keys: options.keys,
    concurrency: options.concurrency,
    durationSeconds: options.duration,
    iterations: options.iterations,
    operations: weightsOf(options.weights, names),
    explain: options.explain,
    reseed: options.reseed,
  };
}

function weightsOf(text, names) {
  const weights = new Map(names.map((name) => [name, 1]));

  if (text === null) {
    return names.map((name) => ({ name, weight: 1 }));
  }

  for (const entry of text.split(',').map((entry) => entry.trim()).filter(Boolean)) {
    const separator = entry.indexOf(':');
    if (separator === -1) {
      throw new UsageError(`--weights espera nombre:peso, no ${entry}`);
    }

    const name = entry.slice(0, separator).trim();
    const weight = integer('weights', entry.slice(separator + 1), 1);

    if (!weights.has(name)) {
      throw new UsageError(`--weights nombra ${name}, que no esta en --ops (${names.join(',')})`);
    }

    weights.set(name, weight);
  }

  return names.map((name) => ({ name, weight: weights.get(name) }));
}

function text(name, value) {
  if (value === true) {
    throw new UsageError(`--${name} necesita un valor: --${name}=...`);
  }

  return value;
}

function integer(name, value, minimum) {
  if (value === true || !/^\d+$/.test(value)) {
    throw new UsageError(`--${name} necesita un entero, no ${String(value)}`);
  }

  const parsed = Number(value);

  if (parsed < minimum) {
    throw new UsageError(`--${name} tiene que ser ${minimum} o mas, no ${parsed}`);
  }

  return parsed;
}

function boolean(name, value) {
  if (value === true) {
    return true;
  }

  if (value === 'true' || value === '1') {
    return true;
  }

  if (value === 'false' || value === '0') {
    return false;
  }

  throw new UsageError(`--${name} es un flag sin valor`);
}

const HELP_FLAGS = [
  ['--mode=direct|engine', DEFAULTS.mode, 'que se mide: el SQL del adaptador o el motor completo'],
  ['--rows', DEFAULTS.rows, 'existencias sembradas en la base del bench'],
  [
    '--quantity=0',
    '0 = 1..500',
    'unidades por existencia sembrada; 0 deja el reparto de 1 a 500 de siempre',
  ],
  ['--movements', DEFAULTS.movements, 'compras sembradas que explican esas existencias'],
  ['--articles', DEFAULTS.articles, 'articulos distintos sobre los que se reparten las filas'],
  ['--warehouses', DEFAULTS.warehouses, 'almacenes distintos sobre los que se reparten las filas'],
  ['--keys', DEFAULTS.keys, 'claves o pares que pide cada llamada del modo direct'],
  ['--concurrency', DEFAULTS.concurrency, 'trabajadores en vuelo; 1 es la linea de base secuencial'],
  ['--duration', DEFAULTS.duration, 'segundos de carga; 0 la desactiva'],
  ['--iterations', DEFAULTS.iterations, 'total de llamadas; 0 la desactiva'],
  ['--ops', 'las del modo', 'operaciones a correr, separadas por coma'],
  ['--weights', '1 por operacion', 'peso relativo de cada operacion, nombre:peso'],
  ['--explain', DEFAULTS.explain, 'imprime EXPLAIN (ANALYZE, BUFFERS) en vez de correr la carga'],
  ['--reseed', DEFAULTS.reseed, 'vuelve a sembrar aunque el conteo de filas coincida'],
];

export function help() {
  return [
    'Uso: pnpm --filter bench run load -- [flags]',
    '',
    'Flags (entre parentesis el valor por defecto):',
    ...HELP_FLAGS.map(
      ([flag, fallback, description]) => `  ${flag.padEnd(24)} ${description} (${fallback})`,
    ),
    '',
    `  operaciones de direct: ${OPERATIONS.direct.join(',')}`,
    `  operaciones de engine: ${OPERATIONS.engine.join(',')}`,
    `  por defecto engine corre: ${DEFAULT_OPERATIONS.engine.join(',')}`,
    '  rebuild no entra por defecto: tarda segundos y bloquea las tablas, asi que se pide con --ops',
    '',
    'Ejemplos:',
    '  pnpm --filter bench run load -- --mode=direct --rows=200000 --keys=10 --concurrency=10 --duration=10',
    '  pnpm --filter bench run load -- --mode=engine --rows=200000 --concurrency=10 --duration=10 --ops=register-in,get,levels',
    '  pnpm --filter bench run load -- --mode=engine --rows=200000 --quantity=300000 --concurrency=5 --duration=30 \\',
    '    --ops=register-in,register-out,register-transfer --weights=register-in:3,register-out:2,register-transfer:1',
    '  pnpm --filter bench run load -- --mode=engine --rows=200000 --movements=200000 --ops=rebuild',
  ].join('\n');
}
