/**
 * Datos crudos con los que se crea una existencia: articulo, almacen y lote.
 *
 * Primitivos porque es el borde: los arma el adaptador. La cantidad es estado y la fecha la pone
 * la entidad, asi que no viajan en el DTO. El lote es opcional: `null` o ausente es la existencia
 * sin lote, que es una existencia valida y distinta de las que si tienen lote.
 */
export interface CreateStockDto {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly lotId?: string | null;
  readonly quantity: number;
}

/**
 * Datos crudos de un minimo de existencia: articulo, almacen y cantidad.
 *
 * La clave es articulo + almacen, sin lote: el minimo se mide contra el total del par. `minimum`
 * en `0` y en `null` significan lo mismo —ese par no avisa— y la entidad normaliza el `0`.
 */
export interface StockMinimumDto {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly minimum: number | null;
}
