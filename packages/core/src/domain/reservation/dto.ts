/**
 * Datos crudos con los que se crea una reserva.
 *
 * Primitivos porque es el borde: los arma el adaptador desde JSON, SQL o un formulario. La reserva
 * es de un articulo en un almacen, y el lote y la ubicacion son opcionales: `null` o ausente es
 * "cualquier lote" y "cualquier ubicacion", porque cual se toma se decide al consumir, no al
 * reservar.
 *
 * El estado no viaja aca: una reserva nace activa y solo cambia por una transicion explicita, asi
 * que un alta no puede guardar una reserva ya consumida. El vencimiento si viaja porque es dato, no
 * reloj: el core nunca lee la hora.
 */
export interface CreateReservationDto {
  readonly id: string;
  readonly articleId: string;
  readonly warehouseId: string;
  readonly lotId?: string | null;
  readonly locationId?: string | null;
  readonly quantity: number;
  readonly reference: string;
  readonly expiresAt?: Date | null;
}
