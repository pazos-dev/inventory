import { ArticleId } from '../shared/index.js';
import type { Quantity } from '../shared/value-objects/quantity.js';
import { WarehouseId } from '../warehouse/index.js';
import type { StockMinimumDto } from './dto.js';
import { StockRules } from './rules.js';

/**
 * Minimo de existencia de un articulo dentro de un almacen.
 *
 * La clave es articulo + almacen, nunca el lote: con varios lotes el minimo se mide contra la suma
 * del par, asi que no es una propiedad de una existencia. `minimum` en `null` es «sin minimo» y el
 * constructor normaliza `0` a `null`, para que haya una sola forma de decir que el par no avisa.
 */
export class StockMinimum {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly minimum: Quantity | null;

  constructor(dto: StockMinimumDto) {
    this.articleId = new ArticleId(dto.articleId);
    this.warehouseId = new WarehouseId(dto.warehouseId);
    this.minimum = StockRules.minimumOrNull(dto.minimum);
    Object.freeze(this);
  }

  /** Igualdad por identidad: mismo articulo en el mismo almacen, sin importar el valor. */
  equals(other: StockMinimum): boolean {
    return this.articleId.equals(other.articleId) && this.warehouseId.equals(other.warehouseId);
  }
}
