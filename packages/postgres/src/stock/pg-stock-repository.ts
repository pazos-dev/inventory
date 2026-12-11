import type { CompanyId, StockKey, StockPair, StockRepository } from '@pazos-dev/inventory-core';
import {
  ArticleId,
  LocationId,
  LotId,
  pairIdentity,
  Stock,
  StockVersionConflictError,
  stockIdentity,
  WarehouseId,
} from '@pazos-dev/inventory-core';

import { PgStockReader } from './pg-stock-reader.js';

/** Las columnas de la tabla en el orden en que las escriben los statements y las nombra la fuente. */
const STOCK_COLUMNS =
  '(company_id, article_id, warehouse_id, lot_id, location_id, quantity, version)';

// Siete parametros por fila contra el tope de 65535 de Postgres: se escribe por tandas y una
// reconstruccion grande no choca con el limite en vez de guardarse a medias.
const ROWS_PER_STATEMENT = 1000;
const COLUMNS_PER_ROW = 7;

// La ausencia de fila cuenta como la version cero, asi que la primera escritura de una identidad
// lleva la uno.
const FIRST_WRITE_VERSION = 1;

/** La fila que el statement no escribio: la clave que explica el rechazo y el previo que tenia. */
type RejectedRow = {
  article_id: string;
  warehouse_id: string;
  lot_id: string | null;
  location_id: string | null;
  version: number;
  stored_version: number | null;
};

/** La identidad que guarda la tabla y la version con la que quedo escrita. */
type StoredVersionRow = {
  article_id: string;
  warehouse_id: string;
  lot_id: string | null;
  location_id: string | null;
  version: number;
};

function placeholders(count: number): string {
  return Array.from({ length: count }, (_, index) => {
    const first = index * COLUMNS_PER_ROW;
    return (
      `($${first + 1}::text, $${first + 2}::text, $${first + 3}::text, $${first + 4}::text, ` +
      `$${first + 5}::text, $${first + 6}::int, $${first + 7}::int)`
    );
  }).join(', ');
}

/** Las filas a escribir como una sola fuente con nombre, para los statements de esta tabla. */
function askedRows(count: number): string {
  return (
    `(values ${placeholders(count)}) ` +
    'as asked (company_id, article_id, warehouse_id, lot_id, location_id, quantity, version)'
  );
}

/** Las cuatro columnas de la identidad, comparadas como las compara el indice unico de `stock`. */
function sameIdentity(left: string, right: string): string {
  return (
    `${left}.company_id = ${right}.company_id ` +
    `and ${left}.article_id = ${right}.article_id ` +
    `and ${left}.warehouse_id = ${right}.warehouse_id ` +
    `and ${left}.lot_id is not distinct from ${right}.lot_id ` +
    `and ${left}.location_id is not distinct from ${right}.location_id`
  );
}

/**
 * El unico indice unico de `stock` es `nulls not distinct` sobre esas cuatro columnas: el upsert lo
 * nombra tal cual y encuentra la fila aunque el lote o la ubicacion sean null, sin centinelas.
 *
 * Sin comparacion de version: es la escritura de `replaceAll`, y ahi la version ya viene decidida por
 * la epoca que arma esa reescritura.
 */
function upsertSql(count: number): string {
  return (
    `insert into stock ${STOCK_COLUMNS} select asked.* from ${askedRows(count)} ` +
    'on conflict (company_id, article_id, warehouse_id, lot_id, location_id) do update ' +
    'set quantity = excluded.quantity, version = excluded.version'
  );
}

/**
 * La escritura que compara y escribe en un solo statement, y devuelve la clave que no escribio.
 *
 * El `where` de la fuente deja afuera la fila que no continua su version: no hay fila y la escritura
 * no es la primera, o la fila no esta en `V - 1`. El `where` del `do update` repite la comparacion
 * contra la version que la fila tiene al bloquearla, que es la unica que vale si otra transaccion la
 * movio despues de la foto. Con los dos, ni la identidad que todavia no existe ni la que ya existe
 * pueden pisarse en silencio.
 *
 * La lectura de abajo no se puede separar del statement: `written` no ve lo que escribio y el resto
 * de la consulta tampoco, asi que `stored` es el valor previo de la clave. Por eso el rechazo sale
 * con la clave y las dos versiones exactas en un viaje, y sin ventana entre la comparacion y la
 * escritura.
 */
