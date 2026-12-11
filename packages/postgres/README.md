# @pazos-dev/inventory-postgres

Adaptador Postgres de `@pazos-dev/inventory-core`. Implementa los puertos de la capa de aplicación del
motor —almacén, ubicación y su directorio, movimiento, existencia, mínimo, reserva y unidad de
trabajo— contra una base real, y pasa las suites de contrato del core. **No decide nada**: las reglas,
las identidades y los errores son del motor; acá solo se guardan y se vuelven a leer.

## Requisitos

| Requisito | Por qué |
| --- | --- |
| Node >= 24 y pnpm >= 10 | lo que declara `engines` en la raíz del monorepo; el paquete es ESM `NodeNext` |
| Postgres >= 15 | el `UNIQUE NULLS NOT DISTINCT` de `stock` no existe antes, y sin él la existencia sin lote deja de ser una sola fila |
| `DATABASE_URL`, o el Postgres del sistema instalado | con la variable, la base es esa; sin ella, la primera corrida levanta un clúster descartable (`initdb`, `pg_ctl`, `pg_isready`, `psql` y `createdb` en el `PATH`) |

## Cómo se arma

```ts
import { InventoryDb } from '@pazos-dev/inventory-postgres';

const db = InventoryDb.connect({ connectionString: process.env.DATABASE_URL });

const warehouses = await db.warehouses.reader.list({ limit: 50, offset: 0 });
const deps = db.movementDependencies(articles); // los ocho puertos del registro, con el catálogo

await db.close(); // cierra el pool que abrió esta instancia
```

`InventoryDb` es el llamado general: arma la sesión una vez y de ahí salen todos los puertos, por
grupo y con el nombre de la tabla —`warehouses`, `locations`, `movements`, `stocks`, `minimums`,
`reservations` y `unitOfWork`—. Lo que comparten no es la base sino la **sesión**: dos puertos sobre
dos sesiones de la misma base siguen sin verse lo que escribe la otra transacción, y eso no se nota
hasta que los datos no cuadran. Por eso la fachada es el camino normal y no una comodidad.

Se arma de tres formas: `connect(config)` abre su propio pool y `close()` lo cierra; `fromPool(pool)`
y `fromSession(session)` usan uno que ya es de quien llama y `close()` no lo toca. La última es la que
usan las pruebas que necesitan dos conexiones a la vez para mirar una carrera.

### Las esperas por defecto

Una fachada que no acota sus esperas puede quedarse esperando para siempre, así que `connect` abre el
pool con dos límites:

| Ajuste | Default | Qué evita |
| --- | --- | --- |
| `connectionTimeoutMillis` | `10000` | el registro esperando un cliente libre del pool que nunca se libera |
| `statement_timeout` | `30000` | una consulta reteniendo su cliente sin límite y vaciando el pool |

Los dos son defaults y no reglas: quien llama los pisa pasando su propio valor en la config.

`lock_timeout` queda **sin default**: acota sólo la espera por un bloqueo, así que un default cortaría
antes que el límite del statement y escondería por qué falló. El límite del statement ya acota esa
espera de todos modos —el `lock table` de la reconstrucción es un statement—, y por eso una ventana que
no consigue el bloqueo en 30 s **aborta** con `57014` en vez de quedarse esperando. Eso es lo que se
quiere de una operación de mantenimiento: falla y se puede leer por qué. Quien espere más lo sube, y
quien quiera que el lock sea el punto de falla lo pide:

```ts
const db = InventoryDb.connect({
  connectionString: process.env.DATABASE_URL,
  statement_timeout: 120_000, // una reconstruccion que espera mas que el default de 30 s
  lock_timeout: 5000, // y si el lock no llega en 5 s, falla por ahi y no por el statement
});
```

Lo que los dos defaults **no** hacen es poner un límite al trabajo adentro de la transacción: una
reconstrucción larga no se aborta sola, porque cada statement suyo es corto. El límite es de la
transacción entera, y ese lo decide quien la abre con `idle_in_transaction_session_timeout` o con un
tope en su propio trabajo.

`fromPool` y `fromSession` reciben un recurso que no es suyo y no le imponen nada: los límites los
decide quien armó ese pool o esa sesión.

