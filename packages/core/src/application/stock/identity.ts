import type { LocationId } from '../../domain/location/index.js';
import type { ArticleId } from '../../domain/shared/index.js';
import type { LotId } from '../../domain/stock/value-objects/lot-id.js';
import type { WarehouseId } from '../../domain/warehouse/index.js';

/** Lo que la identidad de una existencia lleva ademas del articulo. */
export interface StockIdentityParts {
  readonly warehouseId: WarehouseId;
  readonly lotId: LotId | null;
  readonly locationId: LocationId | null;
}

/**
 * Clave en memoria de una existencia: un JSON de los cuatro valores, no una concatenacion, asi
 * ningun lote ni ninguna ubicacion puede fabricar la clave de otra partiendo el separador.
 *
 * Es una sola porque el registro y la reconstruccion tienen que correlacionar igual: dos claves
 * distintas para la misma existencia serian dos existencias.
 */
export function stockIdentity(articleId: ArticleId, parts: StockIdentityParts): string {
  return JSON.stringify([
    articleId.value,
    parts.warehouseId.value,
    parts.lotId?.value ?? null,
    parts.locationId?.value ?? null,
  ]);
}

/**
 * Clave en memoria del par articulo + almacen: el minimo, la reserva y el bloqueo por par no
 * distinguen ni lote ni ubicacion.
 *
 * Es un JSON y no una concatenacion por la misma razon que la identidad de la existencia: ningun
 * identificador puede fabricar la clave de otro par partiendo el separador.
 */
export function pairIdentity(articleId: ArticleId, warehouseId: WarehouseId): string {
  return JSON.stringify([articleId.value, warehouseId.value]);
}