function compareAndWriteSql(count: number): string {
  return (
    `with asked ${STOCK_COLUMNS} as (values ${placeholders(count)}), ` +
    'written as (' +
    `insert into stock ${STOCK_COLUMNS} ` +
    'select asked.company_id, asked.article_id, asked.warehouse_id, asked.lot_id, ' +
    'asked.location_id, asked.quantity, asked.version ' +
    'from asked ' +
    `where asked.version = ${FIRST_WRITE_VERSION} or exists (` +
    'select 1 from stock stored ' +
    `where ${sameIdentity('stored', 'asked')} and stored.version = asked.version - 1) ` +
    'on conflict (company_id, article_id, warehouse_id, lot_id, location_id) do update ' +
    'set quantity = excluded.quantity, version = excluded.version ' +
    'where stock.version = excluded.version - 1 ' +
    'returning company_id, article_id, warehouse_id, lot_id, location_id' +
    ') ' +
    'select asked.article_id, asked.warehouse_id, asked.lot_id, asked.location_id, ' +
    'asked.version, stored.version as stored_version ' +
    'from asked left join stock stored ' +
    `on ${sameIdentity('stored', 'asked')} ` +
    `where not exists (select 1 from written where ${sameIdentity('written', 'asked')}) ` +
    // Una sola clave alcanza para rechazar el lote, y el orden la vuelve la misma en cualquier corrida.
    'order by asked.article_id, asked.warehouse_id, asked.lot_id nulls first, ' +
    'asked.location_id nulls first limit 1'
  );
}

function valuesOf(company: CompanyId, stocks: readonly Stock[]): unknown[] {
  return stocks.flatMap((stock) => [
    company.value,
    stock.articleId.value,
    stock.warehouseId.value,
    stock.lotId?.value ?? null,
    stock.locationId?.value ?? null,
    stock.quantity.value,
    stock.version,
  ]);
}

function distinctByIdentity(stocks: readonly Stock[]): readonly Stock[] {
  const byIdentity = new Map<string, Stock>();

  for (const stock of stocks) {
    byIdentity.set(stockIdentity(stock.articleId, stock), stock);
  }

  return [...byIdentity.values()];
}

/** La existencia con la version que la fila va a tener: el constructor del dominio la valida. */
function atVersion(stock: Stock, version: number): Stock {
  return new Stock({
    articleId: stock.articleId.value,
    warehouseId: stock.warehouseId.value,
    lotId: stock.lotId?.value ?? null,
    locationId: stock.locationId?.value ?? null,
    quantity: stock.quantity.value,
    version,
  });
}

/**
 * La version que deja una reescritura: la que la reconstruccion conto, o una mas adelante que la
 * guardada.
 *
 * La reconstruccion recalcula la cuenta de escrituras contando el historial, asi que su numero puede
 * volver a uno que un lector ya tenia en la mano: leyo `N` y lleva `N + 1`. Dejar la fila en
 * `stored + 1` pone la epoca por encima de cualquier version que ese lector pueda nombrar, asi que su
 * escritura deja de continuar la fila y `saveMany` la rechaza. El numero calculado se conserva cuando
 * ya esta adelante: la fila guardada solo puede empujar hacia arriba.
 */
function epochVersion(computed: number, stored: number | undefined): number {
  return stored === undefined ? computed : Math.max(computed, stored + 1);
}

/** La clave de la fila guardada: el error la lleva y la epoca la usa para correlacionar. */
function keyOfRow(row: RejectedRow | StoredVersionRow): StockKey {
  return {
    articleId: new ArticleId(row.article_id),
    warehouseId: new WarehouseId(row.warehouse_id),
    lotId: row.lot_id === null ? null : new LotId(row.lot_id),
    locationId: row.location_id === null ? null : new LocationId(row.location_id),
  };
}

