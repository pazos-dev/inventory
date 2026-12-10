import type {
  ArticleId,
  Movement,
  MovementId,
  MovementReader,
  PageQuery,
} from '@pazos-dev/inventory-core';

import type { PgSession } from '../pg/index.js';
import { MOVEMENT_COLUMNS, movementFromRow, type MovementRow } from './movement-row.js';

/**
 * Un cursor que no existe no puede responder una pagina vacia: el que recorre el historial leeria ese
 * vacio como el final y se quedaria con media historia, sin ninguna senal de que le falta el resto.
 * Fallar es la unica respuesta que no pierde historia, y el nombre deja reconocerla.
 */
export class UnknownMovementCursorError extends Error {
  readonly cursor: string;

  constructor(cursor: string) {
    super(`there is no movement with id ${cursor}: the history cannot continue from it`);

    this.name = 'UnknownMovementCursorError';
    this.cursor = cursor;
  }
}

/**
 * Lector del historial de movimientos.
 *
 * El orden del historial es el de registro y no el de `occurred_at`: la fecha es tiempo del negocio y
 * dos hechos pueden compartirla, asi que reproducir por fecha puede aplicar una salida antes que la
 * entrada que la hizo posible. `recorded_seq` es esa secuencia, y es tambien la clave estable de la
 * paginacion: `list` la usa para que `offset` signifique lo mismo en cada viaje y `listAfter` para
 * cortar el rango, que no recorre lo ya leido.
 */
export class PgMovementReader implements MovementReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findById(id: MovementId): Promise<Movement | null> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<MovementRow>(
      `select ${MOVEMENT_COLUMNS} from movement where company_id = $1 and id = $2`,
      [company.value, id.value],
    );
    const row = rows[0];

    return row === undefined ? null : movementFromRow(row);
  }

  async list(query: PageQuery): Promise<readonly Movement[]> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<MovementRow>(
      `select ${MOVEMENT_COLUMNS} from movement where company_id = $1 ` +
        'order by recorded_seq limit $2 offset $3',
      [company.value, query.limit, query.offset],
    );

    return rows.map(movementFromRow);
  }

  /**
   * Una sola pasada de rango sobre `movement_recorded_seq_key`: el cursor se traduce a su secuencia y
   * la pagina es lo que sigue, sin recorrer lo anterior.
   */
  async listAfter(after: MovementId | null, limit: number): Promise<readonly Movement[]> {
    const company = this.#session.requireCompany();

    if (after === null) {
      const { rows } = await this.#session.query<MovementRow>(
        `select ${MOVEMENT_COLUMNS} from movement where company_id = $1 ` +
          'order by recorded_seq limit $2',
        [company.value, limit],
      );

      return rows.map(movementFromRow);
    }

    // El subselect que resuelve el cursor filtra por la empresa: el mismo id puede existir en otra y
    // sin el alcance devolveria mas de una fila en vez de una secuencia.
    const { rows } = await this.#session.query<MovementRow>(
      `select ${MOVEMENT_COLUMNS} from movement ` +
        'where company_id = $1 ' +
        'and recorded_seq > (select recorded_seq from movement where company_id = $1 and id = $2) ' +
        'order by recorded_seq limit $3',
      [company.value, after.value, limit],
    );

    // Una pagina vacia es el final de la historia o un cursor que no existe, y solo el cursor lo
    // distingue: se paga una lectura por clave primaria la unica vez que la pagina vuelve vacia.
    if (rows.length === 0) {
      await this.#requireCursor(after);
    }

    return rows.map(movementFromRow);
  }

  async #requireCursor(after: MovementId): Promise<void> {
    const company = this.#session.requireCompany();

    const { rowCount } = await this.#session.query(
      'select 1 from movement where company_id = $1 and id = $2',
      [company.value, after.value],
    );

    if (rowCount === 0) {
      throw new UnknownMovementCursorError(after.value);
    }
  }

  async findByReference(reference: string): Promise<readonly Movement[]> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<MovementRow>(
      `select ${MOVEMENT_COLUMNS} from movement where company_id = $1 and reference = $2 ` +
        'order by recorded_seq',
      [company.value, reference],
    );

    return rows.map(movementFromRow);
  }

  async findByArticle(articleId: ArticleId, query: PageQuery): Promise<readonly Movement[]> {
    const company = this.#session.requireCompany();

    const { rows } = await this.#session.query<MovementRow>(
      `select ${MOVEMENT_COLUMNS} from movement where company_id = $1 and article_id = $2 ` +
        'order by recorded_seq limit $3 offset $4',
      [company.value, articleId.value, query.limit, query.offset],
    );

    return rows.map(movementFromRow);
  }
}
