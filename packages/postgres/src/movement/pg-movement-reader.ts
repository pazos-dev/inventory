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
 * Lector del historial de movimientos.
 *
 * El orden del historial es el de registro y no el de `occurred_at`: la fecha es tiempo del negocio y
 * dos hechos pueden compartirla, asi que reproducir por fecha puede aplicar una salida antes que la
 * entrada que la hizo posible. `recorded_seq` es esa secuencia, y es tambien la clave estable de la
 * paginacion para que `offset` signifique lo mismo en cada viaje.
 */
export class PgMovementReader implements MovementReader {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findById(id: MovementId): Promise<Movement | null> {
    const { rows } = await this.#session.query<MovementRow>(
      `select ${MOVEMENT_COLUMNS} from movement where id = $1`,
      [id.value],
    );
    const row = rows[0];

    return row === undefined ? null : movementFromRow(row);
  }

  async list(query: PageQuery): Promise<readonly Movement[]> {
    const { rows } = await this.#session.query<MovementRow>(
      `select ${MOVEMENT_COLUMNS} from movement order by recorded_seq limit $1 offset $2`,
      [query.limit, query.offset],
    );

    return rows.map(movementFromRow);
  }

  async findByReference(reference: string): Promise<readonly Movement[]> {
    const { rows } = await this.#session.query<MovementRow>(
      `select ${MOVEMENT_COLUMNS} from movement where reference = $1 order by recorded_seq`,
      [reference],
    );

    return rows.map(movementFromRow);
  }

  async findByArticle(articleId: ArticleId, query: PageQuery): Promise<readonly Movement[]> {
    const { rows } = await this.#session.query<MovementRow>(
      `select ${MOVEMENT_COLUMNS} from movement where article_id = $1 ` +
        'order by recorded_seq limit $2 offset $3',
      [articleId.value, query.limit, query.offset],
    );

    return rows.map(movementFromRow);
  }
}
