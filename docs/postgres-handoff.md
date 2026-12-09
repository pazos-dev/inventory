# Handoff: `packages/postgres`

> **Estado: cumplido.** Este handoff se ejecutó en la rama `feat/postgres-adapter`: existe
> `packages/postgres` (`@pazos-dev/inventory-postgres`), con `schema.sql` que reconstruye la base de
> cero, `PgSession` / `PgUnitOfWork` y las clases de cada área implementando los puertos del motor
> —todos salvo el catálogo de artículos, que es de otro módulo—. Pasa **14 suites de contrato y 115
> pruebas** contra un Postgres real, con el esquema recién aplicado en cada caso, y el diseño de la
> base vive en `design/postgres-schema/` (artboard `01-esquema.html`, con el diagrama ER). La base
> decidida es el **Postgres local ya instalado**, con un clúster descartable en `/tmp/inventory-pg`
> cuando no hay `DATABASE_URL`.
>
> Lo que sigue es el documento como se escribió: vale como historia. El esquema real y el detalle
> vigente están en `packages/postgres/schema.sql` y `packages/postgres/README.md`.

Este documento deja la sesión siguiente lista para escribir el adaptador de Postgres sin
reconstruir contexto. Estado al momento de escribirlo: rama `feat/warehouse-crud`, 34 commits,
358 tests verdes, `packages/core` completo.

## Qué hay hoy

`packages/core` es el motor: decide y ordena, no persiste. Tiene dominio, capa de aplicación con
puertos, y 15 suites de contrato que cualquier adaptador tiene que pasar.

| Concepto | Identidad | Reglas que ya están en el motor |
| --- | --- | --- |
| `Warehouse` | id | nombre obligatorio; no se borra si tiene existencias o ubicaciones |
| `Location` | id; forma exacta en segmentos (`E-A-3` es derivado) | 1 a 4 segmentos sin el separador; no se muda de almacén |
| `Stock` | artículo + almacén + lote + ubicación (lote y ubicación opcionales, `null` = sin lote / sin ubicar) | cantidad entera no negativa; nunca queda negativa |
| `StockMinimum` | artículo + almacén | `0` se normaliza a `null`; el aviso compara **disponible** |
| `Movement` | id | motivo obligatorio y acotado por dirección; referencia opaca; efectos congelados y ordenados salida → entrada; sin self-transfer de la identidad completa |
| `Reservation` | id | `active` → `consumed` / `released` / `expired`; nunca vuelve a activa; vencimiento es dato |

## Lo que el adaptador tiene que proveer

### Esquema

```sql
CREATE TABLE warehouse (
  id    text PRIMARY KEY,
  name  text NOT NULL
);

CREATE TABLE location (
  id           text PRIMARY KEY,
  warehouse_id text NOT NULL REFERENCES warehouse (id),
  segments     text[] NOT NULL,
  code         text NOT NULL,
  UNIQUE (warehouse_id, code)
);

CREATE TABLE movement (
  id                       text PRIMARY KEY,
  article_id               text NOT NULL,
  reason                   text NOT NULL,
  reference                text,
  origin_warehouse_id      text REFERENCES warehouse (id),
  origin_lot_id            text,
  origin_location_id       text REFERENCES location (id),
  destination_warehouse_id text REFERENCES warehouse (id),
  destination_lot_id       text,
  destination_location_id  text REFERENCES location (id),
  quantity                 integer NOT NULL CHECK (quantity > 0),
  occurred_at              timestamptz NOT NULL,
  -- secuencia de registro: es el orden en que los hechos se aceptaron, y el rebuild lo necesita
  recorded_seq             bigserial NOT NULL UNIQUE
);

CREATE TABLE stock (
  article_id   text NOT NULL,
  warehouse_id text NOT NULL REFERENCES warehouse (id),
  lot_id       text,
  location_id  text REFERENCES location (id),
  quantity     integer NOT NULL CHECK (quantity >= 0),
  UNIQUE NULLS NOT DISTINCT (article_id, warehouse_id, lot_id, location_id)
);

CREATE TABLE stock_minimum (
  article_id   text NOT NULL,
  warehouse_id text NOT NULL REFERENCES warehouse (id),
  minimum      integer,
  PRIMARY KEY (article_id, warehouse_id)
);

CREATE TABLE reservation (
  id           text PRIMARY KEY,
  article_id   text NOT NULL,
  warehouse_id text NOT NULL REFERENCES warehouse (id),
  lot_id       text,
  location_id  text REFERENCES location (id),
  quantity     integer NOT NULL CHECK (quantity > 0),
  status       text NOT NULL,
  reference    text NOT NULL,
  expires_at   timestamptz
);

CREATE INDEX reservation_active_pair ON reservation (article_id, warehouse_id) WHERE status = 'active';
CREATE INDEX reservation_reference ON reservation (reference);
CREATE INDEX movement_reference ON movement (reference);
CREATE INDEX movement_article ON movement (article_id, recorded_seq);
```

### Cuatro decisiones que no son obvias

