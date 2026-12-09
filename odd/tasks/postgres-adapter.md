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

- **S6** — El registro de un movimiento no puede perder una actualización concurrente: dos registros
  simultáneos sobre la misma identidad de existencia tienen que sumar las dos cantidades, y el
  historial y la existencia tienen que decir lo mismo después. Decisión del humano: "Probar el race y
  arreglarlo de raíz" — primero el test que lo reproduce, después bloquear la fila de stock en la
  misma transacción del registro, o escribir de forma relativa. Un `saveMany` absoluto sobre una base
  leída sin bloqueo es el lost update.

- **S7** — "lo proximo es llevar el schema a una carpeta para dividirlo por cada tabla o modulos por si
  luego se quieres hacer trigger o view o alguna modificacion que no este todo en un solo archivo,
  anadir indices que no veo ninguno".

- **S8** — "los timeouts primero ... y la doble lectura de `register`". El adaptador tiene que dejar de
  esperar para siempre: default de `connectionTimeoutMillis` y `statement_timeout` en `connect`,
  sobreescribibles por quien llama, y `lock_timeout` sin default porque la ventana exclusiva tiene que
  poder esperar. En `register`, la segunda lectura de reservas se deriva de la que ya se hizo; la de
  existencias se queda, porque lee lo recién escrito.

- **S9** — "vas hacer un afuera de postgress una carpera para hacer pruebas de carga directa a postgres o
  pasando por el engine y que una pueda decidir cuanto le mee hay librerias que ayudan a eso puedes
  instalarlas como -D". Carpeta `bench/` fuera de `packages/`, en el workspace como paquete privado:
  dos modos —SQL directo y a través del motor— con cantidad de filas, operaciones, concurrencia y
  duración configurables, percentiles y `--explain`.

- **S10** — Medir la reconstrucción antes de tocar nada: `StockRebuild` lee el historial con
  `MovementReader.list({ limit, offset })` y tope 100, así que un millón de movimientos son ~10.000
  viajes. La mejora posible es paginar por keyset sobre `recorded_seq`, y eso cambia el puerto.

- **S11** — La reconstruccion pagina el historial por `offset` con tope 100: 10.001 viajes y ~950 s por
  millon de movimientos, con la ultima pagina costando 459 ms porque `offset` recorre el indice. Se
  agrega `listAfter` al puerto `MovementReader` (aditivo: `list` queda para las consultas) y la
  reconstruccion pagina por keyset sobre `recorded_seq` con pagina de 1000.

- **S12** — El bench tiene que poder medir movimientos **mezclados y en paralelo**: entradas y salidas
  pesadas entre si, cinco a la vez, corriendo por el motor. Hoy solo registra compras.

- **S13** — Limpieza de la deuda que dejo la auditoria, antes de cerrar el PR: claves de identidad
  duplicadas entre core y adaptador, listas de columnas repetidas entre lector y escritor, `#stored`
  reimplementando el `findById` vecino, los errores del adaptador fuera del catalogo, y el reintento
  del escritor de movimientos sin tope.

## Tasks

- **T1** — Scaffolding del paquete (`package.json`, `tsconfig`, `schema.sql`, cliente `pg`, `PgUnitOfWork`, helper de test que aplica el esquema y trunca). Cubre S1, S3, S5. Commit propio.
- **T2** — `PgWarehouseReader/Writer`, `PgLocationReader/Writer`, `PgLocationDirectory` + las 5 suites. Cubre S2. Commit propio.
- **T3** — `PgMovementReader/Writer` con `recorded_seq` y `INSERT ... ON CONFLICT (id) DO NOTHING` + 2 suites. Cubre S2. Commit propio.
- **T4** — `PgStockReader/Repository`, `PgStockMinimumReader/Writer`, `PgReservationReader/Writer` + 6 suites. Cubre S2. Commit propio.
- **T5** — `design/postgres-schema/` con el diagrama ER, decisiones y mapa puerto → tabla, abierto en el canvas. Cubre S4. Commit propio.
- **T6** — Verificación completa: 14 suites contra la base real, `pnpm check` de todo el monorepo, README del paquete y `docs/postgres-handoff.md` actualizado. Cubre S1-S5.

- **T7** — Sacar el lost update del registro de movimientos: `lockByPairs` en el puerto
  `StockRepository`, llamada desde `MovementCommands.register` antes de `findByPairs`, y su
  implementación sobre un bloqueo que valga también para la identidad que todavía no existe. Test RED
  primero. Cubre S6.


- **T8** — `schema.sql` pasa a ser un indice de inclusiones sobre `schema/`, un archivo por tabla en
  orden de dependencia, con lugar para `triggers/` y `views/` sin tocar el resto. Se agregan los
  indices que las consultas del adaptador piden, medidos con `EXPLAIN` antes y despues. Cubre S7.

- **T9** — Timeouts por defecto en la fachada y una lectura menos en `register`. Cubre S8.