`PgSession` es el canal: envuelve el `pool` de `pg` y expone `query` y `transaction`. `PgUnitOfWork`
implementa `UnitOfWork` sobre él: `run(work, request?)` abre una transacción, deja el trabajo adentro
y la cierra; `request.isolation === 'snapshot'` se traduce a `begin isolation level repeatable read`,
que es la foto fija que necesita la reconstrucción de existencias, y `request.exclusive === true` toma
además el bloqueo de la ventana exclusiva (ver [La ventana exclusiva](#la-ventana-exclusiva)).

Cada área tiene sus clases, y todas reciben **la misma sesión**, nunca el `pool`:

| Clase | Puerto del core | Constructor |
| --- | --- | --- |
| `PgSession` | — (canal, no un puerto) | `new PgSession(pool)` |
| `PgUnitOfWork` | `UnitOfWork` | `new PgUnitOfWork(session)` |
| `PgWarehouseReader` · `PgWarehouseWriter` | `WarehouseReader` · `WarehouseWriter` | `new PgWarehouseReader(session)` |
| `PgLocationReader` · `PgLocationWriter` · `PgLocationDirectory` | `LocationReader` · `LocationWriter` · `LocationDirectory` | `new PgLocationReader(session)` |
| `PgMovementReader` · `PgMovementWriter` | `MovementReader` · `MovementWriter` | `new PgMovementReader(session)` |
| `PgStockReader` · `PgStockRepository` | `StockReader` · `StockRepository` | `new PgStockRepository(session)`, que hereda el lector |
| `PgStockMinimumReader` · `PgStockMinimumWriter` | `StockMinimumReader` · `StockMinimumWriter` | `new PgStockMinimumReader(session)` |
| `PgReservationReader` · `PgReservationWriter` | `ReservationReader` · `ReservationWriter` | `new PgReservationReader(session)` |

El escritor de movimientos y el de reservas se arman su propio lector sobre la misma sesión: lo que
devuelven en `alreadyRecorded` o `idTaken` es la fila guardada, leída con la consulta del lector.

### Por qué el cliente activo viaja por `AsyncLocalStorage`

Los puertos del motor no reciben un handle de transacción: `stocks.findMany(keys)` y
`movements.insert(movement)` son firmas sin conexión, y ese contrato no se toca por un detalle del
motor de persistencia. Así que el cliente activo viaja dentro de `PgSession` por
`AsyncLocalStorage`: `query` pregunta si hay un cliente en el contexto y, si lo hay, consulta por él;
si no, consulta con el `pool`.

`transaction` pide un cliente al `pool`, lo pone en el contexto y lo devuelve en el `finally` —aunque
el `commit` falle, o el pool se queda sin conexiones después de unos cuantos errores—. Cada
transacción tiene su propio cliente, así que dos corridas concurrentes no se ven entre sí.

**Una transacción anidada se une a la de afuera** en vez de abrir otra: no hay handle que pasar por el
puerto, así que dos transacciones en la misma pila serían dos bases distintas para el mismo trabajo.
Si la de afuera no pidió `snapshot`, la de adentro corre sin él; lo que no puede pasar es que un
`replaceAll` commitee solo el `delete`. Si la de adentro **sí** pide `snapshot` y la de afuera no lo
es, el nivel de aislamiento no se puede subir a mitad de camino: el pedido falla con
`SnapshotUnavailableError` en vez de resolverse en silencio. Lo comprueban `a nested unit of work
joins the outer transaction` y los dos casos del snapshot anidado en
`tests/contracts/unit-of-work.test.mjs`.

### La ventana exclusiva

`snapshot` fija el instante de la lectura, y eso la reconstrucción lo necesita: página a página, la
historia solo se compone si todas las páginas son el mismo instante. Pero fijar el instante no impide
que otro commitee: el movimiento que entra en el medio queda en `movement` y no en la existencia
reconstruida, que es la proyección de ese historial. Por eso la reconstrucción pide además
`exclusive: true`.

Con `exclusive`, la transacción toma `lock table movement, stock in access exclusive mode` **antes**
de que corra el trabajo. El orden es la mitad del asunto: en `repeatable read` la foto se fija en el
primer statement que lee, así que un bloqueo tomado después de leer ya no cierra nada. Tomado primero,
el bloqueo espera a las transacciones en vuelo y la foto se fija después de que terminaron. Es un
bloqueo de la base y no del proceso: frena a cualquier conexión, que es lo que una ventana exclusiva
tiene que significar.

`movement` se bloquea antes que `stock` porque es el orden en que el registro toma sus bloqueos
—inserta el hecho, después bloquea el par con `lockByPairs` y recién entonces toca la existencia—; al
revés, un registro en curso se queda esperando la existencia mientras la ventana espera el historial,
y Postgres resuelve el abrazo mortal matando uno de los dos. El bloqueo por par es un advisory lock:
la ventana no lo pide, así que los dos no se cruzan —la ventana frena al registro en la tabla, no al
revés—.

Una ventana anidada dentro de una que ya es exclusiva se une a ella: el bloqueo ya está tomado. Una
que se pide dentro de una transacción abierta que **no** lo es falla con
`ExclusiveWindowUnavailableError`, porque el bloqueo llegaría después de la primera lectura. Es la
misma regla que `SnapshotUnavailableError` aplica al aislamiento: lo que no se puede dar se rechaza
en vez de cumplirse a medias.

Sin el bloqueo, además, el `delete` de `replaceAll` choca con una fila que otro actualizó después de
la foto y Postgres aborta la ventana con `40001`: la reconstrucción no pierde datos, pero se cae y hay
que reintentarla a mano. Sobre una identidad que no existía en la foto no hay choque y la fila
sobrevive, así que ese caso nunca perdió nada.

Un `snapshot` **sin** `exclusive` no bloquea: dos ventanas de lectura concurrentes siguen sin verse
entre sí. El costo de la exclusión es que una reconstrucción bloquea las escrituras —y las lecturas—
de esas dos tablas mientras dura.

**La ventana no es la época; la época está en `replaceAll`.** La ventana frena escritores
concurrentes, no a un lector que leyó antes y escribe después. Lo que cierra a ese lector es la
reescritura: antes de borrar, `replaceAll` lee las versiones guardadas de la empresa —la misma
transacción y la misma ventana que ya pide— y escribe en cada fila `max(calculada, guardada + 1)`. La
reconstrucción recalcula la cuenta desde el historial, así que su número puede volver a ser el que el
lector tiene en la mano: la época lo deja al menos uno por encima de la versión guardada, la
escritura vieja —que lleva `guardada + 1` y ya no `guardada`— no continúa la fila reconstruida y
`saveMany` la rechaza. Una identidad que no estaba guardada lleva exactamente la versión calculada.

## La base

`schema.sql` es la única fuente de verdad y **no hay migraciones**: la base no guarda nada que no se
pueda reconstruir desde el historial de movimientos, así que el esquema se tira y se vuelve a crear
entero.

```bash
psql "$DATABASE_URL" -f schema.sql
```

`schema.sql` es el **índice de inclusiones**. Empieza tirando las seis tablas con `drop table ...
cascade` y después incluye `schema/<número>-<tabla>.sql`, un archivo por tabla en orden de
dependencia:

| Archivo | Tabla |
| --- | --- |
| `schema/01-warehouse.sql` | `warehouse` |
| `schema/02-location.sql` | `location` |
| `schema/03-movement.sql` | `movement` |
| `schema/04-stock.sql` | `stock` |
| `schema/05-stock-minimum.sql` | `stock_minimum` |
| `schema/06-reservation.sql` | `reservation` |

Cada archivo trae su tabla y sus índices. El `\ir` de psql resuelve la ruta contra el archivo que lo
incluye y no contra el directorio desde donde se corre, así que la reconstrucción funciona igual
desde cualquier lado; el `cascade` del `drop` se lleva claves foráneas e índices, así que volver a
correrlo no pide ningún paso previo.

**Cómo entra un archivo nuevo al orden.** Un prefijo numérico de dos dígitos que respete las
dependencias —una tabla antes que las que la referencian— y una línea `\ir schema/<archivo>` en
`schema.sql`, en ese mismo orden. Las tablas van en la raíz de `schema/`; los triggers y las vistas
tienen su carpeta reservada (`schema/triggers/`, `schema/views/`) y se incluyen después de las
tablas, con su propia numeración. Un archivo de `schema/` que la entrada no incluya deja en rojo
`tests/support/schema-sql.test.mjs`, que también comprueba que el `drop` de cada tabla vaya antes de
su `create`.

Las pruebas no pueden mandarle el archivo a `pg` tal cual, porque el cliente no entiende `\ir`:
`scripts/schema-sql.mjs` arma el texto en el mismo orden que `psql -f` y falla ante cualquier otro
meta-comando en vez de saltearlo en silencio. Aplican el esquema una vez por proceso y, antes de cada
caso, dejan las tablas vacías con
`truncate warehouse, location, movement, stock, stock_minimum, reservation restart identity cascade`.

### Los índices

Diecisiete índices explícitos, ninguno por si acaso: cada uno sirve a una consulta del adaptador o al
chequeo de una clave foránea en un `delete`.

| Índice | Lo que lo pide |
| --- | --- |
| `location_warehouse_id` `(company_id, warehouse_id, id)` | las dos lecturas del listado: filtra por empresa y almacén y ordena por id, y `LocationReader.listByWarehouseAfter` lo recorre como rango desde el cursor |
| `movement_article` `(article_id, recorded_seq)` | `MovementReader.findByArticle`: filtra por artículo y pagina en orden de registro |
| `movement_company_recorded` `(company_id, recorded_seq)` | el historial de una empresa en orden de registro, que es como lo recorren `MovementReader.list` y `listAfter` |
| `movement_lot_arrival` `(company_id, article_id, destination_warehouse_id, destination_lot_id, recorded_seq)` | `LotArrivalReader.firstEntryOrder`: filtra por empresa, artículo, almacén y lote y deja el primer ingreso de cada identidad como la primera entrada de su tramo |
| `movement_reference` `(reference)` | `MovementReader.findByReference` |
| `movement_origin_warehouse` · `movement_destination_warehouse` · `movement_origin_location` · `movement_destination_location` | el chequeo de la clave foránea que dispara `WarehouseWriter.delete` / `LocationWriter.delete` |
| `stock_article_keyset` `(company_id, article_id, warehouse_id, coalesce(lot_id, ''), coalesce(location_id, ''))` | `StockReader.findByArticleAfter`: filtra por artículo y pagina en orden de almacén, lote y ubicación con los nulos primero, desde el cursor |
| `stock_warehouse` `(warehouse_id)` | `StockReader.existsInWarehouse` y el mismo chequeo en `delete from warehouse` |
| `stock_location` `(location_id) where location_id is not null` | `StockReader.findByLocation` y el chequeo en `delete from location` |
| `stock_minimum_warehouse` `(warehouse_id)` | el chequeo de la clave foránea: el almacén va segundo en la clave primaria |
| `reservation_active_pair` `(article_id, warehouse_id) where status = 'active'` | `ReservationReader.findActiveFor` |
| `reservation_reference` `(reference)` | `ReservationReader.findByReference` |
| `reservation_warehouse` · `reservation_location` | el chequeo de la clave foránea; el índice del par activo no sirve porque el almacén va segundo y no filtra por estado |

No hay índices que repitan las columnas iniciales de otro sin agregar algo: el único de `stock`
`(company_id, article_id, warehouse_id, lot_id, location_id)` sirve a `findMany` y `findByPairs`, y
`stock_article_keyset` repite su empresa, su artículo y su almacén —los tres son igualdad— pero agrega
la terna ordenada que el único no tiene: la lectura por cursor pagina con los nulos primero y sobre
`coalesce`, que es otro orden. El único de `location` `(warehouse_id, code)` sí sirve al chequeo de
su clave foránea, pero no al listado, que ordena por `id`: por eso `location` lleva
`(warehouse_id, id)` y no uno por `warehouse_id` solo. El orden de `MovementReader.list` y el rango de
`MovementReader.listAfter` salen del único de `recorded_seq`.

Los dos índices nuevos sirven a la lectura **por cursor**, y sólo a ella como rango: el `order by` de
la lectura por `offset` sale del mismo índice, pero `limit $n offset $m` obliga a recorrer las `m`
filas salteadas antes de devolver la página. El `offset` es la otra lectura, la que pide una pantalla,
no un atajo de la de cursor.

Servirse de ese único no es automático: `findMany` tuvo que ganarse el predicado guía. Con la
comparación sólo adentro del `exists`, `is not distinct from` no puede ser condición de índice, el
planificador estima diez filas pedidas y elige un hash semi join que recorre `stock` entero: una sola
clave costaba **234 ms** sobre 200 000 existencias. Con `article_id = any(...)` y
`warehouse_id = any(...)` sueltos —que no cambian el resultado, porque toda fila que satisface el
`exists` tiene esas columnas iguales a las de alguna clave—, el plan pasa a bitmap index scan y la
misma lectura tarda **0,5 ms**; con cien claves, 1,8 ms contra 53 ms. `findByPairs` no lo necesita:
con el `unnest` de dos columnas el planificador ya elige un nested loop con una búsqueda por par, y
agregarle el predicado lo empeora (0,6 ms a 2,7 ms con diez pares).

Se midieron con `EXPLAIN (ANALYZE, BUFFERS)` sobre 200 000 movimientos, 60 000 existencias, 40 000
reservas, 20 000 ubicaciones y 2 000 almacenes, con el esquema de antes y el de después. Dos
resultados que no se ven en la tabla: `findByReference` de movimientos probó
`(reference, recorded_seq)` para ahorrarse el `Sort` y el planner lo ignoró igual —prefiere el
bitmap scan y ordenar después—, así que quedó de una columna; y el recorrido completo de `stock` por parte de `findMany` quedó
medido: 234 ms por una clave y 54 ms por cien, contra 0,5 ms y 1,8 ms con el predicado guía.

### Sin `DATABASE_URL`: clúster descartable

Con `DATABASE_URL` definido, el paquete usa esa base y no hace nada más. Sin la variable, la primera
corrida levanta un clúster propio con el Postgres ya instalado (`scripts/ensure-database.mjs`):

| Qué | Valor por defecto | Variable |
| --- | --- | --- |
| Directorio de datos | `/tmp/inventory-pg` | `INVENTORY_PG_DATA` |
| Puerto | `55432` en `127.0.0.1` | `INVENTORY_PG_PORT` |
| Base | `inventory_test` | `INVENTORY_PG_DATABASE` |
| URL resultante | `postgres://postgres@127.0.0.1:55432/inventory_test` | — |

Lo crea con `initdb --auth=trust` y lo arranca con `fsync`, `full_page_writes` y
`synchronous_commit` apagados: es una base de pruebas que se reconstruye entera en cada corrida. Si el
clúster ya está arriba, el script lo reutiliza; el log del servidor queda en `/tmp/inventory-pg.log`.
Es efímero y no toca el clúster de la máquina: no hace falta un rol ni una contraseña en el Postgres
del sistema.

**El paquete no trae Docker** ni un `docker-compose.yml`: la base es el Postgres que ya está instalado,
o la que diga `DATABASE_URL`.

## El rol de la aplicación

El aislamiento tiene dos capas: cada consulta del adaptador filtra por `company_id`, y cada tabla tiene
RLS contra `current_company()`. La segunda **no alcanza al dueño de las tablas**:
`schema/07-row-level-security.sql` usa `enable` y no `force`, que es a propósito —es lo único que deja a
la reconstrucción global enumerar empresas— y a la vez la forma de perder esa capa sin que nada falle.
Con el dueño, los filtros por empresa siguen andando y las políticas no: el día que una consulta olvide
el filtro no hay nada detrás, y nada lo avisa.

Por eso el despliegue necesita **dos roles** y una instancia acotada comprueba el suyo.

### El guardia

Una instancia acotada —`connect`, `fromPool`— comprueba en su **primera transacción** que su rol no
alcance todas las filas: `rolsuper`, `rolbypassrls`, o dueño de las tablas sin `force`. Si las alcanza
rechaza con `ApplicationRoleReachesAllError`, y el mensaje dice qué hacer.

Se pregunta **una sola vez por instancia**: la respuesta —incluso un rechazo— queda cacheada, así que
una instancia rota no vuelve a consultar el catálogo en cada transacción. El chequeo corre antes del
`begin` y antes de la ventana de la empresa, así que no abre trabajo que después haya que deshacer, y
la conexión vuelve al pool.

El motor de sistema —`connectSystem`, `fromPoolSystem`— **no** se comprueba: es el que necesita
esa conexión para la reconstrucción global, y ya rechaza la contraria con
`MaintenanceConnectionRequiredError`. El chequeo lee `current_user` y el dueño de `warehouse`, así que
la conexión de la aplicación necesita ese esquema en su `search_path` —el mismo que necesita para
trabajar—.

`applicationRole: 'not-checked'` apaga el guardia:

```ts
type ScopedEngineOptions = { applicationRole?: 'required' | 'not-checked' };

// Solo para pruebas que comparten la conexión de dueño del clúster descartable: en un despliegue es
// quedarse sin la segunda capa de aislamiento.
const db = InventoryDb.fromPool(pool, 'ACME', { applicationRole: 'not-checked' });
```

Las suites del paquete lo apagan con `TEST_APPLICATION_ROLE` (`tests/support/database.mjs`) porque
miden el adaptador y no la política; `tests/application-role.test.mjs` mide el guardia y
`tests/isolation-app-role.test.mjs` mide la política, cada una con su conexión.

### Los dos roles

Uno para la aplicación, sin privilegios de más, y uno para el mantenimiento —dueño de las tablas, o
`bypassrls`—, que es el único que puede aplicar el esquema y correr la reconstrucción global:

```sql
create role inventory_owner login password '...';
create role inventory_app   login password '...';

-- psql "postgres://inventory_owner:...@host:5432/inventory" -f schema.sql

grant usage on schema public to inventory_app;
grant select, insert, update, delete on
  warehouse, location, movement, stock, stock_minimum, reservation
to inventory_app;
grant usage, select on all sequences in schema public to inventory_app;
```

| Quién | Rol | Para qué |
| --- | --- | --- |
| La aplicación | `inventory_app` | `InventoryDb.connect`/`fromPool`; el guardia exige que no alcance todas las filas |
| El mantenimiento | `inventory_owner` | `psql -f schema.sql` y `connectSystem`/`fromPoolSystem` para `rebuildAll` |

Los grants son los que el adaptador necesita y **nada más**: sin `usage` en el esquema la conexión no
resuelve los nombres, y sin `usage` en las secuencias no puede insertar. Si `public` no está en el
`search_path` del rol, la conexión de la aplicación lo fija al conectarse (`options=-csearch_path=...`).

## Los contratos

El adaptador no se declara terminado por compilar: cada puerto se examina con la suite de contrato del
motor, importada de `@pazos-dev/inventory-core/contracts`, contra una base real y con el esquema
recién aplicado en cada caso. Son **15 suites y 120 pruebas**, más las 8 del lector del esquema y las 8
de la fachada:

| Área | Suites | Archivo |
| --- | --- | --- |
| Almacén | `warehouseReaderContract`, `warehouseWriterContract` | `tests/contracts/warehouse.test.mjs` |
| Ubicación y su directorio | `locationReaderContract`, `locationWriterContract`, `locationDirectoryContract` | `tests/contracts/location.test.mjs` |
| Movimientos | `movementReaderContract`, `movementWriterContract` | `tests/contracts/movement.test.mjs` |
| Existencias | `stockReaderContract`, `stockRepositoryContract` | `tests/contracts/stock-reader.test.mjs`, `stock-repository.test.mjs` |
| Mínimos | `stockMinimumReaderContract`, `stockMinimumWriterContract` | `tests/contracts/stock-minimum-reader.test.mjs`, `stock-minimum-writer.test.mjs` |
| Reservas | `reservationReaderContract`, `reservationWriterContract` | `tests/contracts/reservation-reader.test.mjs`, `reservation-writer.test.mjs` |
| Orden de ingreso de los lotes | `lotArrivalReaderContract` | `tests/contracts/lot-arrival-reader.test.mjs` |
| Unidad de trabajo | `unitOfWorkContract` | `tests/contracts/unit-of-work.test.mjs` |

`articleCatalogContract` queda **fuera**: el catálogo de artículos es de otro módulo. El adaptador
guarda `article_id` como identificador opaco y no promete describirlo; la política de lote la decide
el motor que sí es dueño del artículo.

`locationDirectoryContract` **sí entra**, porque `location` es tabla del inventario: el puerto solo
pregunta si una ubicación pertenece a un almacén, y esa columna existe acá.

El runner es **serial a propósito**: `scripts/run-tests.mjs` descubre `tests/**/*.test.mjs` y corre
`node --test --test-concurrency=1`. Hay una sola base para todo el paquete y cada caso arranca con
`truncate ... cascade`, así que dos archivos a la vez se borrarían las filas entre ellos. El orden
serial es parte del examen, no una preferencia de velocidad. `tests/support/schema-sql.test.mjs` es
la excepción que no toca la base: comprueba el corte de `schema/` y el lector que lo arma.

## Del puerto a la tabla

| Puerto | Tabla | Lo que el adaptador no puede perder |
| --- | --- | --- |
| `WarehouseReader` · `WarehouseWriter` | `warehouse` | `insert` responde `idTaken` con la fila guardada, no con la intentada; `delete` responde si borró. |
| `LocationReader` · `LocationWriter` · `LocationDirectory` | `location` | El almacén de una ubicación no se muda: `update` solo toca segmentos y el código derivado. `listByWarehouse` pagina por `limit`/`offset` y `listByWarehouseAfter` por keyset, las dos en orden de `id` —el mismo, para que den el mismo recorrido—; en la de cursor un cursor que no existe falla con `UnknownLocationCursorError` en vez de responder una página vacía. `existsIn` es falso si el par no coincide. |
| `MovementReader` · `MovementWriter` | `movement` | `list` y `listAfter` en orden de `recorded_seq`, el segundo como rango desde el cursor, así que la página no se pasea por el índice; `findByArticle` estable entre páginas; la repetición no pisa el hecho guardado. |
| `StockReader` · `StockRepository` | `stock` | `findMany` compara con `is not distinct from`, para no perder la existencia sin lote ni ubicar; `findByPairs` va en un solo viaje; `findByArticle` pagina por `limit`/`offset` y `findByArticleAfter` por keyset, las dos en orden de almacén, lote y ubicación con los nulos primero —el mismo, para que den el mismo recorrido—, y en la de cursor un cursor que no existe falla con `UnknownStockCursorError` en vez de responder una página vacía; `lockByPairs` toma `pg_advisory_xact_lock` por par —el bloqueo de fila no bloquea la identidad que todavía no existe—, con las claves ordenadas para que dos registros no se esperen en círculo, y es lo que cierra la ventana entre la lectura y el `saveMany` absoluto; la columna `version` es la cuenta de escrituras y `saveMany` compara y escribe en un solo statement —acepta la escritura solo si el valor previo de la clave, la fila o la ausencia, es `version - 1`, y la que no continúa rechaza el lote entero con `StockVersionConflictError`, y un lote que repite una identidad la escribe en rondas, en el orden en que llega, no con un solo valor final—, mientras `replaceAll` es la época: antes de borrar lee las versiones guardadas de la empresa en la misma transacción y escribe `max(calculada, guardada + 1)` por fila —la identidad que no estaba guardada lleva exactamente la calculada—, así el lector que leyó antes de reconstruir no tiene una versión que continúe la fila reconstruida. |
| `StockMinimumReader` · `StockMinimumWriter` | `stock_minimum` | El par es la clave y `minimum` nulo es «sin mínimo»; `remove` no falla si el par no estaba. |
| `ReservationReader` · `ReservationWriter` | `reservation` | `findActiveFor` solo ve las `active`, y las `expired` solo cuando la bandera `includeExpired` las pide —el índice del par activo sirve al camino por defecto, no a ese—; `updateStatus` responde si el id existe, no si cambió. |
| `LotArrivalReader` | `movement` | `firstEntryOrder` responde el `min(recorded_seq)` del **primer ingreso** de cada identidad —artículo, almacén y lote, con la ubicación afuera—, comparando `destination_lot_id` con igualdad y resolviendo el ingreso sin lote en una segunda consulta; una identidad sin historial no aparece en la respuesta, y el instante de la secuencia viaja como número y no como el texto del `bigint`. |
| `UnitOfWork` | la conexión | `run` abre una transacción, traduce `snapshot` y `exclusive`, y deja el trabajo adentro; una anidada se une a la de afuera. |

**`listAfter` es un rango, no un salto.** La consulta es
`where recorded_seq > (select recorded_seq from movement where id = $1) order by recorded_seq limit $2`:
el cursor se traduce por clave primaria a su secuencia y la página es el tramo siguiente del índice,
así que cuesta lo mismo al principio que al final del historial. Con 200 000 movimientos, la primera
página de 1000 tarda 0,78 ms y la última —sin filas— 0,22 ms; la misma consulta con `offset 999900`
sobre un millón tardaba 459 ms. **Un cursor que no existe no devuelve una página vacía**: el subselect
resuelve a `NULL` y no habría filas, que el que recorre la historia leería como el final y se quedaría
con media historia sin enterarse, así que el lector comprueba la existencia sólo cuando la página
vuelve vacía y falla con `UnknownMovementCursorError` —una lectura por clave primaria, una vez, y el
nombre del error deja reconocerlo—. Con el historial vacío la página también vuelve vacía, pero ahí el
cursor es `null` y no hay nada que comprobar.

**El listado de ubicaciones tiene dos formas, y la de cursor es un rango.**
`listByWarehouseAfter` pagina con `where company_id = $1 and warehouse_id = $2 and id > (select id
from location where company_id = $1 and warehouse_id = $2 and id = $3) order by id limit $4`: el
cursor se traduce por clave primaria a su posición en `location_warehouse_id` y la página es el tramo
siguiente del índice. `listByWarehouse` es la otra, `order by id limit $3 offset $4`: el orden sale
del mismo índice, pero lo que cuesta no es el filtro por almacén sino el `offset`, que recorre las
filas ya leídas sólo para descartarlas. Las dos ordenan por `id`, y por eso dan el mismo recorrido
sobre una tabla quieta: la suite de contrato lo exige con un caso que camina con el cursor,
concatena las páginas por `offset` y las compara contra la lectura de una vez. **Un cursor que no
existe no devuelve una página vacía**: el subselect resuelve a `NULL`, no habría filas y el que
recorre el listado leería ese vacío como el final, así que —igual que `listAfter`— el lector comprueba
la existencia sólo cuando la página vuelve vacía y falla con `UnknownLocationCursorError`; con el
almacén sin ubicaciones la página también vuelve vacía, pero ahí el cursor es `null` y no hay nada que
comprobar. Un cursor de otro almacén de la misma empresa tampoco existe para esa lista, porque el
subselect lo busca con el almacén: también falla.

**La lectura de existencias por artículo tiene las dos formas, y la de cursor es un rango.**
`findByArticleAfter` pagina con `where company_id = $1 and article_id = $2 and (warehouse_id,
coalesce(lot_id, ''), coalesce(location_id, '')) > ($3, $4, $5) order by warehouse_id,
coalesce(lot_id, ''), coalesce(location_id, '') limit $6`: los tres términos del cursor son las tres
últimas columnas de `stock_article_keyset`, así que la página es el tramo siguiente del índice en vez
de un recorrido del artículo entero en cada viaje. `findByArticle` es la otra forma, la misma
sentencia con `limit $n offset $m`: comparte el `order by` —el mismo índice le da el orden— pero el
`offset` recorre las filas salteadas antes de devolver la página. Las dos dan el mismo recorrido sobre
una tabla quieta, y la suite de contrato lo exige con un caso que camina con el cursor, concatena las
páginas por `offset` y las compara contra la lectura de una vez. En la de cursor la comparación no
puede ser sobre las columnas: una comparación de filas con un `NULL` adentro devuelve desconocido, y
`(warehouse_id, lot_id, location_id) > (…, null, …)` dejaría afuera justo la existencia sin lote o sin
ubicar. El centinela es el texto vacío: no
puede coincidir con una identidad legal —`LotId` y `LocationId` recortan y rechazan el texto en
blanco— y, al ser el prefijo de todo texto no vacío, ordena antes que cualquier id, así que el nulo
queda primero sin mover ninguna fila de lugar. **Un cursor que no existe no devuelve una página
vacía**: se comprueba la identidad completa sólo cuando la página vuelve vacía y falla con
`UnknownStockCursorError`; con el artículo sin existencias la página también vuelve vacía, pero ahí
el cursor es `null` y no hay nada que comprobar. La comprobación usa el mismo alcance que la página
—empresa, artículo y filtros—, así que un cursor que el filtro deja afuera tampoco está en esa
secuencia y falla igual.

**El orden de ingreso de un lote es el `min(recorded_seq)` de su tramo en el índice.** `firstEntryOrder`
resuelve cada identidad pedida con una subconsulta correlacionada —el `min(recorded_seq)` de empresa,
artículo, almacén de destino y lote de destino—, así que el agregado es la primera entrada de su tramo
en `movement_lot_arrival` y no un `group by` sobre el historial de la empresa. Un ingreso es un
movimiento con almacén de destino, sea una entrada o el lado de llegada de un traslado: el inventario
sabe que el lote llegó, no por qué.

El lote se compara con **igualdad**, y el caso sin lote va en una segunda consulta con `is null`. No es
estilo: `is not distinct from` no sirve como prefijo del índice, y con el cruce contra `unnest` el
planificador degrada el agregado a recorrer el historial entero. Medido con **1.000.000 de movimientos**
y 500 lotes repartidos en el historial (`scripts/bench.mjs`): **305 s** con el cruce contra **22 a 53 ms** de
mediana con las dos consultas —la dispersión es la carga de la máquina, el plan es el mismo—, 500
búsquedas de índice y ninguna fila ordenada. El código de lote no se reutiliza
—una partida agotada no vuelve a entrar—, así que el primer ingreso histórico **es** la antigüedad del
lote y no hay reentrada que distinguir. `occurred_at` no se
usa para ordenar: la fecha del negocio puede llegar desordenada y lo que existió es el orden de
registro.

**La escritura de existencias compara la versión y escribe en un solo statement.** `saveMany` manda
el lote como una fuente con nombre —`with asked (…) as (values …)`— a un `insert … select … on
conflict … do update`: el `where` del `select` deja afuera la fila que no continúa su versión —no hay
fila y la escritura no lleva la primera, o la fila no está en `version - 1`— y el `where` del `do
update` repite la comparación contra la versión que la fila tiene al bloquearla, que es la única que
vale si otra transacción la movió después de la foto. La cola de la consulta devuelve la clave que no
se escribió, con su versión previa y todo: la CTE que escribe no deja ver sus filas al resto del
statement, así que `stored` es el valor de antes y el error sale con la clave y las dos versiones en
el mismo viaje, sin una lectura más en el camino que escribe y sin ventana entre comparar y escribir.
La primera versión de una identidad es `1` porque la ausencia de fila cuenta como `0`: es la misma
regla del puerto, aplicada en un solo lugar. `replaceAll` usa el mismo upsert **sin** comparación,
porque la reescritura no exige continuidad y su camino no paga la comparación; lo que sí hace antes
del borrado es leer las versiones guardadas de la empresa en la misma transacción, y escribe
`max(calculada, guardada + 1)` por fila: esa es la época, y es lo que deja al lector que leyó antes
de reconstruir sin una versión que continúe la fila reconstruida.

**Un lote que repite una identidad se escribe en rondas, en el orden en que llega.** Un `insert … on
conflict` no puede tocar la misma fila dos veces en un statement —Postgres responde `21000`—, y desde
que la fila lleva `version` tampoco alcanza con quedarse con la última aparición de cada identidad:
cada una continúa la versión que dejó la anterior, así que la última sola rechazaba un lote correcto
—versiones `1` y `2` sobre una identidad nueva se colapsaban en `2` sobre una fila ausente— y dejaba
pasar el conflicto que el llamador había escrito —dos apariciones con la misma versión, de las que
sobrevivía una—. `saveMany` agrupa las apariciones de cada identidad y emite un statement por
posición: el primero lleva la primera aparición de cada identidad, el segundo la segunda, y así. Cada
statement toca identidades distintas y las versiones se comparan ronda por ronda, como las mandó el
llamador. `replaceAll` sí se queda con la última aparición: borra primero y escribe el valor final,
así que el orden de una identidad repetida no cambia nada ahí.

## Migrar una base existente

Una base creada antes de la versión de la existencia incorpora la columna sin reescribir la tabla y sin
backfill, porque el invariante del puerto dice que **la ausencia de fila cuenta como versión `0`**: toda
fila vieja queda en `0`, que es exactamente el valor de una existencia que nadie movió por el camino
versionado, y el primer escritor que la lea presentará `1` y pasará una vez.

```sql
alter table stock add column version integer not null default 0;
alter table stock add constraint stock_version_non_negative check (version >= 0) not valid;
alter table stock validate constraint stock_version_non_negative;
```

El primer statement es solo metadatos —Postgres 11 o posterior agrega la columna con su default sin
tocar las filas—; el chequeo entra como `not valid` y se valida después, así la tabla se puede seguir
leyendo y escribiendo mientras se comprueba. Medido sobre una base con **200.000 existencias**:
`add column` en **5 ms** y el chequeo completo en **69 ms**.

Verificado además contra el motor: una fila migrada se lee con cantidad `10` y versión `0`, la primera
escritura la deja en `20` y versión `1`, y una escritura que salió de la lectura vieja se rechaza con
`StockVersionConflictError` en vez de pisarla.

## Límites conocidos

- **El conflicto sin fila no tiene respuesta en el puerto.** `PgWarehouseWriter`, `PgLocationWriter`
  y `PgReservationWriter` releen la fila después del conflicto —con el lector del mismo sesión, no
  con una consulta propia— para responder `idTaken`; si esa fila ya no está —otra transacción la
  borró en el medio— no hay nada que devolver y lanzan `Error`. `PgMovementWriter` reintenta el
  `insert` hasta tres intentos, porque el conflicto pudo ser de una transacción deshecha, y si la
  fila guardada nunca aparece falla con `MovementReadBackError` en vez de reintentar para siempre.
- **Los errores del adaptador son del catálogo.** `SnapshotUnavailableError`,
  `ExclusiveWindowUnavailableError`, `MovementReadBackError`, `MaintenanceConnectionRequiredError` y
  `ApplicationRoleReachesAllError` extienden el `ApplicationError` del core: quien atrapa
  `ApplicationError` los clasifica sin importar la clase, y `name` sigue diciendo cuál es.
- **`article_id` y `lot_id` no tienen clave foránea.** El artículo y el lote son identificadores
  opacos de otros módulos; una clave foránea acá ataría dos modelos que no se conocen. Las claves
  foráneas que existen son las de `warehouse_id` y `location_id`.
- **Los contratos viajan compilados.** El subcamino `./contracts` de `@pazos-dev/inventory-core` es
  `dist/contracts` e importa `node:test`, y las pruebas de este paquete importan `dist/index.js`: hay
  que construir antes de probar (`pnpm build && pnpm test`).
- **No hay motor de migraciones ni Docker.** Un cambio de esquema es un `schema.sql` nuevo y una base
  nueva. La excepción conocida es agregar `version` a una base que ya tiene existencias: los dos
  statements y su verificación están en §Migrar una base existente.
- **La reconstrucción es una época.** `replaceAll` cierra la escritura que salió de una lectura
  anterior a una reconstrucción: lee las versiones guardadas en la ventana exclusiva y deja cada fila
  en `max(calculada, guardada + 1)`, así que la escritura vieja no continúa la fila y `saveMany` la
  rechaza con `StockVersionConflictError`. Quien tenía una existencia en la mano antes de reconstruir
  tiene que releerla.
- **La versión defiende `saveMany`, no la tabla.** Un `UPDATE` directo sobre `stock`, o cualquier
  escritura que no pase por `PgStockRepository`, no compara la columna `version`: la defensa es del
  puerto y el adaptador la aplica en su propio camino de escritura.

## Ejemplo mínimo

El almacén de destino y el artículo tienen que existir antes: las claves foráneas lo exigen para el
primero, y el catálogo de artículos lo pregunta el core para el segundo.

```ts
import { Pool } from 'pg';
import { MovementCommands, MovementQueries } from '@pazos-dev/inventory-core';
import {
  PgLocationDirectory,
  PgMovementReader,
  PgMovementWriter,
  PgReservationReader,
  PgReservationWriter,
  PgSession,
  PgStockMinimumReader,
  PgStockRepository,
  PgUnitOfWork,
} from '@pazos-dev/inventory-postgres';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const session = new PgSession(pool);

const result = await MovementCommands.register(
  {
    movements: new PgMovementWriter(session),
    stocks: new PgStockRepository(session),
    // El catálogo de artículos es de otro módulo: el puerto lo implementa el paquete que lo posee.
    articles: catalog,
    minimums: new PgStockMinimumReader(session),
    reservations: new PgReservationReader(session),
    reservationWriter: new PgReservationWriter(session),
    locations: new PgLocationDirectory(session),
    unitOfWork: new PgUnitOfWork(session),
  },
  {
    id: 'MOV-1',
    articleId: 'ART-1',
    reason: 'purchase',
    originWarehouseId: null,
    destinationWarehouseId: 'WH-1',
    quantity: 5,
    occurredAt: new Date('2026-01-15T10:00:00.000Z'),
  },
);

if (result.status === 'recorded') {
  const { items } = await MovementQueries.list(new PgMovementReader(session), { limit: 10, offset: 0 });
  // items va en orden de registro: del movimiento más viejo al más nuevo, no por occurredAt.
}

await pool.end();
```

El registro abre su propia unidad de trabajo, así que las existencias, el movimiento y la reserva que
el hecho salda se escriben juntos o no se escriben.

## Comandos

| Comando | Qué hace |
| --- | --- |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm build` | emite `dist/`; hay que construirlo antes de probar, porque las pruebas leen `dist/` |
| `pnpm test` | `node scripts/run-tests.mjs` sobre `tests/**/*.test.mjs`, en serie |
| `pnpm check` | en la raíz del monorepo: typecheck, build y test de todos los paquetes |
| `node scripts/bench.mjs [movimientos]` | siembra `inventory_bench` con ese historial (1.000.000 por defecto) y mide las consultas de la feature con reloj de pared y `EXPLAIN (ANALYZE, BUFFERS)`; `BENCH_RUNS` cambia las repeticiones y `BENCH_SEED_ONLY=1` solo siembra |
