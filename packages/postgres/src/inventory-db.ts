import { CompanyId, StockRebuild } from '@pazos-dev/inventory-core';
import type {
  ArticleCatalog,
  MovementDependencies,
  StockRebuildDependencies,
} from '@pazos-dev/inventory-core';
import { Pool } from 'pg';
import type { PoolConfig } from 'pg';

import { PgLocationDirectory } from './location/location-directory.js';
import { PgLocationReader } from './location/location-reader.js';
import { PgLocationWriter } from './location/location-writer.js';
import { PgMovementReader } from './movement/pg-movement-reader.js';
import { PgMovementWriter } from './movement/pg-movement-writer.js';
import { CatalogScopeMismatchError } from './pg/catalog-scope-mismatch-error.js';
import { MaintenanceConnectionRequiredError } from './pg/maintenance-connection-required-error.js';
import { PgSession } from './pg/session.js';
import type { ApplicationRolePolicy } from './pg/session.js';
import { SystemRebuildRequiredError } from './pg/system-rebuild-required-error.js';
import { PgUnitOfWork } from './pg/unit-of-work.js';
import { PgReservationReader } from './reservation/pg-reservation-reader.js';
import { PgReservationWriter } from './reservation/pg-reservation-writer.js';
import { PgStockMinimumReader } from './stock/pg-stock-minimum-reader.js';
import { PgStockMinimumWriter } from './stock/pg-stock-minimum-writer.js';
import { PgStockReader } from './stock/pg-stock-reader.js';
import { PgStockRepository } from './stock/pg-stock-repository.js';
import { PgWarehouseReader } from './warehouse/warehouse-reader.js';
import { PgWarehouseWriter } from './warehouse/warehouse-writer.js';

// Una fachada que no acota sus esperas puede colgarse para siempre: el pool esperando un cliente
// libre y una consulta reteniendo el suyo. Son defaults y no constantes del pool porque quien llama
// los pisa con su propia config. `lock_timeout` no lleva default: acota solo la espera por un bloqueo
// y su default cortaria antes que el limite del statement. El limite del statement tambien acota esa
// espera —el `lock table` de la reconstruccion es un statement—, asi que una ventana que no consigue
// el bloqueo en 30 s aborta en vez de quedarse; quien tenga que esperar mas lo sube.
const DEFAULT_CONNECTION_TIMEOUT_MILLIS = 10_000;
const DEFAULT_STATEMENT_TIMEOUT_MILLIS = 30_000;

/**
 * Lo que dejo la reconstruccion de una empresa: cuantos hechos aplico y cuantas existencias produjo.
 *
 * Es un resumen y no las existencias: reconstruir todas las empresas de una base no puede devolver
 * todas sus filas en memoria, y quien llama lo que necesita saber es que cada una quedo reconstruida.
 */
export interface CompanyRebuildSummary {
  readonly company: CompanyId;
  readonly movements: number;
  readonly stocks: number;
}

/**
 * Lo que se puede ajustar al armar un motor acotado.
 *
 * `applicationRole` es el unico: el default —`required`— comprueba en la primera transaccion que el rol
 * de la conexion no alcance todas las filas, porque con el dueno de las tablas las politicas no se
 * aplican. `not-checked` existe para las pruebas; en un despliegue es quedarse sin la segunda capa.
 */
export interface ScopedEngineOptions {
  readonly applicationRole?: ApplicationRolePolicy;
}

/** El pool de una instancia que lo abre ella: acotado, y lo que venga en la config gana. */
function openPool(config: PoolConfig | string): Pool {
  const options: PoolConfig = typeof config === 'string' ? { connectionString: config } : config;

  return new Pool({
    ...options,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? DEFAULT_CONNECTION_TIMEOUT_MILLIS,
    statement_timeout: options.statement_timeout ?? DEFAULT_STATEMENT_TIMEOUT_MILLIS,
  });
}

