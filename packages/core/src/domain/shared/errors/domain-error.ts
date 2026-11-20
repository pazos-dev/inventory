/**
 * Raiz de todos los errores de negocio del core.
 *
 * Quien llama puede atrapar `DomainError` y cubrir cualquier regla rota sin conocer el catalogo
 * de errores; los adaptadores lo traducen a su propio vocabulario (HTTP, SQL, mensajeria).
 */
export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