- **T10** — `bench/`: generador de datos, driver de carga con concurrencia, comparación in-process con
  `tinybench` como devDependency y README con los comandos. Cubre S9.

- **T11** — Agregar siembra de movimientos y una operación `rebuild` al bench, medir con tres tamaños y
  decidir con el número si el keyset en el puerto se justifica. Cubre S10.

- **T12** — `listAfter` en el puerto, en el contrato y en el adaptador; `StockRebuild` pagina por
  keyset con pagina de 1000; medir antes y despues con el bench. Cubre S11.

- **T13** — Operaciones de salida y traslado con reparto por peso, siembra con cantidad que aguante la
  corrida, y medición con cinco en paralelo. Cubre S12.

- **T14** — Una sola fuente para la identidad de par y la de existencia, columnas en su `*-row`,
  escritores que reusan su lector, errores sobre `ApplicationError` y tope de intentos con prueba.
  Cubre S13.

| Tarea | Commits que la sostienen |
| --- | --- |
| T1 | `a33554a` — scaffolding, `schema.sql`, `PgSession`/`PgUnitOfWork` y el helper de pruebas |
| T2 | `a8d9ffa` — almacén, ubicación y directorio con sus suites |
| T3 | `8dcc2e5` — movimientos con `recorded_seq` e inserción idempotente por id |
| T4 | `cb1245c` — existencias y mínimos; `d03e8f5` — reservas y el runner serial |
| T5, T6 | quedan en los commits de cierre de la rama |
| T7 | el commit de bloqueo por par y el de sus pruebas de concurrencia, al final de la rama |

## Log

- **L1** — "seguimos con postgrees, parte de todo vas a tener unndesing donde va a estar elmdiseño de la bd en una imagen con su diagrama. y no tienes que hacer migraciones la bd se puede reconstruir en caso de cmabioa poruqe aqui no hay datos ni informacion sensible"
- **L2** — Decisiones del humano: la base es el Postgres local ya instalado (sin Docker ni URL externa); el diseño va como artboard de Gentle Design en `design/postgres-schema/`; catálogos de otros módulos fuera de alcance: "no solo inventario y lonque tiene uqe hacer inventario londemas es trbaajo para otro modulo y no interesna aqui".
- **L3** — El Postgres del sistema (18.6) no tiene rol para el usuario `zero` y no hay `sudo` sin
  contraseña. Se levanta un clúster descartable propio con `initdb` en `/tmp/inventory-pg` sobre
  `127.0.0.1:55432`, autenticación `trust`, base `inventory_test`. Es efímero y no toca el clúster
  del sistema.
- **L4** — El diseño quedó en `design/postgres-schema/`: `design.json` declara un artboard y
  `01-esquema.html` lo implementa, con el diagrama entidad-relación de las seis tablas como SVG, las
  seis decisiones del esquema y el mapa puerto → tabla. El artboard se eligió y se abrió en el canvas
  de Gentle Design.
- **L5** — La integración se hizo con tres writers en worktrees aislados, cada uno con su propia base
  descartable: uno tomó almacén y ubicación (T2), otro movimientos (T3) y otro existencias, mínimos y
  reservas (T4). El runner quedó serial (`--test-concurrency=1`) porque los casos truncan las tablas
  de una única base. Resultado: 14 suites de contrato, 91 pruebas verdes contra el Postgres real, con
  commits `a8d9ffa`, `8dcc2e5`, `cb1245c` y `d03e8f5`.
- **L6** — Cierre documental: `packages/postgres/README.md` (construcción del adaptador, base,
  contratos, mapa puerto → tabla, límites y ejemplo) y la actualización de `docs/postgres-handoff.md`,
  que queda marcado como cumplido con sus decisiones abiertas resueltas.
- **L7** — La review nativa del adaptador dejó dos findings abiertos sobre `replaceAll` y la ventana de
  reconstrucción. Se probaron contra el Postgres real: **no hay pérdida silenciosa de datos**. Si el
  movimiento concurrente cae en una identidad que ya existía, el `delete` choca con la fila que la
  foto no vio y Postgres aborta con `40001`; si cae en una identidad nueva, la fila sobrevive. El
  defecto es que la reconstrucción se cae con un `40001` crudo en vez de esperar. La serialización
  por proceso de `799a6f7` se revirtió: una cola en la instancia no frena otra conexión y había
  reescrito el test de concurrencia para afirmar lo contrario. Decisión del humano: cambiar el
  puerto. `UnitOfWorkRequest` gana `exclusive`, `StockRebuild` lo pide junto al snapshot, y
  `PgUnitOfWork` traduce `exclusive` a `lock table stock, movement in access exclusive mode` antes de
  la primera lectura. `snapshot` sin `exclusive` sigue sin bloquear, así que las ventanas de lectura
  concurrentes siguen sin verse entre sí. La verificación independiente confirmó empíricamente que
  `LOCK TABLE` no fija el snapshot de `REPEATABLE READ` (lo fija la primera lectura) y encontró tres
  cosas más: el orden del bloqueo tenía que ser `movement, stock` para no cruzarse con el camino de
  escritura, una ventana anidada tardía ahora falla con `ExclusiveWindowUnavailableError`, y los dos
  casos de la carrera se reescribieron sin temporizador, esperando el bloqueo en `pg_stat_activity`.