/**
 * Todos los puertos del motor sobre una misma base, armados de una vez.
 *
 * Existe porque armar el adaptador a mano son once clases que comparten una sesion, y una que se
 * quede con otra base es un error que no se ve hasta que los datos no cuadran. Aca la sesion se crea
 * una vez y todo lo de abajo sale de ella.
 *
 * Se arma con `connect` si esta clase abre el pool, o con `fromPool`/`fromSession` si el pool ya es
 * de quien llama; en ese caso `close` no lo cierra.
 *
 * La empresa es el alcance de la instancia y se pasa al armarla: todos los puertos de abajo escriben y
 * leen solo las filas de esa empresa, y ninguna firma de caso de uso la lleva. Un motor de sistema
 * —`connectSystem`— no tiene empresa: sirve para mantenimiento, no escribe y necesita una conexion
 * que no este sujeta a las politicas de la base.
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

  /** La empresa de esta instancia; `null` en un motor de sistema. */
  get company(): CompanyId | null {
    return this.session.company;
  }

  /**
   * Abre su propio pool para una empresa: esta instancia es la duena y `close` lo cierra.
   *
   * El pool nace con `connectionTimeoutMillis` y `statement_timeout` acotados; lo que venga en
   * `config` gana sobre esos defaults.
   */
  static connect(
    config: PoolConfig | string,
    company: string,
    options: ScopedEngineOptions = {},
  ): InventoryDb {
    const pool = openPool(config);

    return new InventoryDb(
      new PgSession(pool, new CompanyId(company), options.applicationRole),
      pool,
    );
  }

  /**
   * Motor de sistema: sin empresa, para mantenimiento.
   *
   * No escribe —`requireCompany` lo rechaza— y enumerar empresas para reconstruirlas exige una sesion
   * que no este sujeta a las politicas: el dueno de las tablas, o un rol con `bypassrls`.
   */
  static connectSystem(config: PoolConfig | string): InventoryDb {
    const pool = openPool(config);

    return new InventoryDb(new PgSession(pool, null), pool);
  }

  /** Un pool que ya es de quien llama, para una empresa; `close` no lo toca. */
  static fromPool(pool: Pool, company: string, options: ScopedEngineOptions = {}): InventoryDb {
    return new InventoryDb(
      new PgSession(pool, new CompanyId(company), options.applicationRole),
      null,
    );
  }

  /** Un pool que ya es de quien llama, para mantenimiento: sin empresa y sin esperas impuestas. */
  static fromPoolSystem(pool: Pool): InventoryDb {
    return new InventoryDb(new PgSession(pool, null), null);
  }

  /**
   * Una sesion que ya existe: la forma de compartir el canal con lo que se armo antes, o de mirar dos
   * conexiones de la misma base armando dos sesiones y una fachada por sesion. Es una sesion ajena,
   * asi que esta fachada no le impone esperas.
   */
  static fromSession(session: PgSession): InventoryDb {
    return new InventoryDb(session, null);
  }

  /**
   * Los puertos que `MovementCommands.register` pide juntos, con el catalogo de articulos que aporta
   * el consumidor porque es de otro modulo.
   */
  movementDependencies(articles: ArticleCatalog): MovementDependencies {
    const company = this.session.requireCompany();

    // El catalogo es de otro motor y el inventario no le pasa la empresa: si responde por otra, la
    // pregunta por un articulo cae en el catalogo equivocado y el movimiento se valida contra un
    // articulo que en esta empresa no existe. Se descubre aca, al armar, y no en el primer desconocido.
    if (!articles.company.equals(company)) {
      throw new CatalogScopeMismatchError(company.value, articles.company.value);
    }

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
   * Los puertos y la transaccion que `StockRebuild.run` pide juntos, para que quien reconstruye no los
   * arme a mano y termine con una transaccion de otra empresa que la de los puertos.
   *
   * Es la reconstruccion de esta instancia y de nadie mas: una instancia acotada responde con su
   * empresa y una de sistema no tiene ninguna que reconstruir por su cuenta —la enumeracion es de
   * `rebuildAll`—, asi que no hay forma de declarar aca una empresa ajena.
   */
  stockRebuildDependencies(): StockRebuildDependencies {
    return this.#rebuildDependencies(this.session.requireCompany());
  }

  /** Las dependencias de una empresa concreta, que `rebuildAll` recorre una por una. */
  #rebuildDependencies(company: CompanyId): StockRebuildDependencies {
    return {
      movements: this.movements.reader,
      stocks: this.stocks.repository,
      unitOfWork: new PgUnitOfWork(this.session, company),
    };
  }

  /**
   * Reconstruye las existencias de todas las empresas que hay, una por una.
   *
   * Cada una se reconstruye con su alcance y en su propia transaccion, con el mismo `StockRebuild.run`
   * de siempre. No hay atomicidad entre empresas y no hace falta: ningun invariante cruza dos, y la
   * reconstruccion de cada una es consistente por si misma. Una empresa que falla deja reconstruidas
   * las anteriores y sin tocar las siguientes, y quien llama se entera por el rechazo.
   *
   * La enumeracion la hace esta misma conexion y no una acotada a empresa, porque solo una sesion que
   * no este sujeta a las politicas ve todas: el dueno de las tablas o un rol con `bypassrls`. Es la
   * conexion de mantenimiento, la de `connectSystem`/`fromPoolSystem`. Con una conexion sujeta a RLS y
   * sin `app.company_id`, esa lectura no devuelve ninguna fila y la reconstruccion global no hace
   * nada en silencio; por eso una instancia acotada a una empresa rechaza el pedido de entrada.
   */
  async rebuildAll(
    query?: { readonly pageSize?: number },
  ): Promise<readonly CompanyRebuildSummary[]> {
    const company = this.session.company;

    if (company !== null) {
      throw new SystemRebuildRequiredError(company.value);
    }

    const summaries: CompanyRebuildSummary[] = [];

    for (const each of await this.#companies()) {
      const rebuilt = await StockRebuild.run(this.#rebuildDependencies(each), query);

      summaries.push({
        company: each,
        movements: rebuilt.movements,
        stocks: rebuilt.stocks.length,
      });
    }

    return summaries;
  }

  /**
   * Las empresas que hay en la base, ordenadas.
   *
   * El almacen es la raiz de todo lo demas —ubicacion, movimiento, existencia, minimo y reserva
   * cuelgan de el por la clave compuesta—, asi que una empresa con historia tiene un almacen y esta
   * consulta la enumera una sola vez. El orden no es decorativo: dos reconstrucciones globales
   * concurrentes recorren las empresas en el mismo orden y se esperan en vez de cruzarse.
   *
   * Antes de preguntar comprueba que esta conexion vea todo: sobre una conexion sujeta a las
   * politicas la enumeracion devuelve cero filas y la reconstruccion global no haria nada, sin error
   * y sin dejar rastro. Una base vacia y una conexion sin alcance se ven igual desde aca, asi que el
   * silencio se corta antes, con el rol que hay y no con lo que devuelve la consulta.
   */
  async #companies(): Promise<readonly CompanyId[]> {
    if (!(await this.session.reachesAllCompanies())) {
      throw new MaintenanceConnectionRequiredError();
    }

    const { rows } = await this.session.query<{ company_id: string }>(
      'select distinct company_id from warehouse order by company_id',
    );

    return rows.map((row) => new CompanyId(row.company_id));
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
