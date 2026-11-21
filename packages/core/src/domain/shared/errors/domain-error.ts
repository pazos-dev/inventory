/**
 * Raiz de todos los errores de negocio del core.
 *
 * Quien llama puede atrapar `DomainError` y cubrir cualquier regla rota sin conocer el catalogo
 * de errores; los adaptadores lo traducen a su propio vocabulario (HTTP, SQL, mensajeria).
 *
 * El nombre identifica el error concreto aunque la clase sea la misma: las entidades construyen
 * sus errores con constructores nombrados, asi nadie necesita importar una clase por cada caso.
 */
export class DomainError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }
}
