import assert from 'node:assert/strict';
import test from 'node:test';

import { ArticleId, CompanyId, LotId, WarehouseId } from '@pazos-dev/inventory-core';

import { PgLotArrivalReader } from '../dist/index.js';

const article = new ArticleId('ART-1');
const warehouse = new WarehouseId('WH-1');

// Los parametros de la consulta del adaptador son empresa, articulos, almacenes y lotes: el lote va
// cuarto, y se nombra para que el doble no dependa de un indice sin explicacion.
const LOT_PARAMETER = 3;

function key(lotId) {
  return { articleId: article, warehouseId: warehouse, lotId };
}

/**
 * Sesion de mentira: responde las consultas y, mientras la primera esta en vuelo, cambia el pedido que
 * el lector recibio. Es la unica forma de notar que las dos ramas de la identidad —la que tiene lote y
 * la que no— no usen la misma foto del pedido.
 */
function sessionThatMutates(keys, mutation) {
  const asked = [];

  return {
    session: {
      requireCompany: () => new CompanyId('bench'),
      query: async (_sql, parameters) => {
        asked.push(parameters[LOT_PARAMETER]);

        if (asked.length === 1) {
          mutation(keys);
        }

        return { rows: [] };
      },
    },
    asked,
  };
}

test('the reader takes both branches of the identity from the same snapshot', async () => {
  const keys = [key(new LotId('LOT-1')), key(null)];
  const { session, asked } = sessionThatMutates(keys, (pending) => {
    // Lo que llega mientras la primera consulta esta en vuelo: un pedido nuevo, que no estaba.
    pending.push(key(null), key(new LotId('LOT-2')));
  });

  await new PgLotArrivalReader(session).firstEntryOrder(keys);

  assert.equal(asked.length, 2);
  // El lote se pide entero y el caso sin lote tambien: el pedido que llego tarde no entra en ninguna
  // de las dos ramas, porque las dos se arman antes de la primera consulta.
  assert.deepEqual(asked[0], ['LOT-1']);
  assert.deepEqual(asked[1], [null]);
});