- **L8** — La review nativa de `b049625` (linaje `review-712ba6425e8525b2`) no aprobó: los tres lentes
  marcaron que el revert de `799a6f7` sacó la cola `#tail` y que dos registros concurrentes pueden
  pisarse la existencia (R1-001 y R4-001 corroborados por el refuter, R3-001 con causalidad
  desconocida, que es lo que escaló y dejó el stop terminal `native_stop_required`), más R4-002: las
  ventanas exclusivas piden cliente del pool antes de esperar el lock. La causalidad que declaran es
  correcta en el mecanismo —`register` lee y escribe cantidades absolutas sin bloquear la fila— pero
  el race es previo a `799a6f7`, que lo tapaba dentro de un solo proceso. Decisión del humano: probarlo
  y arreglarlo de raíz, que es T7.
- **L9** — T7 quedó en `bd2c0da` y su review nativa **aprobó** (linaje `review-9bfe1587e491a651`, tier
  alto por escalada, agosto 2026 → quemada con `acknowledge-approved`). El verificador independiente
  confirmó los seis chequeos con pruebas de mutación: neutralizar `lockByPairs` vuelve rojo el caso de
  la carrera, moverlo después de la lectura también, y sacar el `.sort()` produce `40P01`. Los seis
  advisories que la review dejó abiertos se cerraron en `31da3c7` (fuga del segundo pool, cuelgue del
  rendezvous ante un insert rechazado, y el caso de contrato que se eliminó porque llamaba
  `lockByPairs` fuera de una transacción y no verificaba nada). `review assess` sobre ese último
  commit: "review due: no (under_budget)".
- **L10** — Decisión del humano: "separa en clases con metodos estaticos mas limpio y una para el
  llamado general de la inventoryDB". Se acotó a la fachada —los puertos del motor no reciben handle
  de conexión, así que pasar los repositorios a estáticos obliga a una sesión global y rompe los
  tests que miran dos conexiones—. `InventoryDb` (`connect`/`fromPool`/`fromSession`, `close`,
  `movementDependencies(articles)`) es el llamado general; los repositorios conservan la sesión.
- **L11** — Review nativa de la fachada: **aprobada** (linaje `review-2a8b195195d0e7de`, 5 archivos,
  tres lentes) y quemada. La primera corrida del grupo de reviewers se perdió sin admitir nada —misma
  revisión ofrecida—, así que se relanzó una vez y la segunda entró. Los cinco advisories quedaron
  cerrados en el commit siguiente: `close()` no era idempotente y el segundo cierre reventaba con el
  error de `pg` (el bug real; probado neutralizando el arreglo), el README decía "la misma base"
  cuando lo que hay que compartir es la sesión, el nombre de un test prometía todos los puertos y
  tocaba dos, y la rama de config por string y el doble cierre no estaban probados.
- **L12** — `bench/` quedó como paquete privado del workspace, fuera de `packages/`, con `tinybench`
  como devDependency sólo para lo in-process. Dos modos sobre el mismo sembrador y el mismo driver:
  `direct` manda el SQL copiado del lector y `engine` va por `InventoryDb`, `StockQueries` y
  `MovementCommands.register`. Verificado corriendo: 50 000 filas, directo secuencial 966 ops/s
  (p50 0,98 ms), motor con concurrencia 4 a 1 067 ops/s (register p50 5,6 ms), `--explain` y `inproc`
  andando. `pnpm check` sigue en 360 core + 123 adapter: el bench no agrega prueba ni tiempo.
- **L13** — El bench ya mide movimientos **mezclados y en paralelo**: `register-in`, `register-out` y
  `register-transfer` por `MovementCommands.register`, repartidos por peso, con `--quantity` para que
  una mezcla con salidas no mida rechazos. Cinco en paralelo sobre 200 000 existencias, reparto 3:2:1:
  **651 ops/s** en mi corrida y 660-767 en las del worker, 0 errores, p50 6,5 ms. La dispersión entre
  repeticiones es 7-14 % con load average 7,7 sobre 8 vCPU.
- **L14** — Limpieza de la deuda de la auditoría (S13). El core pasa a ser la única fuente de las dos
  claves de identidad —`stockIdentity` y `pairIdentity`— y el adaptador las importa en vez de copiarlas;
  eso agregó dos nombres a la superficie pública del core, decidido por el humano antes de tocar la
  lista fijada en `public-api.test.mjs`. Además: columnas en su `*-row`, los escritores de almacén y
  ubicación reusan su lector en vez de reimplementar `findById`, los dos errores del adaptador pasan a
  extender `ApplicationError`, y el escritor de movimientos reintenta como máximo tres veces antes de
  fallar con `MovementReadBackError`. `pnpm check`: 368 core + 129 adapter.

