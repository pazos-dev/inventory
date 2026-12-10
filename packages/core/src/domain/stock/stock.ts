import type { LocationId } from '../location/index.js';
import { ArticleId } from '../shared/index.js';
import { Quantity } from '../shared/value-objects/quantity.js';
import { WarehouseId } from '../warehouse/index.js';
import type { CreateStockDto } from './dto.js';
import { StockRules } from './rules.js';
import type { LotId } from './value-objects/lot-id.js';

/**
 * Existencia de un articulo dentro de un almacen, de un lote y de una ubicacion fisica.
 *
 * Entidad: su identidad es el articulo + el almacen + el lote + la ubicacion, y la cantidad es
 * estado, no identidad. Dos lotes del mismo articulo en el mismo almacen son dos existencias
 * distintas: el lote no es un atributo de la cantidad, es parte de que estamos contando. Lo mismo
 * pasa con la ubicacion: dos estantes del mismo almacen y del mismo lote son dos existencias, no un
 * saldo repartido. Lote y ubicacion son opcionales, y `null` es la existencia sin lote o sin ubicar,
 * no la ausencia de existencia.
 *
 * Es la proyeccion materializada del historial de movimientos: se puede reconstruir y nunca se
 * edita a mano, solo aumenta o disminuye con operaciones explicitas.
 *
 * La fecha de actualizacion no vive aca: es una columna de la tabla que escribe la persistencia.
 * Asi una existencia leida de la base conserva la verdad de lo almacenado, en vez de que el
 * constructor la pise con la hora del request, y el dominio no carga con un reloj que no le toca.
 *
 * La version tampoco es identidad ni cantidad: es la cuenta de escrituras que la existencia lleva, y
 * viaja con la entidad para que la escritura que sale de una lectura diga cual creyo leer. La
 * identidad que todavia no tiene fila esta en `0`, asi que su primera escritura lleva `1`.
 */
export class Stock {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly lotId: LotId | null;
  readonly locationId: LocationId | null;
  readonly quantity: Quantity;
  readonly version: number;

  constructor(dto: CreateStockDto) {
    this.articleId = new ArticleId(dto.articleId);
    this.warehouseId = new WarehouseId(dto.warehouseId);
    this.lotId = StockRules.lotOrNull(dto.lotId);
    this.locationId = StockRules.locationOrNull(dto.locationId);
    this.quantity = new Quantity(dto.quantity);
    this.version = StockRules.version(dto.version);
    Object.freeze(this);
  }

  /** Primer ingreso a una identidad: la existencia existe con cero unidades y la crea el constructor. */
  static zero(
    articleId: ArticleId,
    warehouseId: WarehouseId,
    lotId: LotId | null,
    locationId: LocationId | null,
  ): Stock {
    return new Stock({
      articleId: articleId.value,
      warehouseId: warehouseId.value,
      lotId: lotId?.value ?? null,
      locationId: locationId?.value ?? null,
      quantity: 0,
    });
  }

  get isEmpty(): boolean {
    return this.quantity.isZero;
  }

  /** Suma existencia y devuelve una existencia nueva: la actual no se muta nunca. */
  increase(quantity: Quantity): Stock {
    return this.next(this.quantity.add(quantity));
  }

  /** Resta existencia. Si no alcanza, la regla falla y la existencia actual queda intacta. */
  decrease(quantity: Quantity): Stock {
    return this.next(StockRules.quantityAfterDecrease(this.quantity, quantity));
  }

  /** Igualdad por identidad: mismo articulo, almacen, lote y ubicacion. */
  equals(other: Stock): boolean {
    return (
      this.articleId.equals(other.articleId) &&
      this.warehouseId.equals(other.warehouseId) &&
      StockRules.sameLot(this.lotId, other.lotId) &&
      StockRules.sameLocation(this.locationId, other.locationId)
    );
  }

  private next(quantity: Quantity): Stock {
    return new Stock({
      articleId: this.articleId.value,
      warehouseId: this.warehouseId.value,
      lotId: this.lotId?.value ?? null,
      locationId: this.locationId?.value ?? null,
      quantity: quantity.value,
      // La version que la fila va a tener una vez escrita, no la que tenia: quien escribe no la suma.
      version: this.version + 1,
    });
  }
}
