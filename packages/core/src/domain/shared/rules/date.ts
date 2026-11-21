/** Reglas de fecha que comparten las entidades. */
export class DateRules {
  private constructor() {}

  /** Marca de tiempo valida. El dominio no lee el reloj: la fecha la aporta quien llama. */
  static isValidDate(value: unknown): value is Date {
    return value instanceof Date && !Number.isNaN(value.getTime());
  }
}
