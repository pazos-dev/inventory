import { ApplicationError } from '@pazos-dev/inventory-core';

/**
 * El catalogo de articulos que se inyecto responde por otra empresa.
 *
 * El inventario no le pasa la empresa al catalogo —la empresa es del alcance, no del pedido—, asi que
 * la unica forma de que la pregunta caiga en el mismo alcance es que el catalogo este armado para la
 * misma empresa que el motor. Se comprueba al armar las dependencias del movimiento: descubrirlo en el
 * primer articulo desconocido seria demasiado tarde y con la forma equivocada.
 */
export class CatalogScopeMismatchError extends ApplicationError {
  readonly engine: string;
  readonly catalog: string;

  constructor(engine: string, catalog: string) {
    super(
      `the article catalogue responds for ${catalog}, and this engine is scoped to ${engine}: ` +
        'inject the catalogue of the same company',
      'CatalogScopeMismatchError',
    );

    this.engine = engine;
    this.catalog = catalog;
  }
}
