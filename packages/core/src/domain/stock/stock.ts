import { ArticleId } from '../article/index.js';
import { Quantity } from '../shared/value-objects/quantity.js';
import { WarehouseId } from '../warehouse/index.js';
import type { CreateStockDto } from './dto.js';
import { InsufficientStockError } from './errors.js';
import { canCover } from './rules.js';

/**
 * Existencia de un articulo dentro de un almacen.
 *
 * Entidad: su identidad es el par articulo + almacen, y la cantidad es estado, no identidad. Es la
 * proyeccion materializada del historial de movimientos: se puede reconstruir y nunca se edita a
 * mano, solo aumenta o disminuye con operaciones explicitas.
 *
 * La fecha de actualizacion no vive aca: es una columna de la tabla que escribe la persistencia.
 * Asi una existencia leida de la base conserva la verdad de lo almacenado, en vez de que el
 * constructor la pise con la hora del request, y el dominio no carga con un reloj que no le toca.
 */
export class Stock {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly quantity: Quantity;

  constructor(dto: CreateStockDto) {
    this.articleId = new ArticleId(dto.articleId);
    this.warehouseId = new WarehouseId(dto.warehouseId);
    this.quantity = new Quantity(dto.quantity);
    Object.freeze(this);
  }

  get isEmpty(): boolean {
    return this.quantity.isZero;
  }

  /** Suma existencia y devuelve una existencia nueva: la actual no se muta nunca. */
  increase(quantity: Quantity): Stock {
    return this.next(this.quantity.add(quantity));
  }

  /** Resta existencia. Si no alcanza, no hay existencia parcial: falla y la actual queda intacta. */
  decrease(quantity: Quantity): Stock {
    if (!canCover(this.quantity, quantity)) {
      throw new InsufficientStockError(
        `insufficient stock: available ${this.quantity.value}, requested ${quantity.value}`,
      );
    }

    return this.next(this.quantity.subtract(quantity));
  }

  /** Igualdad por identidad: mismo articulo en el mismo almacen. La cantidad no la define. */
  equals(other: Stock): boolean {
    return this.articleId.equals(other.articleId) && this.warehouseId.equals(other.warehouseId);
  }

  private next(quantity: Quantity): Stock {
    return new Stock({
      articleId: this.articleId.value,
      warehouseId: this.warehouseId.value,
      quantity: quantity.value,
    });
  }
}
