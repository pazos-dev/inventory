import { deepEqual, equal, ok } from 'node:assert/strict';
import test from 'node:test';

import { StockVersionConflictError } from '../application/stock/index.js';
import type { StockKey, StockRepository } from '../application/stock/index.js';
import type { PageQuery } from '../application/shared/index.js';
import { LocationId } from '../domain/location/index.js';
import { ArticleId } from '../domain/shared/index.js';
import { LotId, Stock } from '../domain/stock/index.js';
import { WarehouseId } from '../domain/warehouse/index.js';

export interface StockRepositoryContractFactory {
  readonly createRepository: () => StockRepository | Promise<StockRepository>;
  /**
   * Como deja el adaptador un lote ya escrito. Por defecto es `saveMany`; el adaptador que solo
   * materializa existencias a traves de un movimiento pasa aca su propio camino.
   */
  readonly seedStocks?: (
    repository: StockRepository,
    stocks: readonly Stock[],
  ) => Promise<void>;
}

const article = new ArticleId('ART-1');
const otherArticle = new ArticleId('ART-2');
const first = new WarehouseId('WH-1');
const second = new WarehouseId('WH-2');
const unknown = new WarehouseId('WH-3');
const lot = new LotId('LOT-1');
const otherLot = new LotId('LOT-2');
const location = new LocationId('LOC-1');
const otherLocation = new LocationId('LOC-2');

/** Una pagina holgada: mas grande que cualquier siembra de estos casos. */
function page(limit: number, offset: number): PageQuery {
  return { limit, offset };
}

function stock(
  articleId: ArticleId,
  warehouseId: WarehouseId,
  lotId: LotId | null,
  quantity: number,
  locationId: LocationId | null = null,
  version = 1,
): Stock {
  return new Stock({
    articleId: articleId.value,
    warehouseId: warehouseId.value,
    lotId: lotId?.value ?? null,
    locationId: locationId?.value ?? null,
    quantity,
    version,
  });
}

/** La misma existencia en otra version: la que trae la escritura o la que quedo guardada. */
function atVersion(item: Stock, version: number): Stock {
  return new Stock({
    articleId: item.articleId.value,
    warehouseId: item.warehouseId.value,
    lotId: item.lotId?.value ?? null,
    locationId: item.locationId?.value ?? null,
    quantity: item.quantity.value,
    version,
  });
}

function key(
  articleId: ArticleId,
  warehouseId: WarehouseId,
  lotId: LotId | null,
  locationId: LocationId | null = null,
): StockKey {
  return { articleId, warehouseId, lotId, locationId };
}

/** La promesa rechazada, o `null`: la suite mira el error con sus campos, no solo el mensaje. */
async function failureOf(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }

  return null;
}

function describeLocatedStocks(stocks: readonly Stock[]): readonly string[] {
  return stocks
    .map(
      (saved) =>
        `${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}|${saved.locationId?.value ?? 'none'}|${saved.quantity.value}`,
    )
    .sort();
}

function describeStocks(stocks: readonly Stock[]): readonly string[] {
  return stocks
    .map((saved) => `${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}`)
    .sort();
}

/** Articulo, almacen, lote, ubicacion y cantidad: el set exacto que devuelve un filtro. */
function describeArticleStocks(stocks: readonly Stock[]): readonly string[] {
  return stocks
    .map(
      (saved) =>
        `${saved.articleId.value}|${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}|${saved.locationId?.value ?? 'none'}|${saved.quantity.value}`,
    )
    .sort();
}