/**
 * El lote repartido en rondas de identidades distintas: la ronda `n` lleva la `n`-esima aparicion de
 * cada identidad, en el orden en que llegaron.
 *
 * Un `insert ... on conflict` no puede tocar la misma fila dos veces en un statement (Postgres
 * responde 21000), y desde que la existencia lleva version tampoco alcanza con quedarse con la
 * ultima aparicion: cada una continua la version que dejo la anterior, asi que escribirla sola
 * rechazaria un lote correcto —1 y 2 sobre una identidad nueva— y aceptaria el conflicto que el
 * llamador escribio —dos veces la misma version—. Por rondas, cada statement toca identidades
 * distintas y la version se compara en el orden en que el llamador la mando.
 */
function roundsByIdentity(stocks: readonly Stock[]): readonly (readonly Stock[])[] {
  const occurrences = new Map<string, Stock[]>();

  for (const stock of stocks) {
    const identity = stockIdentity(stock.articleId, stock);
    const seen = occurrences.get(identity);

    if (seen === undefined) {
      occurrences.set(identity, [stock]);
      continue;
    }

    seen.push(stock);
  }

  const rounds: Stock[][] = [];

  for (const seen of occurrences.values()) {
    for (const [index, stock] of seen.entries()) {
      const round = rounds[index];

      if (round === undefined) {
        rounds[index] = [stock];
        continue;
      }

      round.push(stock);
    }
  }

  return rounds;
}

/** El error que explica la fila que el statement no escribio, con la clave y las dos versiones. */
function rejectionOf(row: RejectedRow): StockVersionConflictError {
  const key = keyOfRow(row);

  return row.stored_version === null
    ? StockVersionConflictError.withoutRow(key, row.version)
    : StockVersionConflictError.stale(key, row.version, row.stored_version);
}

/**
 * La clave del bloqueo lleva la empresa adelante: `ALM-1` y `ART-1` son el mismo par en dos empresas
 * y sus registros no tienen por que esperarse. La identidad del par se reusa tal cual, adentro de una
 * lista que la empresa encabeza, asi que dos empresas nunca caen en la misma clave.
 */
function lockKey(company: CompanyId, pair: StockPair): string {
  return JSON.stringify([company.value, pairIdentity(pair.articleId, pair.warehouseId)]);
}

