import { equal, ok } from 'node:assert/strict';
import test from 'node:test';

import type { ArticleCatalog } from '../application/movement/index.js';
import type { LotPolicy } from '../domain/movement/index.js';
import { ArticleId, CompanyId } from '../domain/shared/index.js';

/** Un articulo del sembrado: la suite pregunta por el y espera esa politica de lote. */
export interface ArticleCatalogSeed {
  readonly articleId: string;
  readonly lotPolicy: LotPolicy;
}

/**
 * El catalogo es otro motor y el puerto solo pregunta, asi que el sembrado es cosa del adaptador:
 * la suite le entrega los articulos que sus casos necesitan y el los deja en su propio store.
 */
export interface ArticleCatalogContractFactory {
  readonly createCatalog: (
    seed: readonly ArticleCatalogSeed[],
  ) => ArticleCatalog | Promise<ArticleCatalog>;
}

/** Uno de cada politica: el caso comprueba que la respuesta trae la del articulo y no una fija. */
const sample: readonly ArticleCatalogSeed[] = [
  { articleId: 'ART-1', lotPolicy: 'none' },
  { articleId: 'ART-2', lotPolicy: 'required' },
];

const unknown = new ArticleId('ART-UNKNOWN');

export function articleCatalogContract({ createCatalog }: ArticleCatalogContractFactory): void {
  test('article catalog answers for the company it was armed with', async () => {
    const catalog = await createCatalog(sample);

    // La empresa es del alcance y no del pedido: el inventario pregunta por el id y confia en que el
    // catalogo sea el de su misma empresa. Un adaptador que no declare la suya no se puede armar.
    ok(catalog.company instanceof CompanyId, 'el catalogo no declara por que empresa responde');
  });

  test('article catalog answers exists: true with the policy of a known article', async () => {
    const catalog = await createCatalog(sample);

    for (const expected of sample) {
      // Una sola consulta responde las dos cosas: si existe y con que politica aplica el lote.
      const described = await catalog.describe(new ArticleId(expected.articleId));

      equal(described.exists, true);
      equal(described.lotPolicy, expected.lotPolicy);
    }
  });

  test('article catalog answers exists: false for an unknown article', async () => {
    const catalog = await createCatalog(sample);

    const described = await catalog.describe(unknown);

    equal(described.exists, false);
  });

  test('article catalog reports a lot policy of none or required', async () => {
    const catalog = await createCatalog(sample);

    for (const id of [...sample.map((item) => new ArticleId(item.articleId)), unknown]) {
      const { lotPolicy } = await catalog.describe(id);

      ok(lotPolicy === 'none' || lotPolicy === 'required', `unexpected lot policy ${lotPolicy}`);
    }
  });
}
