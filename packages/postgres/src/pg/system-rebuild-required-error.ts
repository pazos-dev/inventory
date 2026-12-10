import { ApplicationError } from '@pazos-dev/inventory-core';

/**
 * Una reconstruccion global enumera las empresas de la base y reescribe las existencias de todas. Una
 * instancia acotada a una empresa no puede pedirla: no alcanza a las demas al leer, pero reescribiria
 * filas que no son suyas, y el alcance es la unica cosa que separa a una empresa de otra.
 *
 * Es del catalogo y no un `Error` plano: quien atrapa `ApplicationError` clasifica el fallo sin
 * conocer esta clase.
 */
export class SystemRebuildRequiredError extends ApplicationError {
  readonly company: string;

  constructor(company: string) {
    super(
      `a rebuild of every company belongs to a system instance: this one is scoped to ${company}`,
      'SystemRebuildRequiredError',
    );

    this.company = company;
  }
}
