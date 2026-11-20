import { DomainError } from '../shared/errors/domain-error.js';

/**
 * Raiz de los errores del agregado almacen.
 *
 * Mantiene la misma jerarquia que Article: DomainError -> WarehouseError -> error concreto, para
 * que un adaptador distinga el agregado que fallo sin enumerar cada caso.
 */
export class WarehouseError extends DomainError {}

export class InvalidWarehouseIdError extends WarehouseError {}

export class InvalidWarehouseNameError extends WarehouseError {}
