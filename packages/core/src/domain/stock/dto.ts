/**
 * Identidad de una existencia: articulo y almacen.
 *
 * Primitivos porque es el borde: los arma el adaptador. La cantidad es estado y la fecha la pone
 * la entidad, asi que no viajan en el DTO.
 */
export interface CreateStockDto {
  readonly articleId: string;
  readonly warehouseId: string;
  readonly quantity: number;
}
