import { TextRules } from '../../shared/rules/text.js';
import { LotIdError } from '../errors.js';

/**
 * Referencia al lote de un articulo.
 *
 * El inventario no define el lote ni su fecha: guarda la clave con la que quien registra el
 * movimiento lo identifica. Aca se recorta, porque dos cargas del mismo lote tienen que referirse
 * al mismo lote; su formato y su existencia son de quien lo declara.
 */
export class LotId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw LotIdError.invalid();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: LotId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