export function stockRepositoryContract({
  createRepository,
  seedStocks,
}: StockRepositoryContractFactory): void {
  const seed = async (repository: StockRepository, stocks: readonly Stock[]): Promise<void> => {
    if (seedStocks === undefined) {
      await repository.saveMany(stocks);
      return;
    }

    await seedStocks(repository, stocks);
  };

  test('stock repository returns only the stocks that exist', async () => {
    const repository = await createRepository();
    await seed(repository, [stock(article, first, null, 5), stock(otherArticle, first, null, 7)]);

    const found = await repository.findMany([key(article, first, null), key(article, second, null)]);
    const missing = await repository.findMany([key(article, unknown, null)]);

    equal(found.length, 1);
    equal(found[0]?.warehouseId.value, first.value);
    equal(found[0]?.quantity.value, 5);
    equal(missing.length, 0);
  });

  test('stock repository reads the article across warehouses and answers nothing for what it lacks', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, null, 5),
      stock(article, second, lot, 7),
      stock(otherArticle, second, null, 11),
    ]);

    const pair = await repository.findByArticle(article, page(10, 0), { warehouseId: first });
    const everywhere = await repository.findByArticle(article, page(10, 0));
    const nothing = await repository.findByArticle(otherArticle, page(10, 0), {
      warehouseId: first,
    });

    equal(pair.length, 1);
    equal(pair[0]?.warehouseId.value, first.value);
    // Sin almacen la lectura cruza los dos del articulo y no trae el de al lado: set exacto.
    deepEqual(
      everywhere
        .map(
          (saved) =>
            `${saved.articleId.value}|${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}|${saved.quantity.value}`,
        )
        .sort(),
      [
        `${article.value}|${first.value}|none|5`,
        `${article.value}|${second.value}|${lot.value}|7`,
      ].sort(),
    );
    equal(nothing.length, 0);
  });

  test('stock repository keeps the stocks of different lots apart', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, null, 5),
      stock(article, first, lot, 7),
      stock(article, first, otherLot, 11),
    ]);

    const found = await repository.findMany([
      key(article, first, null),
      key(article, first, lot),
      key(article, first, otherLot),
    ]);

    equal(found.length, 3);
    equal(
      found
        .map((saved) => `${saved.lotId?.value ?? 'none'}:${saved.quantity.value}`)
        .sort()
        .join('|'),
      ['none:5', `${lot.value}:7`, `${otherLot.value}:11`].sort().join('|'),
    );

    const withoutLot = await repository.findMany([key(article, first, null)]);

    equal(withoutLot.length, 1);
    equal(withoutLot[0]?.lotId, null);
    equal(withoutLot[0]?.quantity.value, 5);
  });

  test('stock repository keeps two stocks of the same pair apart by location', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, lot, 5, location),
      stock(article, first, lot, 7, otherLocation),
      stock(article, first, lot, 11),
    ]);

    const found = await repository.findMany([
      key(article, first, lot, location),
      key(article, first, lot, otherLocation),
      key(article, first, lot, null),
    ]);

    // Misma pareja: solo la ubicacion los distingue, y la que no esta ubicada es otra clave.
    equal(found.length, 3);
    deepEqual(
      describeLocatedStocks(found),
      [
        `${first.value}|${lot.value}|none|11`,
        `${first.value}|${lot.value}|${location.value}|5`,
        `${first.value}|${lot.value}|${otherLocation.value}|7`,
      ].sort(),
    );
  });

  test('stock repository reads the located stocks of a warehouse and keeps the other warehouses out', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, lot, 5, location),
      stock(article, second, lot, 7, location),
      stock(otherArticle, first, lot, 9, location),
    ]);

    const pair = await repository.findByArticle(article, page(10, 0), { warehouseId: first });
    const everywhere = await repository.findByArticle(article, page(10, 0));

    equal(pair.length, 1);
    equal(pair[0]?.warehouseId.value, first.value);
    equal(pair[0]?.locationId?.value, location.value);
    deepEqual(describeLocatedStocks(everywhere), [
      `${first.value}|${lot.value}|${location.value}|5`,
      `${second.value}|${lot.value}|${location.value}|7`,
    ]);
  });

  test('stock repository narrows the article by location and by location together with a warehouse', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, lot, 5, location),
      stock(article, first, otherLot, 7, location),
      stock(article, first, lot, 11, otherLocation),
      stock(article, first, null, 13),
      stock(article, second, lot, 17),
      stock(otherArticle, first, otherLot, 19, location),
    ]);

    const warehouse = await repository.findByArticle(article, page(10, 0), { warehouseId: first });
    const located = await repository.findByArticle(article, page(10, 0), { locationId: location });
    const pair = await repository.findByArticle(article, page(10, 0), {
      warehouseId: first,
      locationId: location,
    });
    const elsewhere = await repository.findByArticle(article, page(10, 0), {
      warehouseId: second,
      locationId: location,
    });

    equal(warehouse.length, 4);
    // La ubicacion sola ya deja afuera la otra ubicacion, la existencia sin ubicar y el articulo de al lado.
    deepEqual(describeArticleStocks(located), [
      `${article.value}|${first.value}|${lot.value}|${location.value}|5`,
      `${article.value}|${first.value}|${otherLot.value}|${location.value}|7`,
    ]);
    // Con almacen y ubicacion acotan los dos: acota lo que la ubicacion sola traeria de otro almacen.
    deepEqual(describeArticleStocks(pair), describeArticleStocks(located));
    deepEqual(describeArticleStocks(elsewhere), []);
  });

  test('stock repository returns nothing for a lot that does not exist', async () => {
    const repository = await createRepository();
    const missingLot = new LotId('LOT-3');
    await seed(repository, [stock(article, first, lot, 7), stock(article, first, otherLot, 11)]);

    // Ni el lote de al lado ni el stock sin lote: la clave ausente no es ninguna de las dos.
    const missing = await repository.findMany([key(article, first, missingLot)]);
    const withoutLot = await repository.findMany([key(article, first, null)]);

    equal(missing.length, 0);
    equal(withoutLot.length, 0);
  });

  test('stock repository replaces the stored stocks with the whole batch it is given', async () => {
    const repository = await createRepository();
    await seed(repository, [stock(article, first, null, 5), stock(article, second, null, 7)]);

    // Dos identidades distintas: otro almacen y otro lote. El lote de un lado no puede tapar al del otro.
    await repository.replaceAll([
      stock(article, first, lot, 11),
      stock(article, second, otherLot, 13),
    ]);
    const kept = await repository.findMany([
      key(article, first, null),
      key(article, second, null),
      key(article, first, lot),
      key(article, second, otherLot),
    ]);

    // Lo que no estaba en el lote deja de existir y cada identidad del lote sobrevive entera.
    equal(
      kept
        .map(
          (saved) =>
            `${saved.warehouseId.value}|${saved.lotId?.value ?? 'none'}|${saved.quantity.value}`,
        )
        .sort()
        .join('|'),
      [`${first.value}|${lot.value}|11`, `${second.value}|${otherLot.value}|13`].sort().join('|'),
    );
  });

  test('stock repository replaces located stocks by the whole identity', async () => {
    const repository = await createRepository();
    await seed(repository, [
      stock(article, first, lot, 5, location),
      stock(article, first, lot, 7),
    ]);

    // La ubicacion es identidad: el lote nuevo no puede tapar la existencia sin ubicar ni la ubicada.
    await repository.replaceAll([stock(article, first, lot, 13, otherLocation)]);
    const kept = await repository.findMany([
      key(article, first, lot, location),
      key(article, first, lot, null),
      key(article, first, lot, otherLocation),
    ]);

    equal(kept.length, 1);
    equal(kept[0]?.locationId?.value, otherLocation.value);
    equal(kept[0]?.quantity.value, 13);
  });

  test('stock repository empties the store when it replaces with nothing', async () => {
    const repository = await createRepository();
    await seed(repository, [stock(article, first, null, 5)]);

    await repository.replaceAll([]);
    const found = await repository.findMany([key(article, first, null)]);

    equal(found.length, 0);
  });

  test('stock repository persists a whole batch', async () => {
    const repository = await createRepository();

    await repository.saveMany([stock(article, first, null, 5), stock(article, second, lot, 3)]);
    const found = await repository.findMany([key(article, first, null), key(article, second, lot)]);

    equal(
      describeStocks(found).join('|'),
      [`${first.value}|none`, `${second.value}|${lot.value}`].sort().join('|'),
    );
  });

  test('stock repository returns a saved stock with the identity, quantity and version it was saved with', async () => {
    const repository = await createRepository();
    const saved = stock(article, first, lot, 11);

    await repository.saveMany([saved]);
    const found = await repository.findMany([key(article, first, lot)]);

    ok(found[0] !== undefined);
    equal(found[0].articleId.value, article.value);
    equal(found[0].warehouseId.value, first.value);
    equal(found[0].lotId?.value, lot.value);
    equal(found[0].quantity.value, saved.quantity.value);
    equal(found[0].version, 1);
  });

  test('stock repository saves a stock whose stored version is exactly one less', async () => {
    const repository = await createRepository();
    await repository.replaceAll([atVersion(stock(article, first, lot, 11), 2)]);

    await repository.saveMany([atVersion(stock(article, first, lot, 15), 3)]);
    const found = await repository.findMany([key(article, first, lot)]);

    equal(found.length, 1);
    equal(found[0]?.quantity.value, 15);
    equal(found[0]?.version, 3);
  });

  test('stock repository rejects a stale write with the version error and leaves the stored row untouched', async () => {
    const repository = await createRepository();
    await repository.replaceAll([atVersion(stock(article, first, lot, 11), 2)]);

    // La escritura lleva la version que la fila ya tiene: si pasara, el saldo pisaria en silencio.
    const thrown = await failureOf(
      repository.saveMany([atVersion(stock(article, first, lot, 15), 2)]),
    );

    ok(thrown instanceof StockVersionConflictError);
    equal(thrown.name, 'StockVersionConflictError');
    equal(thrown.version, 2);
    equal(thrown.storedVersion, 2);
    equal(thrown.key.articleId.value, article.value);
    equal(thrown.key.warehouseId.value, first.value);
    equal(thrown.key.lotId?.value, lot.value);
    equal(thrown.key.locationId, null);

    const found = await repository.findMany([key(article, first, lot)]);
    equal(found.length, 1);
    equal(found[0]?.quantity.value, 11);
    equal(found[0]?.version, 2);
  });

  test('stock repository rejects the whole batch when only one of its stocks is stale', async () => {
    const repository = await createRepository();
    await repository.replaceAll([
      atVersion(stock(article, first, lot, 11), 2),
      atVersion(stock(article, first, otherLot, 13), 2),
    ]);

    // La primera continuaria su fila (2 -> 3) y la segunda no (lleva 4 sobre una fila en 2). Ninguna
    // de las dos se escribe: media escritura dejaria el lote aplicado a medias.
    const thrown = await failureOf(
      repository.saveMany([
        atVersion(stock(article, first, lot, 21), 3),
        atVersion(stock(article, first, otherLot, 23), 4),
      ]),
    );

    ok(thrown instanceof StockVersionConflictError);
    // La que choca es la segunda: la primera continuaba su fila y aun asi no se escribe.
    equal(thrown.key.lotId?.value, otherLot.value);
    equal(thrown.version, 4);
    equal(thrown.storedVersion, 2);

    const found = await repository.findMany([
      key(article, first, lot),
      key(article, first, otherLot),
    ]);
    equal(
      found
        .map((saved) => `${saved.lotId?.value}|${saved.quantity.value}|${saved.version}`)
        .sort()
        .join('|'),
      [`${lot.value}|11|2`, `${otherLot.value}|13|2`].sort().join('|'),
    );
  });

  test('stock repository rejects a first write that does not carry version one', async () => {
    const repository = await createRepository();

    // La ausencia cuenta como la version cero, asi que la primera escritura lleva uno y no otro numero.
    const thrown = await failureOf(
      repository.saveMany([atVersion(stock(article, first, lot, 11), 3)]),
    );

    ok(thrown instanceof StockVersionConflictError);
    equal(thrown.storedVersion, null);
    equal(thrown.version, 3);

    const found = await repository.findMany([key(article, first, lot)]);
    equal(found.length, 0);
  });

  test('stock repository conflicts when a stock that already exists is written again from version zero', async () => {
    const repository = await createRepository();
    await repository.replaceAll([atVersion(stock(article, first, lot, 11), 0)]);

    // La fila esta en cero y la escritura tambien: el previo tendria que ser -1, asi que no pisa.
    const thrown = await failureOf(
      repository.saveMany([atVersion(stock(article, first, lot, 15), 0)]),
    );

    ok(thrown instanceof StockVersionConflictError);
    equal(thrown.storedVersion, 0);

    const found = await repository.findMany([key(article, first, lot)]);
    equal(found[0]?.quantity.value, 11);
    equal(found[0]?.version, 0);
  });

  test('stock repository writes a batch that repeats a new identity at consecutive versions', async () => {
    const repository = await createRepository();

    // La ausencia cuenta como cero, asi que la primera aparicion lleva uno y la segunda dos: el lote
    // se escribe en orden y cada aparicion continua la version que dejo la anterior.
    await repository.saveMany([
      atVersion(stock(article, first, lot, 5), 1),
      atVersion(stock(article, first, lot, 9), 2),
    ]);
    const found = await repository.findMany([key(article, first, lot)]);

    equal(found.length, 1);
    equal(found[0]?.quantity.value, 9);
    equal(found[0]?.version, 2);
  });

  test('stock repository rejects a batch that repeats an identity at the same version', async () => {
    const repository = await createRepository();

    // La segunda aparicion lleva la version que la primera ya escribio: si se escribieran de a una,
    // la segunda no continuaria la fila. El lote se rechaza y no queda nada guardado.
    const thrown = await failureOf(
      repository.saveMany([stock(article, first, lot, 5), stock(article, first, lot, 9)]),
    );

    ok(thrown instanceof StockVersionConflictError);
    equal(thrown.name, 'StockVersionConflictError');
    equal(thrown.key.articleId.value, article.value);
    equal(thrown.key.warehouseId.value, first.value);
    equal(thrown.key.lotId?.value, lot.value);
    equal(thrown.version, 1);

    const found = await repository.findMany([key(article, first, lot)]);
    equal(found.length, 0);
  });

  test('stock repository rejects the whole batch when a stale stock shares it with a repeated identity', async () => {
    const repository = await createRepository();
    await repository.replaceAll([
      atVersion(stock(article, first, lot, 11), 2),
      atVersion(stock(article, first, otherLot, 13), 2),
    ]);

    // La identidad repetida continuaria su fila dos veces (2 -> 3 -> 4) y la de al lado no (lleva 4
    // sobre una fila en 2). Ninguna de las tres se escribe: media escritura dejaria el lote aplicado
    // a medias, y el rechazo nombra la clave que de verdad no continuaba.
    const thrown = await failureOf(
      repository.saveMany([
        atVersion(stock(article, first, lot, 21), 3),
        atVersion(stock(article, first, lot, 23), 4),
        atVersion(stock(article, first, otherLot, 25), 4),
      ]),
    );

    ok(thrown instanceof StockVersionConflictError);
    equal(thrown.key.lotId?.value, otherLot.value);
    equal(thrown.version, 4);
    equal(thrown.storedVersion, 2);

    const found = await repository.findMany([
      key(article, first, lot),
      key(article, first, otherLot),
    ]);
    equal(
      found
        .map((saved) => `${saved.lotId?.value}|${saved.quantity.value}|${saved.version}`)
        .sort()
        .join('|'),
      [`${lot.value}|11|2`, `${otherLot.value}|13|2`].sort().join('|'),
    );
  });

  test('stock repository replaces the stored stocks with the versions it is given, without comparing', async () => {
    const repository = await createRepository();
    await repository.replaceAll([atVersion(stock(article, first, lot, 11), 2)]);

    // La reconstruccion no compara versiones ni exige continuidad: escribe la que calculo, y solo la
    // guardada la empuja hacia arriba cuando se quedo atras.
    await repository.replaceAll([
      atVersion(stock(article, first, lot, 17), 7),
      atVersion(stock(article, second, null, 19), 0),
    ]);
    const found = await repository.findMany([
      key(article, first, lot),
      key(article, second, null),
    ]);

    equal(found.length, 2);
    equal(
      found
        .map((saved) => `${saved.warehouseId.value}|${saved.quantity.value}|${saved.version}`)
        .sort()
        .join('|'),
      [`${first.value}|17|7`, `${second.value}|19|0`].sort().join('|'),
    );
  });

  test('stock repository moves a replaced row past the version it was stored with', async () => {
    const repository = await createRepository();
    // La fila guardada quedo en cinco y la reconstruccion cuenta dos: el numero calculado alcanza
    // para un escritor que recien lee, no para uno que leyo la cinco antes de reconstruir.
    await repository.replaceAll([atVersion(stock(article, first, lot, 11), 5)]);

    await repository.replaceAll([atVersion(stock(article, first, lot, 17), 2)]);
    const found = await repository.findMany([key(article, first, lot)]);

    equal(found.length, 1);
    equal(found[0]?.quantity.value, 17);
    // La epoca: la version guardada empuja la calculada, y nadie queda con un numero que la continue.
    equal(found[0]?.version, 6);
  });

  test('stock repository rejects the write of a reader that read before the rebuild', async () => {
    const repository = await createRepository();
    await repository.replaceAll([atVersion(stock(article, first, lot, 11), 5)]);

    // El lector vivo leyo la cinco antes de la reconstruccion, asi que lleva la seis en la mano.
    await repository.replaceAll([atVersion(stock(article, first, lot, 17), 2)]);

    const stale = await failureOf(repository.saveMany([atVersion(stock(article, first, lot, 23), 6)]));

    ok(stale instanceof StockVersionConflictError);
    equal(stale.name, 'StockVersionConflictError');
    equal(stale.version, 6);
    equal(stale.storedVersion, 6);
    equal(stale.key.lotId?.value, lot.value);

    // La escritura vieja no pisa nada: la cantidad reconstruida queda como estaba.
    const kept = await repository.findMany([key(article, first, lot)]);
    equal(kept.length, 1);
    equal(kept[0]?.quantity.value, 17);
    equal(kept[0]?.version, 6);

    // Quien leyo despues de reconstruir tiene la seis y escribe la siete: esa si continua la fila.
    await repository.saveMany([atVersion(stock(article, first, lot, 23), 7)]);
    const found = await repository.findMany([key(article, first, lot)]);

    equal(found.length, 1);
    equal(found[0]?.quantity.value, 23);
    equal(found[0]?.version, 7);
  });

  test('stock repository writes the computed version for an identity the store does not have', async () => {
    const repository = await createRepository();
    await repository.replaceAll([atVersion(stock(article, first, lot, 11), 5)]);

    // La identidad nueva no tiene fila guardada de donde avanzar: la version es exactamente la que la
    // reconstruccion conto, sin bump.
    await repository.replaceAll([atVersion(stock(article, first, otherLot, 13), 2)]);
    const found = await repository.findMany([key(article, first, otherLot)]);

    equal(found.length, 1);
    equal(found[0]?.quantity.value, 13);
    equal(found[0]?.version, 2);
  });

  test('stock repository keeps the computed version when the stored one is already behind', async () => {
    const repository = await createRepository();
    await repository.replaceAll([atVersion(stock(article, first, lot, 11), 3)]);

    // El historial cuenta cuatro movimientos sobre una fila que quedo en tres: la guardada no empuja
    // nada porque el numero calculado ya esta adelante.
    await repository.replaceAll([atVersion(stock(article, first, lot, 17), 4)]);
    const found = await repository.findMany([key(article, first, lot)]);

    equal(found.length, 1);
    equal(found[0]?.quantity.value, 17);
    equal(found[0]?.version, 4);
  });
}
