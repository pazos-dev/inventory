import { MovementCommands, StockQueries } from '@pazos-dev/inventory-core';

import {
  articleCatalog,
  locations,
  minimums,
  reservationWriter,
  reservations,
} from './fakes.mjs';
import { knownLocations, rotating } from './samples.mjs';

// La fecha del negocio la aporta quien registra el hecho: el dominio no lee el reloj, y una fecha
// fija hace que dos corridas solo se diferencien en lo que se esta midiendo.
const OCCURRED_AT = new Date('2026-01-15T10:00:00.000Z');

/**
 * El modo `engine` recorre el camino real: `InventoryDb` del adaptador y los casos de uso del core.
 * Las lecturas de existencias entran por `StockQueries` —no por el lector— y el registro por
 * `MovementCommands.register`, con la unidad de trabajo y el bloqueo por par que el adaptador
 * implementa.
 */
export function engineOperations({ db, samples, operations }) {
  const keyWindow = rotating(samples.keys, 1);
  const pairWindow = rotating(samples.pairs, 1);
  const registerWindow = rotating(samples.register, 1);
  const runId = Date.now().toString(36);

  // Los cuatro puertos ajenos al inventario son los mismos fakes del suite de contratos; el resto de
  // las dependencias del registro sale de la fachada.
  const dependencies = {
    ...db.movementDependencies(articleCatalog(samples.register)),
    minimums: minimums(),
    reservations: reservations(),
    reservationWriter: reservationWriter(),
    locations: locations(knownLocations(samples.register)),
  };

  let registrations = 0;

  const runners = {
    get: async () => {
      await StockQueries.get(db.stocks.reader, keyWindow()[0]);
    },
    levels: async () => {
      await StockQueries.levels(db.stocks.reader, db.reservations.reader, pairWindow()[0]);
    },
    register: async () => {
      const identity = registerWindow()[0];
      registrations += 1;

      await MovementCommands.register(dependencies, {
        // El id es nuevo en cada corrida a proposito: con uno repetido el adaptador responde
        // `alreadyRecorded` y lo que se mediria seria el rechazo, no el registro.
        id: `MOV-BENCH-${runId}-${registrations}`,
        articleId: identity.articleId,
        reason: 'purchase',
        originWarehouseId: null,
        destinationWarehouseId: identity.warehouseId,
        destinationLotId: identity.lotId,
        destinationLocationId: identity.locationId,
        quantity: 1 + (registrations % 10),
        occurredAt: OCCURRED_AT,
      });
    },
  };

  return operations.map(({ name, weight }) => ({ name, weight, run: runners[name] }));
}
