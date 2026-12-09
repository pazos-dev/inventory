import { MovementCommands, StockQueries } from '@pazos-dev/inventory-core';

import {
  articleCatalog,
  locations,
  minimums,
  reservationWriter,
  reservations,
} from './fakes.mjs';
import { rotating } from './samples.mjs';
import { seededLocations } from './seed.mjs';

// La fecha del negocio la aporta quien registra el hecho: el dominio no lee el reloj, y una fecha
// fija hace que dos corridas solo se diferencien en lo que se esta midiendo.
const OCCURRED_AT = new Date('2026-01-15T10:00:00.000Z');

/** Tope de la cantidad que manda cada hecho: 1 a 10 unidades, igual para las tres clases. */
const MAX_QUANTITY = 10;

/**
 * El modo `engine` recorre el camino real: `InventoryDb` del adaptador y los casos de uso del core.
 * Las lecturas de existencias entran por `StockQueries` —no por el lector— y el registro por
 * `MovementCommands.register`, con la unidad de trabajo y el bloqueo por par que el adaptador
 * implementa.
 *
 * Las tres clases de movimiento van por el mismo caso de uso y se diferencian solo en el hecho que
 * declaran: la entrada compra, la salida vende contra una existencia que ya estaba y el traslado mueve
 * adentro de un almacen, de una ubicacion a otra.
 */
export function engineOperations({ db, samples, operations }) {
  const keyWindow = rotating(samples.keys, 1);
  const pairWindow = rotating(samples.pairs, 1);
  // Una ventana por clase y no una compartida: con un solo cursor la identidad avanza con el numero
  // de llamada, y como el reparto por peso tiene periodo, la identidad y la clase quedaban
  // alineadas —con un reparto de 3:2:1 sobre 99 identidades, un tercio de ellas nunca vendia—. Con
  // una ventana por clase cada identidad ve las tres, y dos clases pueden caer sobre la misma
  // existencia a la vez, que es la contencion que el bloqueo por par tiene que resolver.
  const windows = {
    'register-in': rotating(samples.register, 1),
    'register-out': rotating(samples.register, 1),
    'register-transfer': rotating(samples.register, 1),
  };
  const runId = Date.now().toString(36);

  // El directorio de ubicaciones es el que la siembra deja en la tabla `location`: un traslado puede
  // apuntar a cualquier ubicacion del almacen y no solo a las que cayeron en el muestreo.
  const directory = seededLocations(samples.warehouses.length);

  // Los cuatro puertos ajenos al inventario son los mismos fakes del suite de contratos; el resto de
  // las dependencias del registro sale de la fachada.
  const dependencies = {
    ...db.movementDependencies(articleCatalog(samples.register)),
    minimums: minimums(),
    reservations: reservations(),
    reservationWriter: reservationWriter(),
    locations: locations(knownLocations(directory)),
  };

  let registrations = 0;

  // El id es nuevo en cada corrida a proposito: con uno repetido el adaptador responde
  // `alreadyRecorded` y lo que se mediria seria el rechazo, no el registro.
  const nextId = () => {
    registrations += 1;

    return `MOV-BENCH-${runId}-${registrations}`;
  };

  const quantity = () => 1 + (registrations % MAX_QUANTITY);

  /** Las tres clases de registro parten de la misma lista de identidades sembradas, con su cursor. */
  const nextIdentity = (name) => windows[name]()[0];

  const runners = {
    get: async () => {
      await StockQueries.get(db.stocks.reader, keyWindow()[0]);
    },
    levels: async () => {
      await StockQueries.levels(db.stocks.reader, db.reservations.reader, pairWindow()[0]);
    },
    'register-in': async () => {
      const identity = nextIdentity('register-in');
      const id = nextId();

      return MovementCommands.register(dependencies, {
        id,
        articleId: identity.articleId,
        reason: 'purchase',
        originWarehouseId: null,
        destinationWarehouseId: identity.warehouseId,
        destinationLotId: identity.lotId,
        destinationLocationId: identity.locationId,
        quantity: quantity(),
        occurredAt: OCCURRED_AT,
      });
    },
    'register-out': async () => {
      const identity = nextIdentity('register-out');
      const id = nextId();

      return MovementCommands.register(dependencies, {
        id,
        articleId: identity.articleId,
        reason: 'sale',
        originWarehouseId: identity.warehouseId,
        originLotId: identity.lotId,
        originLocationId: identity.locationId,
        destinationWarehouseId: null,
        quantity: quantity(),
        occurredAt: OCCURRED_AT,
      });
    },
    'register-transfer': async () => {
      const identity = nextIdentity('register-transfer');
      const id = nextId();

      return MovementCommands.register(dependencies, {
        id,
        articleId: identity.articleId,
        // El vocabulario no tiene un motivo de traslado: `adjustment` es el unico que no limita el
        // sentido del hecho, y un traslado tiene los dos.
        reason: 'adjustment',
        originWarehouseId: identity.warehouseId,
        originLotId: identity.lotId,
        originLocationId: identity.locationId,
        destinationWarehouseId: identity.warehouseId,
        destinationLotId: identity.lotId,
        destinationLocationId: otherLocation(directory, identity),
        quantity: quantity(),
        occurredAt: OCCURRED_AT,
      });
    },
  };

  return operations.map(({ name, weight }) => ({ name, weight, run: runners[name] }));
}

/** Lo que el directorio de ubicaciones conoce, con la forma que usa el puerto. */
function knownLocations(directory) {
  const known = new Set();

  for (const [warehouseId, locationIds] of directory) {
    for (const locationId of locationIds) {
      known.add(`${warehouseId}|${locationId}`);
    }
  }

  return known;
}

/**
 * Otra ubicacion del mismo almacen: mover una ubicacion a si misma no es un movimiento —el dominio lo
 * rechaza como `selfTransfer`— y el almacen del traslado no cambia.
 */
function otherLocation(directory, identity) {
  const candidates = directory.get(identity.warehouseId) ?? [];

  return candidates.find((locationId) => locationId !== identity.locationId) ?? null;
}
