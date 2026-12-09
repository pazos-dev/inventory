import type { ArticleCatalog, MovementDependencies } from '@pazos-dev/inventory-core';
import { Pool } from 'pg';
import type { PoolConfig } from 'pg';

import { PgLocationDirectory } from './location/location-directory.js';
import { PgLocationReader } from './location/location-reader.js';
import { PgLocationWriter } from './location/location-writer.js';
import { PgMovementReader } from './movement/pg-movement-reader.js';
import { PgMovementWriter } from './movement/pg-movement-writer.js';
import { PgSession } from './pg/session.js';
import { PgUnitOfWork } from './pg/unit-of-work.js';
import { PgReservationReader } from './reservation/pg-reservation-reader.js';
import { PgReservationWriter } from './reservation/pg-reservation-writer.js';
import { PgStockMinimumReader } from './stock/pg-stock-minimum-reader.js';
import { PgStockMinimumWriter } from './stock/pg-stock-minimum-writer.js';
import { PgStockReader } from './stock/pg-stock-reader.js';
import { PgStockRepository } from './stock/pg-stock-repository.js';
import { PgWarehouseReader } from './warehouse/warehouse-reader.js';
import { PgWarehouseWriter } from './warehouse/warehouse-writer.js';

/**
 * Todos los puertos del motor sobre una misma base, armados de una vez.
 *
 * Existe porque armar el adaptador a mano son once clases que comparten una sesion, y una que se
 * quede con otra base es un error que no se ve hasta que los datos no cuadran. Aca la sesion se crea
 * una vez y todo lo de abajo sale de ella.
 *
 * Se arma con `connect` si esta clase abre el pool, o con `fromPool`/`fromSession` si el pool ya es
 * de quien llama; en ese caso `close` no lo cierra.
 */
export class InventoryDb {
  readonly session: PgSession;
  readonly unitOfWork: PgUnitOfWork;
  readonly warehouses: {
    readonly reader: PgWarehouseReader;
    readonly writer: PgWarehouseWriter;
  };
  readonly locations: {
    readonly reader: PgLocationReader;
    readonly writer: PgLocationWriter;
    readonly directory: PgLocationDirectory;
  };
  readonly movements: { readonly reader: PgMovementReader; readonly writer: PgMovementWriter };
  readonly stocks: { readonly reader: PgStockReader; readonly repository: PgStockRepository };
  readonly minimums: {
    readonly reader: PgStockMinimumReader;
    readonly writer: PgStockMinimumWriter;
  };
  readonly reservations: {
    readonly reader: PgReservationReader;
    readonly writer: PgReservationWriter;
  };

  #owned: Pool | null;

  private constructor(session: PgSession, owned: Pool | null) {
    this.session = session;
    this.unitOfWork = new PgUnitOfWork(session);
    this.warehouses = {
      reader: new PgWarehouseReader(session),
      writer: new PgWarehouseWriter(session),
    };
    this.locations = {
      reader: new PgLocationReader(session),
      writer: new PgLocationWriter(session),
      directory: new PgLocationDirectory(session),
    };
    this.movements = {
      reader: new PgMovementReader(session),
      writer: new PgMovementWriter(session),
    };
    this.stocks = {
      reader: new PgStockReader(session),
      repository: new PgStockRepository(session),
    };
    this.minimums = {
      reader: new PgStockMinimumReader(session),
      writer: new PgStockMinimumWriter(session),
    };
    this.reservations = {
      reader: new PgReservationReader(session),
      writer: new PgReservationWriter(session),
    };
    this.#owned = owned;

    Object.freeze(this);
  }

  /** Abre su propio pool: esta instancia es la dueña y `close` lo cierra. */
  static connect(config: PoolConfig | string): InventoryDb {
    const pool = new Pool(typeof config === 'string' ? { connectionString: config } : config);

    return new InventoryDb(new PgSession(pool), pool);
  }

  /** Un pool que ya es de quien llama; `close` no lo toca. */
  static fromPool(pool: Pool): InventoryDb {
    return new InventoryDb(new PgSession(pool), null);
  }

  /**
   * Una sesion que ya existe: la forma de compartir el canal con lo que se armo antes, o de mirar dos
   * conexiones de la misma base armando dos sesiones y una fachada por sesion.
   */
  static fromSession(session: PgSession): InventoryDb {
    return new InventoryDb(session, null);
  }

  /**
   * Los puertos que `MovementCommands.register` pide juntos, con el catalogo de articulos que aporta
   * el consumidor porque es de otro modulo.
   */
  movementDependencies(articles: ArticleCatalog): MovementDependencies {
    return {
      movements: this.movements.writer,
      stocks: this.stocks.repository,
      articles,
      minimums: this.minimums.reader,
      reservations: this.reservations.reader,
      reservationWriter: this.reservations.writer,
      locations: this.locations.directory,
      unitOfWork: this.unitOfWork,
    };
  }

  /**
   * Cierra el pool solo si lo abrio esta instancia; una sesion prestada no se cierra desde aca.
   *
   * Se suelta la referencia antes de cerrar, asi que llamarlo dos veces —o desde un `finally` que ya
   * paso por aca— es un no-op en vez del error de `pg` al terminar dos veces el mismo pool.
   */
  async close(): Promise<void> {
    const owned = this.#owned;
    this.#owned = null;

    await owned?.end();
  }
}