/** La existencia es la proyeccion del historial: se escribe en lote y la reconstruccion la reemplaza. */
export class PgStockRepository extends PgStockReader implements StockRepository {
  /**
   * `pg_advisory_xact_lock` y no `select ... for update`: el bloqueo de fila no bloquea nada cuando la
   * fila todavia no existe, y dos registros creando la misma identidad nueva se cruzarian igual. La
   * clave es un hash estable del par —el mismo texto da el mismo entero en cualquier conexion de la
   * misma version del servidor— y una colision bloquea de mas, nunca de menos.
   *
   * Un statement por clave y en orden: el orden es lo que impide que dos registros que tocan los
   * mismos pares en distinto orden se esperen en circulo, y una lista de seleccion no promete en que
   * orden evalua sus expresiones. Los pares de un movimiento son uno, o dos en un traslado.
   */
  async lockByPairs(pairs: readonly StockPair[]): Promise<void> {
    return this.#writing(async (company) => {
      const keys = pairs.map((pair) => lockKey(company, pair));

      for (const key of [...new Set(keys)].sort()) {
        await this.session.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
      }
    });
  }

  /**
   * Un lote puede traer la misma identidad varias veces y se escribe en el orden en que llega: una
   * ronda por posicion —la primera aparicion de cada identidad, despues la segunda, y asi— y cada
   * ronda en su propio statement. Postgres no ve la misma fila dos veces en un statement y la
   * version se compara como la mando el llamador, que es lo unico que hace valer el invariante del
   * puerto cuando el lote repite una identidad.
   *
   * Cada tanda compara y escribe en el mismo statement, y la que no escribe todo lo que trae rechaza
   * el lote entero: la transaccion se deshace y no queda la mitad aplicada.
   */
  async saveMany(stocks: readonly Stock[]): Promise<void> {
    const rounds = roundsByIdentity(stocks);

    return this.#writing(async (company) => {
      for (const round of rounds) {
        for (let start = 0; start < round.length; start += ROWS_PER_STATEMENT) {
          const batch = round.slice(start, start + ROWS_PER_STATEMENT);
          const { rows } = await this.session.query<RejectedRow>(
            compareAndWriteSql(batch.length),
            valuesOf(company, batch),
          );
          const [rejected] = rows;

          if (rejected !== undefined) {
            throw rejectionOf(rejected);
          }
        }
      }
    });
  }

  async replaceAll(stocks: readonly Stock[]): Promise<void> {
    // Lo que no viene en el lote no existe: es la unica forma de que el guardado y el historial
    // digan lo mismo. `transaction` se une a la que abrio quien llama, si la hay.

    // Aca si vale quedarse con la ultima aparicion de cada identidad —que el borrado de abajo deja
    // como valor final—: la reescritura no compara versiones, asi que el orden de una identidad
    // repetida no cambia lo guardado.
    const distinct = distinctByIdentity(stocks);

    const replace = async () => {
      const company = this.session.requireCompany();

      // La foto de las versiones guardadas va antes del borrado y adentro de esta misma transaccion:
      // reemplazar es una epoca, y la epoca se mide contra lo que el borrado se lleva.
      const stored = await this.#storedVersions(company);
      const epoch = distinct.map((stock) => {
        const computed = epochVersion(
          stock.version,
          stored.get(stockIdentity(stock.articleId, stock)),
        );

        return computed === stock.version ? stock : atVersion(stock, computed);
      });

      // El borrado alcanza solo a las filas de la empresa: la reconstruccion de una no reescribe las
      // demas, que ni siquiera ve.
      await this.session.query('delete from stock where company_id = $1', [company.value]);

      // La version de cada existencia ya es la de la epoca: se escribe tal cual.
      for (let start = 0; start < epoch.length; start += ROWS_PER_STATEMENT) {
        const batch = epoch.slice(start, start + ROWS_PER_STATEMENT);
        await this.session.query(upsertSql(batch.length), valuesOf(company, batch));
      }
    };

    // Dentro de la ventana exclusiva —la de la reconstruccion— la reescritura la hereda.
    if (this.session.exclusive) {
      await this.session.transaction(undefined, replace);
      return;
    }

    // Dentro de la transaccion de otro, que no la pidio: vuelve el bloqueo de tabla de siempre. Es la
    // garantia gruesa y no se pierde, aunque frene a las demas empresas mientras dura.
    if (this.session.inTransaction) {
      await this.session.transaction(undefined, async () => {
        await this.session.query('lock table stock in access exclusive mode');
        await replace();
      });
      return;
    }

    // Suelta: abre su propia ventana exclusiva de la empresa, que es lo que una reescritura necesita.
    await this.session.transaction(undefined, replace, true);
  }

  /**
   * Las versiones guardadas de la empresa antes de reescribirlas, por identidad.
   *
   * Se lee adentro de la misma transaccion que el borrado y despues de la ventana exclusiva: afuera
   * seria la foto de otro instante. La reconstruccion reemplaza la proyeccion entera de la empresa,
   * asi que lo que se lee es el mismo conjunto que el borrado se lleva, y no hace falta acotarlo por
   * las identidades del lote.
   */
  async #storedVersions(company: CompanyId): Promise<ReadonlyMap<string, number>> {
    const { rows } = await this.session.query<StoredVersionRow>(
      'select article_id, warehouse_id, lot_id, location_id, version ' +
        'from stock where company_id = $1',
      [company.value],
    );
    const versions = new Map<string, number>();

    for (const row of rows) {
      const key = keyOfRow(row);

      versions.set(stockIdentity(key.articleId, key), row.version);
    }

    return versions;
  }

  /**
   * Toda escritura de existencias pasa por aca: la ventana compartida de la empresa, una sola vez por
   * transaccion, y despues el trabajo.
   *
   * La ventana va antes de escribir y adentro de una transaccion —la del registro si la hay— porque un
   * bloqueo exclusivo no frena a quien no lo pide: sin la version compartida, la reconstruccion no
   * esperaria a este escritor y su existencia quedaria fuera de la proyeccion que reescribe. La
   * transaccion se abre aca y no en quien llama para que una escritura suelta tampoco se escape.
   */
  #writing<T>(work: (company: CompanyId) => Promise<T>): Promise<T> {
    return this.session.transaction(undefined, async () => work(this.session.requireCompany()));
  }
}
