// Los cuatro puertos que el inventario no posee se reemplazan por lo mismo que modela
// `packages/postgres/tests/contracts/registration-race.test.mjs`: el articulo es de otro modulo, no
// hay minimos, no hay reservas y la ubicacion del efecto existe en su almacen. El resto —movimientos,
// existencias y unidad de trabajo— va al adaptador real, que es lo que se quiere medir.
import { BENCH_COMPANY } from './database.mjs';

export function articleCatalog(identities) {
  const policies = new Map(
    identities.map((identity) => [identity.articleId, identity.lotId === null ? 'none' : 'required']),
  );

  return {
    company: BENCH_COMPANY,
    describe: async (articleId) => ({
      exists: true,
      lotPolicy: policies.get(articleId.value) ?? 'none',
    }),
  };
}

/** Sin minimos no hay aviso: el registro no vuelve a leer existencias por el minimo. */
export function minimums() {
  return { findMany: async () => [] };
}

/** Ninguna reserva activa: la entrada no compite con nada comprometido. */
export function reservations() {
  return {
    findById: async () => null,
    findActiveFor: async () => [],
    findByReference: async () => [],
  };
}

/** El registro solo consume una reserva de su referencia; este hecho no tiene y no llega a escribir. */
export function reservationWriter() {
  return {
    insert: async () => ({ status: 'inserted' }),
    updateStatus: async () => false,
  };
}

/** La ubicacion existe en el almacen del efecto: sale de las identidades sembradas. */
export function locations(known) {
  return {
    existsIn: async (warehouseId, locationId) =>
      known.has(`${warehouseId.value}|${locationId.value}`),
  };
}
