/**
 * Una transaccion abierta no puede cambiar de nivel de aislamiento: pedir `snapshot` adentro de una
 * transaccion que no lo es devolveria una foto que no existe. Fingir que se aplico es peor que
 * fallar, porque la reconstruccion creeria leer un historial quieto.
 */
export class SnapshotUnavailableError extends Error {
  constructor() {
    super('a snapshot unit of work cannot join a transaction that did not open as snapshot');

    this.name = 'SnapshotUnavailableError';
  }
}
