/**
 * Datos crudos con los que se crea un articulo.
 *
 * El DTO lleva primitivos porque es el borde: lo arma el adaptador desde JSON, SQL o un formulario.
 * La entidad es la que valida y convierte cada campo en su objeto de valor.
 */
export interface CreateArticleDto {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly unitOfMeasure: string;
}
