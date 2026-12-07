# Feature: adaptador Postgres de `packages/core`

Rama `feat/postgres-adapter`. Paquete nuevo `packages/postgres` que implementa los puertos del
motor y pasa sus suites de contrato contra una base real, más `design/postgres-schema/` con el
diseño de la base. Handoff de partida: `docs/postgres-handoff.md`.

## Specs

- **S1** — `packages/postgres` es un paquete del monorepo (`@pazos-dev/inventory-postgres`), ESM
  `NodeNext`, named exports, un `index.ts` por carpeta de `src/`, y `schema.sql` que reconstruye el
  esquema de cero con `psql -f`. No hay migraciones: "no tienes que hacer migraciones la bd se puede
  reconstruir en caso de cambio porque aqui no hay datos ni informacion sensible".
- **S2** — El adaptador implementa los puertos de `packages/core` y pasa las suites de contrato
  contra un Postgres real, salvo `articleCatalogContract`: los artículos son de otro módulo,
  "no solo inventario y lo que tiene que hacer inventario lo demas es trabajo para otro modulo y no
  interesa aqui". `LocationDirectory` sí entra: las ubicaciones son tabla del inventario.
- **S3** — La base de los contratos es el Postgres ya instalado en la máquina (elección del humano,
  sin Docker), tomada de `DATABASE_URL`; cada caso de contrato arranca de un esquema limpio.
- **S4** — El diseño de la base vive en `design/postgres-schema/`, abierto en el canvas de Gentle
  Design, y contiene el diagrama ER como imagen: "un design donde va a estar el diseno de la bd en
  una imagen con su diagrama".
- **S5** — Nada del esquema sobrevive por sí solo: `schema.sql` es la única fuente de verdad y
  `pnpm check` tiene que poder reconstruir la base sin datos previos ni pasos manuales ocultos.

## Tasks

- **T1** — Scaffolding del paquete (`package.json`, `tsconfig`, `schema.sql`, cliente `pg`, `PgUnitOfWork`, helper de test que aplica el esquema y trunca). Cubre S1, S3, S5. Commit propio.
- **T2** — `PgWarehouseReader/Writer`, `PgLocationReader/Writer`, `PgLocationDirectory` + las 5 suites. Cubre S2. Commit propio.
- **T3** — `PgMovementReader/Writer` con `recorded_seq` y `INSERT ... ON CONFLICT (id) DO NOTHING` + 2 suites. Cubre S2. Commit propio.
- **T4** — `PgStockReader/Repository`, `PgStockMinimumReader/Writer`, `PgReservationReader/Writer` + 6 suites. Cubre S2. Commit propio.
- **T5** — `design/postgres-schema/` con el diagrama ER, decisiones y mapa puerto → tabla, abierto en el canvas. Cubre S4. Commit propio.
- **T6** — Verificación completa: 14 suites contra la base real, `pnpm check` de todo el monorepo, README del paquete y `docs/postgres-handoff.md` actualizado. Cubre S1-S5.

## Log

- **L1** — "seguimos con postgrees, parte de todo vas a tener unndesing donde va a estar elmdiseño de la bd en una imagen con su diagrama. y no tienes que hacer migraciones la bd se puede reconstruir en caso de cmabioa poruqe aqui no hay datos ni informacion sensible"
- **L2** — Decisiones del humano: la base es el Postgres local ya instalado (sin Docker ni URL externa); el diseño va como artboard de Gentle Design en `design/postgres-schema/`; catálogos de otros módulos fuera de alcance: "no solo inventario y lonque tiene uqe hacer inventario londemas es trbaajo para otro modulo y no interesna aqui".
- **L3** — El Postgres del sistema (18.6) no tiene rol para el usuario `zero` y no hay `sudo` sin
  contraseña. Se levanta un clúster descartable propio con `initdb` en `/tmp/inventory-pg` sobre
  `127.0.0.1:55432`, autenticación `trust`, base `inventory_test`. Es efímero y no toca el clúster
  del sistema.
