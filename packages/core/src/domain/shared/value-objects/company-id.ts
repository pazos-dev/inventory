import { CompanyIdError } from '../errors/company-id-errors.js';
import { TextRules } from '../rules/text.js';

/**
 * Referencia a la empresa del motor de empresas.
 *
 * El inventario no define la empresa, su razon social ni su ciclo de vida: guarda la clave con la
 * que el otro motor la identifica y la usa para aislar sus filas. Aca se recorta, porque dos cargas
 * del mismo identificador tienen que referirse a la misma empresa; el formato del codigo y su
 * unicidad son responsabilidad de ese motor.
 */
export class CompanyId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw CompanyIdError.invalid();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: CompanyId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
