import { BENCH_COMPANY } from './database.mjs';
import { rotating } from './samples.mjs';
import {
  EXISTS_IN_WAREHOUSE,
  FIND_BY_ARTICLE,
  FIND_BY_PAIRS,
  FIND_MANY,
  findByPairsValues,
  findManyValues,
} from './sql.mjs';

/**
 * El modo `direct` manda el SQL del adaptador por el mismo cliente `pg` y nada mas: no construye
 * existencias, no valida identificadores y no pasa por el motor. Es la mitad "base de datos" de la
 * comparacion con `engine`.
 */
export function directOperations({ pool, samples, keys, operations }) {
  const keyWindow = rotating(samples.keys, keys);
  const pairWindow = rotating(samples.pairs, keys);
  const articleWindow = rotating(samples.articles, 1);
  const warehouseWindow = rotating(samples.warehouses, 1);

  const runners = {
    findMany: async () => {
      await pool.query(FIND_MANY, findManyValues(keyWindow()));
    },
    findByPairs: async () => {
      await pool.query(FIND_BY_PAIRS, findByPairsValues(pairWindow()));
    },
    findByArticle: async () => {
      await pool.query(FIND_BY_ARTICLE, [BENCH_COMPANY, articleWindow()[0]]);
    },
    existsInWarehouse: async () => {
      await pool.query(EXISTS_IN_WAREHOUSE, [BENCH_COMPANY, warehouseWindow()[0]]);
    },
  };

  return operations.map(({ name, weight }) => ({ name, weight, run: runners[name] }));
}