1. **`NULLS NOT DISTINCT` en el `UNIQUE` de `stock`** (Postgres 15+) o un índice sobre
   `COALESCE(lot_id, '')` y `COALESCE(location_id, '')`. Sin eso, dos filas con lote `NULL` no
   colisionan y la idempotencia del stock se rompe para los artículos sin lote.
2. **`recorded_seq bigserial`**: `MovementReader.list` promete el **orden de registro**, no
   `occurredAt`. El adaptador ordena por esa columna, y no hay otra forma de cumplirlo.
3. **Idempotencia por constraint, nunca por lectura previa**: `insert` de movimiento y de reserva
   usan `INSERT ... ON CONFLICT (id) DO NOTHING` y, si no insertó, leen y devuelven el guardado.
4. **Aislamiento y exclusión**: `StockRebuild` pide
   `UnitOfWork.run(work, { isolation: 'snapshot', exclusive: true })`. El adaptador tiene que traducir
   `snapshot` a `REPEATABLE READ`/`SERIALIZABLE` o bloquear el historial, y `exclusive` a un bloqueo
   tomado **antes** de la primera lectura. Las dos cosas son distintas: el snapshot fija el instante
   de la lectura, la exclusión impide que otro commitee mientras se reescribe la proyección. Sin la
   segunda, el movimiento que entra en el medio queda en `movement` y no en `stock` cuando cae en una
   identidad que la foto no tenía, y cuando cae en una que sí tenía el `delete` de la reescritura
   choca con esa fila y Postgres aborta la ventana con `40001`.

### Las 15 suites de contrato

`movementWriterContract`, `movementReaderContract`, `stockReaderContract`, `stockRepositoryContract`,
`stockMinimumReaderContract`, `stockMinimumWriterContract`, `warehouseReaderContract`,
`warehouseWriterContract`, `locationReaderContract`, `locationWriterContract`,
`reservationReaderContract`, `reservationWriterContract`, `unitOfWorkContract`,
`articleCatalogContract`, `locationDirectoryContract`.

Se importan del subpath `@pazos-dev/inventory-core/contracts`. Cada una recibe un factory (o un
`createHarness` con lector y escritor) y registra sus casos; el adaptador sólo las invoca desde su
propio `tests/*.test.mjs`, con `TRUNCATE` por caso.

Ojo: `stockReaderContract` y `stockRepositoryContract` exigen el gancho `seedStocks`, y
`stockMinimumReaderContract` exige `seedMinimums`; un adaptador de sólo lectura tiene que pasarlos.

## Lo primero que hay que decidir en la sesión nueva (ya decidido, ver arriba)

**Con qué base correr los contratos.** Dos opciones:

- `docker-compose.yml` en el repo con Postgres 16 y `DATABASE_URL` por defecto a `localhost`.
  **Descartada:** no hay Docker en el repo.
- Un `DATABASE_URL` de una base de pruebas que aporte el humano, sin Docker en el repo.
  **Tomada:** el Postgres del sistema, y el paquete levanta su propio clúster descartable cuando la
  variable falta.

Sin una de las dos, el paquete se puede escribir pero no verificar, y un adaptador sin los
contratos corriendo no es un adaptador terminado.

## Orden de trabajo propuesto

1. `packages/postgres/package.json` (`@pazos-dev/inventory-postgres`, dependencia `pg` y `@types/pg`),
   `tsconfig` que extienda el de core, `src/index.ts` y `schema.sql`.
2. `PgUnitOfWork` (transacción con `isolation`), `PgWarehouseReader/Writer`,
   `PgLocationReader/Writer`: los más simples, y estrenan las suites.
3. `PgMovementReader/Writer` con `recorded_seq` y `ON CONFLICT DO NOTHING`.
4. `PgStockReader/Repository` con `findByPairs`, `findByArticle` con filtro, `findByLocation`,
   `saveMany` con `ON CONFLICT ... DO UPDATE`, `replaceAll` con `DELETE` + `INSERT`.
5. `PgStockMinimumReader/Writer`, `PgReservationReader/Writer`.
6. `PgArticleCatalog` y `PgLocationDirectory` son **clientes de otros motores**, no tablas propias:
   decidir si van acá o en otro paquete.
   **Tomada:** `PgLocationDirectory` va en este paquete, porque `location` es tabla del inventario;
   `PgArticleCatalog` no se implementa acá, porque el catálogo es de otro módulo.
7. Correr `pnpm check` con los 15 contratos contra la base real.

## Deuda anotada, no bloqueante

- La clave de par (artículo + almacén) es el último constructor de clave suelto en `src/`.
- Tres dobles de test reimplementan la identidad de la existencia porque leen el paquete compilado.
- `Stock.zero` y `Stock.next` arman el mismo DTO dos veces.
- Los contratos viajan en `dist/` del paquete publicado (el paquete arrastra `node:test`).

## Cómo retomar

```bash
git switch feat/warehouse-crud
pnpm check                     # 358 tests, sin base de datos
```

Y después, con la base decidida, crear `packages/postgres` y empezar por `PgUnitOfWork` y los
lectores de almacén y ubicación: son los que estrenan el examen de contrato.
