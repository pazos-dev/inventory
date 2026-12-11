# Disponible, contratos de lectura y versión de existencia

Tres cosas que hoy el motor no hace y el humano decidio tocar: paginar por keyset, calcular el
disponible y defender la existencia de una actualizacion perdida.

## Specs

S1 — **El listado de ubicaciones conserva las dos formas de paginar.** Palabras del humano: «no
quites la paginacion se mantienen los dos tipos de busqueda» y «tienen que estar ambos paginacion y
cursor». El puerto ofrece las dos lecturas, como ya hace `MovementReader` con `list` y `listAfter`:
`listByWarehouse(warehouseId, query: PageQuery)` por `limit`/`offset`, y
`listByWarehouseAfter(warehouseId, after: LocationId | null, limit)` por cursor. La de cursor traduce
el cursor por clave primaria a su posicion y la pagina es el tramo siguiente del indice, asi que
cuesta lo mismo al principio que al final; un cursor que no existe **falla** con el error del concepto
en vez de devolver una pagina vacia, que el que recorre leeria como el final. Se agrega el indice
`(company_id, warehouse_id, id)` (issue #5) y se cierra el #6.

Las dos lecturas no pueden divergir: el contrato exige que recorrer con cursor de exactamente lo mismo
que concatenar las paginas por `offset` sobre una tabla quieta. Y no se unifican en un metodo con
union de entrada: los dos caminos prometen cosas distintas —con `offset` una fila insertada antes del
punto repetiria o saltearia una fila, con cursor no— y un nombre unico esconde esa diferencia.

S2 — **La lectura de existencias por articulo conserva las dos formas de paginar.** El mismo patron
que S1: `findByArticle(articleId, query: PageQuery, filter?)` por `limit`/`offset` y
`findByArticleAfter(articleId, after: StockKey | null, limit, filter?)` por cursor, con el orden
estable y declarado en el puerto (`warehouseId`, despues `lotId` con los nulos primero, despues
`locationId` con los nulos primero) y el cursor como clave de la ultima fila devuelta. Mismo rechazo
para un cursor inexistente, y la misma exigencia de que el recorrido por cursor coincida con la
concatenacion de las paginas por `offset`. El mecanismo SQL es del adaptador; el contrato es del
puerto.

S3 — **Disponible exacto y por par.** Palabras del humano: «ambas por si solo se da almacen descuenta
por fifo». Se exponen las dos preguntas:

- exacta: por `StockKey`, la cantidad de la existencia menos lo que la compromete;
- por `StockPair`: el total del par menos lo comprometido en el par, cruzando lotes y ubicaciones.

El disponible **se calcula, no se guarda**: guardarlo seria estado redundante que hay que mantener en
cada rama de escritura y en la reconstruccion.

Reglas que fija el diseno, porque la spec no las decia:

- Una reserva con `lotId` o `locationId` en `null` significa «cualquiera» —lo dice el propio
  `Reservation`—, asi que en la consulta exacta **no** se imputa a un lote ni a una ubicacion
  concreta: cuenta en la del par. El reparto por lote es S5.
- `available` no puede ser negativa: si lo comprometido supera lo que hay, el disponible es cero y no
  un numero negativo. Lo comprometido se informa tal cual, aunque supere.
- Una sola lectura de reservas sirve a las dos consultas: `findActiveFor(pairs, options)` devuelve las
  reservas del par cruzando lotes y ubicaciones, y la consulta exacta filtra esa lista por la clave.
  No se agrega una lectura por clave que haria un segundo viaje por la misma pregunta.
- Los totales se arman con el sumador que ya existe en `application/shared`, no con aritmetica nueva.
- La clase nueva recibe los dos puertos (`StockReader` y `ReservationReader`) y es aparte de
  `StockQueries`: esa hoy recibe uno solo y sus llamadores no tienen por que cambiar.

S4 — **El vencimiento lo manda el estado, con una bandera.** Palabras del humano: «manda el estado que
esta vencido y tiene una bandera para descontar igual». Por defecto solo descuenta `active`; con la
bandera encendida descuenta tambien `expired`. El instante no viaja en el pedido: el dominio no lee
reloj y quien barre las vencidas ya mueve el estado con `withStatus('expired')`.

S5 — **Descontar por FIFO cuando se pide por almacen.** Palabras del humano: «si solo se da almacen
descuenta por fifo». La consulta por par devuelve, ademas del total, **la asignacion por lote**: lo
comprometido se imputa a los lotes mas viejos primero, y cada lote responde su disponible propio. El
unico orden de ingreso que el inventario tiene es el historial (`recorded_seq` del primer ingreso de
cada lote en ese almacen), asi que hace falta un puerto de lectura nuevo para preguntarlo. **El codigo
de lote no se reutiliza** (L21): una partida agotada no vuelve a entrar, asi que el primer ingreso
historico *es* su antiguedad y no hay reentrada que distinguir. Queda fuera: FEFO, que necesita el
vencimiento del lote y ese dato es del catalogo.

S6 — **La existencia lleva version.** `stock` gana `version integer not null default 0`. `saveMany`
compara y rechaza una escritura con la version vieja con un error con nombre propio, en vez de pisar
en silencio; `replaceAll` y la reconstruccion escriben la version que calcularon. Sin migraciones: es
un esquema nuevo y una base nueva.

## Tasks

| ID | Spec | Que hace | Commit |
| --- | --- | --- | --- |
| T1 | S1 | Cursor en el listado de ubicaciones + indice `(company_id, warehouse_id, id)` (#5, #6) | `feat(core,postgres)!: pagina el listado de ubicaciones por keyset` |
| T2 | S2 | Cursor en la lectura de existencias por articulo | `feat(core,postgres)!: pagina las existencias por articulo` |
| T3 | S3, S4 | Consultas de disponibilidad exacta y por par, con la bandera de vencidas | `feat(core,postgres): expose the computed available quantity` (`c01f24a`) |
| T4 | S5 | Asignacion FIFO por lote + puerto del orden de ingreso | `feat(core,postgres): impute the commitment by lot in arrival order` |
| T5 | S6 | `version` en `stock`, conflicto con nombre propio, rebuild | `feat(core,postgres)!: version the stock row against the lost update` |

## Log

L1 — «Me interesa tocar estos puntos.» y las seis lineas del motor, textuales: «No calcula
«disponible». La existencia es cantidad fisica; las reservas son registros aparte con estado. Restar
reservas es del consumidor. / No asigna lotes. Nada de FIFO/FEFO: el lote lo declara quien registra el
movimiento. / No tiene transporte. Ni HTTP, ni CLI, ni colas: InventoryDb es la fachada y quien la usa
pone el borde. / No provisiona el rol de aplicacion. Ahora esta documentado con los grants exactos,
pero crearlo sigue siendo del despliegue. / No garantiza sola la actualizacion perdida. Stock no lleva
version: dos movimientos concurrentes sobre el mismo par leen y escriben cantidades absolutas. El core
exige lockByPairs y el adaptador lo cumple; sin eso, el segundo pisa al primero en silencio. / No
pagina todo con cursor. Almacenes y ubicaciones usan limit/offset; los movimientos ya tienen listAfter
por keyset; la consulta de existencias por par no pagina ni promete orden.»

L2 — Alcance elegido en el cuestionario: paginacion por keyset, disponible calculado y actualizacion
perdida con version. Transporte queda afuera; lotes queda afuera hasta que el catalogo exponga datos
del lote. El rol de aplicacion no es codigo del motor.

L3 — Respuestas del humano al cuestionario del disponible, textuales: «ambas por si solo se da almacen
descuenta por fifo» y «manda el estado que esta vencido y tiene una bandera para descontar igual».

L4 — Cortes y tamaño. La rama `feat/disponible-y-contratos` arranca con los dos commits de la #8
(`52a7a59` el adaptador, `5a616da` los docs) y sigue con T1 (`f64717a`) y T2 (`dde5b3a`). T1 son 314
lineas en 11 archivos; T2, 906 en 15 —la suite de contrato es la mitad del corte, porque cada caso se
exige contra dos dobles y contra la base—; con la #8 adentro la rama suma unos 2.000 de autoria en 4
commits. El corte natural de entrega es una PR por tarea; la forma la decide el humano. T2 dejo dos
cosas honestas: el RED del caso de cursor inexistente en el doble de core fue debil (rechazaba por un
tipo, no por la regla) y no hubo medicion de tiempo, solo la forma del plan con `EXPLAIN`.

L5 — Correccion del humano sobre el alcance de S1 y S2, textual: «pero no quites la paginacion se
mantienen los dos tipos de busqueda», y ante la pregunta de si van juntos o separados: «tienen que
estar ambos paginacion y cursor. que es mejor ambos en una misma busqueda o separados?». Se elige
separados, por el precedente de `MovementReader` (`list` y `listAfter`) y porque los dos caminos
prometen cosas distintas. Rehacer T1 y T2 en modo aditivo: la firma por `offset` vuelve, la de cursor
queda al lado, y el contrato gana el caso que exige que las dos den el mismo recorrido.

L6 — La correccion commiteada como `fix(core,postgres): keep the offset read next to the cursor`, que
deja el arbol en core 402 y postgres 183. Deuda anotada, no tocada: `packages/core/tests/application/
movement.test.mjs:79` y `stock-rebuild.test.mjs:133,658` todavia declaran `findByArticle(articleId,
filter)` en dobles que nunca se invocan (sus contadores asertan 0). Siguen ahi porque tocarlos mete
riesgo en un corte que no es de paginacion; el dia que alguien los llame, van a mentir.

L7 — «ok t3 pasamos hacerlo que es»: luz verde para T3. Se fijan antes de escribir las reglas que la
spec no decia: «cualquiera» no se imputa en la consulta exacta, el disponible no es negativo, una sola
lectura de reservas sirve a las dos consultas, los totales con el sumador existente, y la clase nueva
aparte de `StockQueries`.

L8 — T3 en marcha. Decisiones que la spec no decia y que se fijan antes de escribir: (a) la clase
nueva es `AvailabilityQueries` en `application/stock/availability.ts` y recibe los dos puertos en el
constructor, como pide S3; (b) devuelve `StockLevels` y usa `availableLevel`, que ya existen —el
recorte en cero y la forma de los tres niveles no se reescriben—; (c) la bandera viaja como
`ReservationReadOptions.includeExpired`, un solo tipo que usan la consulta y el puerto, con `false`
por defecto; (d) la consulta exacta pregunta la existencia con `findMany([key])` y las reservas con
`findActiveFor([pair])` —ningun puerto nuevo— y se queda con las reservas que nombran lote **y**
ubicacion iguales a la clave, porque una reserva sin lote o sin ubicacion es «cualquiera» y solo
compromete el par; (e) una clave sin fila de existencia responde fisica cero y lo comprometido tal
cual, sin error, igual que el par sin existencias de `levels`.

L9 — T3 cerrada. `AvailabilityQueries.exact` y `.byPair` en `application/stock/availability.ts`, con
`StockLevels` y `availableLevel` reusados; `StockQueries.levels` ahora delega en `byPair`, asi la resta
y el recorte en cero se escriben una sola vez y sus llamadores no cambian. El puerto gana el segundo
parametro **opcional** `findActiveFor(pairs, options)`, que no rompe a ningun llamador: el adaptador de
postgres pasa de `status = 'active'` a `status = any($4)` con la lista que arma la bandera. Siete casos
nuevos en `packages/core/tests/application/availability.test.mjs` —RED primero, por export faltante— y
un caso nuevo en la suite de contrato del lector de reservas, que corre contra el doble y contra la
base. Verificado: `pnpm check` en verde (core 413 casos, postgres 187, con base real), y un diferencial
con las suites de lo que el pedido no nombraba —movimientos, reservas y `levels`— da los mismos 77
casos en el mismo estado antes y despues del cambio. Sin medir: el costo del viaje extra de la consulta
exacta cuando la clave no tiene fila, que hoy es una `findMany` de una clave y nada mas.

L10 — Correccion de la revision nativa sobre el corte de T3 (`R3-001`, no bloqueante): `byPair` y
`exact` reconstruian el par despues del `await`, asi que un pedido que cambiara mientras la lectura de
existencias estaba en vuelo podia pedir la fisica de un par y las reservas de otro. Ahora el par se
arma una sola vez antes de la primera lectura, con dos casos que fallan contra el codigo anterior y
pasan con el arreglo. Los otros dos hallazgos (`R2-001` el nombre de `findActiveFor`, `R2-002` los
constantes del test) son cosmeticos y quedan anotados sin tocar.

L11 — T4 en marcha. Decisiones del humano, textuales en el cuestionario: la asignacion por lote vive
en una **clase nueva** (`LotAvailabilityQueries`) para no tocar lo aprobado en T3, y la existencia sin
lote **se informa aparte, con `lotId: null`**, participando del reparto en su lugar del orden. Lo que
se fija antes de escribir, porque S5 no lo decia:

- **Forma**: `LotAvailabilityQueries` recibe los tres puertos (`StockReader`, `ReservationReader`,
  `LotArrivalReader`). `byPair({ articleId, warehouseId })` devuelve `LotStockLevels`: los tres niveles
  del par —los mismos numeros que `AvailabilityQueries.byPair`— mas `lots`, una entrada por identidad
  del par: `{ lotId: LotId | null, physical, reserved, available }`.
- **Puerto nuevo** en `application/stock/ports.ts`: `LotArrivalReader.firstEntryOrder(keys)` con
  `LotArrivalKey = { articleId, warehouseId, lotId: LotId | null }`, y responde `ReadonlyMap<string,
  number>` —la clave es la identidad del lote, `lotIdentity(articleId, warehouseId, lotId)`, hermana de
  `stockIdentity` y `pairIdentity`— con el `recorded_seq` del **primer ingreso** de esa identidad en ese
  almacen. Es la unica nocion de orden que el inventario tiene.
- **Reparto**: una reserva que nombra lote se imputa a **ese** lote, cruce la ubicacion que cruce; lo
  comprometido que **no** nombra lote se reparte FIFO, lote mas viejo primero, sin pasar la fisica de
  cada lote. Lo que no entra en ningun lote sigue contando en el total del par; el disponible de cada
  lote se recorta en cero y nunca es negativo.
- **Sin historial**: un lote cuya llegada no aparece en el historial va **despues** de todos los que si
  aparecen —no puede probar que sea mas viejo—, con el id como desempate para que dos corridas den el
  mismo orden.
- **Los totales no pueden divergir**: la suma de `physical` de las entradas es el `physical` del par, y
  lo mismo con `reserved`. Eso es un caso del spec, no un comentario.
- Fuera: FEFO (necesita el vencimiento del lote, que es del catalogo) y repartir lo reservado entre
  ubicaciones.

L12 — T4 cerrada. La implemento un worker delegado por presupuesto de contexto: `LotAvailabilityQueries`
con los tres puertos, `LotArrivalReader` en `application/stock/ports.ts`, `lotIdentity` al lado de sus
hermanas, `PgLotArrivalReader` sobre `min(recorded_seq)` del historial con el indice
`movement_lot_arrival`, suite de contrato nueva y docs de los dos paquetes. Dos huecos de L11 que el
worker tuvo que cerrar y que quedan como decision: el sobrante que no entra en ningun lote se informa
como la entrada sin lote con fisica cero —asi el invariante de totales se cumple sin esconder nada—, y
`pairOf` se exporta desde `availability.ts` en vez de duplicar la normalizacion del par.

L13 — Correccion del padre sobre la entrega del worker: el tope del reparto FIFO era la fisica entera
del lote, y no lo que el lote tiene **libre**. Una reserva que nombra un lote ya lo compromete, asi que
el reparto de lo «cualquiera» solo puede tomar `fisica − ya comprometido`; con el tope viejo el lote
quedaba comprometido por encima de su fisica y el sobrante caia en un lote mas nuevo, que es justo lo
que el FIFO tiene que evitar. Caso nuevo: un lote con 5 fisicos, una reserva nombrada de 4 y una de 3
sin lote deja 1 al lote viejo y 2 al nuevo —falla con el codigo del worker, pasa con el arreglo—.
Verificado despues del arreglo: `pnpm check` verde, core 429 casos y postgres 192 con base real.

L14 — T5 en marcha. S6 fija el que y no el como; esto es lo que se decide antes de escribir:

- **La version vive en la entidad.** `Stock` gana `readonly version: number`, con `0` en la
  construccion y en `Stock.zero`. `increase` y `decrease` devuelven una existencia con `version + 1`:
  el numero que la fila va a tener una vez escrita, no el que tenia. Asi el dominio puede probarse
  sin base y `replaceAll` escribe lo que la reconstruccion calculo.
- **El invariante es del puerto.** `saveMany` acepta una existencia con version `V` si la fila
  guardada tiene exactamente `V − 1`, o si no hay fila y `V` es `0`; cualquier otra cosa rechaza el
  lote entero —no una parte— con un error con nombre propio del concepto, que lleva la clave y las dos
  versiones. `replaceAll` no compara: es la reconstruccion, que es dueña del valor que escribe.
- **Reconstruir reinicia los contadores y eso es seguro** porque la reconstruccion corre en su ventana
  exclusiva: mientras dura, nada mas escribe existencias, asi que no hay escritor viejo que pueda
  pasar con una version reseteada. La version que escribe es la que la proyeccion calculo (cero), y
  quien tenga una existencia en la mano despues de una reconstruccion tiene que releerla.
- **Sin migraciones**: esquema nuevo, `version integer not null default 0`.

L15 — El worker que tomo T5 freno antes de escribir porque L14 se contradecia, y tenia razon: si
`Stock.zero` vale `0` y `increase` devuelve `version + 1`, la primera escritura de una identidad nueva
—que un movimiento crea con `Stock.zero` y aplica enseguida— lleva `1`, y la clausula «no hay fila y
`V` es `0`» la rechazaba. Ninguna existencia se habria podido crear nunca por el camino vivo.

Decision (opcion A, la que menos se aparta): **la ausencia de fila es la version `0`**. El invariante
queda uniforme —`saveMany` acepta `V` si el valor previo, la fila guardada **o la ausencia**, es
exactamente `V − 1`— y la primera escritura de una identidad nueva lleva `1`. Se caen dos frases de
L14: el caso especial «no hay fila y `V` es `0`» y el «reconstruye en cero». La reconstruccion
recalcula la version contando su historial, asi que una existencia con `N` movimientos lleva `N`, igual
que el camino vivo. Eso ademas cierra mejor el agujero que L14 justificaba con la ventana exclusiva:
despues de una reconstruccion, un escritor viejo con `V = 1` no pasa contra una fila con `N ≠ 0`.

L16 — T5 cerrada, y con ella las seis specs. La version vive en `Stock` (`readonly version`, `0` al
construir y en `zero`, `+1` en `increase`/`decrease`, viaja en el DTO de creacion para que una lectura
conserve la guardada), la ausencia de fila cuenta como `0` en el invariante del puerto, y `saveMany`
rechaza el lote entero con `StockVersionConflictError` —clave, version y version guardada— mientras
`replaceAll` escribe lo que recibe sin comparar. En Postgres la comparacion y la escritura son **una
sola sentencia** (CTE con `values`, `on conflict … do update … where stock.version = excluded.version -
1` y una cola que devuelve la fila salteada con su version previa): no hay ventana entre comparar y
escribir, y el primer intento del worker —upsert con guarda mas una lectura de diagnostico— nombraba
la clave equivocada porque veia su propia escritura. La reconstruccion cuenta su historial: `N`
movimientos dejan la version en `N`, igual que el camino vivo.

Verificado: `pnpm check` verde con core **439** casos y postgres **198** contra base real (eran 429 y
192 antes de T5), RED observado en dominio, en la suite de puerto con el doble y en la base antes de
cada arreglo, y un diferencial de las suites que el pedido no nombraba: 274/274 identicas contra el
commit base. El bullet de `Pendiente` que decia que la actualizacion perdida no estaba defendida quedo
reescrito: ahora dice que la defiende la version y que sigue sin defenderse lo que cruce dos filas.

Estado de la feature: S1-S6 entregadas en la rama `feat/disponible-y-contratos` sobre `master`, en
cortes por tarea. Queda **una decision del humano**, no trabajo: la forma de entrega (una PR por tarea
o la rama entera), porque la rama ya suma mas de 4.000 lineas de autoria en seis commits.

L17 — La revision nativa del corte T4+T5 no aprobo: **escalo** con `cause: unknown_causality` sobre
`R2-002` (lente de legibilidad) y el proveedor cerro con `native_stop_required`. El texto del hallazgo
no viajo esta vez, pero el id coincide con el de la revision anterior, que era la confusion de nombres:
en un test, `anyLot`/`anyLocation` significaban «cualquiera» en una reserva y a la vez «la existencia
que no tiene lote», que es una identidad concreta y lo contrario de un comodin.

Decision del humano ante el escalamiento: corregir y volver a revisar. La correccion separa los dos
nombres en los dos archivos de test (`anyLot`/`anyLocation` quedan para la reserva, `noLot`/`noLocation`
para la existencia), con el comentario que explica por que no son lo mismo. Ninguna asercion cambio:
los 18 casos de los dos archivos siguen verdes. El comportamiento del motor no se toco.

L18 — La segunda revision escalo, pero el refuter **corroboró** un hallazgo severo y el store del
proveedor (`.git/gentle-ai/review-transactions/v2/<lineage>/review-state.json`) guarda los textos que
la fachada no expone: los lei de ahi en vez de adivinar. Dos criticos, y los dos eran reales:

- **`R1-001`** (riesgo, `pg-stock-repository.ts:201`): `saveMany` deduplicaba el lote por identidad
  quedandose con la ultima. Sin version eso era inofensivo; con version rompe el invariante por los dos
  lados: dos escrituras de la misma identidad en la **misma** version se colapsaban en una y el
  conflicto se perdia en silencio, y un lote correcto con la misma identidad en versiones consecutivas
  se rechazaba porque solo sobrevivia la ultima. Arreglado conservando la promesa vieja: el lote se
  agrupa por identidad guardando el orden y se escribe **una sentencia por posicion de ocurrencia**, asi
  Postgres nunca ve la misma fila dos veces en un statement y las versiones se comparan ronda por ronda.
- **`R3-001`** (confiabilidad, `stock.ts:96`): la reconstruccion no es una **epoca**. Un escritor que leyo
  la version `N` antes de reconstruir lleva `N + 1`; la reconstruccion recalcula `N`, la condicion
  `stock.version = excluded.version - 1` lo acepta y pisa la cantidad reconstruida. Mi L15 decia que eso
  quedaba cerrado y era falso: la ventana exclusiva frena escritores concurrentes, no a un lector que
  leyo antes y escribe despues. No se toca el comportamiento —S6 congelo «escriben la version que
  calcularon» y la reconstruccion no lee versiones guardadas—: se corrige la **afirmacion** en los dos
  README y en el JSDoc del puerto, y queda nombrado que una epoca es la forma de cerrarlo.
- **`R2-001`**: el parrafo del FIFO describia el comportamiento anterior a mi tope por libre del lote.
- **`R2-003`**: el conteo de casos de contrato de postgres. El worker lo verifico y el 113 de antes era
  correcto; con los tres casos nuevos queda en 116, y el 118 que pedia la sugerencia no se sostiene.

Verificado: `pnpm check` verde con core **442** y postgres **201** contra base real, RED observado en los
tres casos nuevos contra el doble y contra la base, y un diferencial de las suites que el pedido no
nombraba con los mismos conteos antes y despues.

L19 — Cierre de `R3-001`: la reconstruccion **ahora si es una epoca**, y el corte es del adaptador, no
del core. `replaceAll` lee las versiones guardadas de la empresa dentro de la misma transaccion y la
misma ventana exclusiva que ya toma, y escribe por fila `max(calculada, guardada + 1)`; la identidad que
no tiene fila guardada escribe la calculada. `saveMany` no cambia: su regla «acepta `V` si lo previo
—la fila o la ausencia, que vale `0`— es `V − 1`» rechaza justamente el `guardada + 1` que lleva un
lector vivo, porque la fila reconstruida quedo en `>= guardada + 1` y nunca en `guardada`.

El core queda intacto: `rebuild.ts` sigue contando el historial y su caso de la deriva sigue viendo
`findMany: 0`, porque la lectura pasa adentro de `replaceAll`. Cuatro casos nuevos en la suite de
contrato del repositorio, que corren contra el doble en memoria **y** contra la base; dos de ellos
fallan con `2 !== 6` contra el codigo anterior, que es exactamente el agujero: la reconstruccion
reseteaba el contador y el escritor viejo pasaba. Verificado: `pnpm check` verde con core **446** y
postgres **205**. La documentacion de los dos paquetes dejo de decir que el agujero esta abierto.

Lo que queda abierto de este arreglo, dicho sin maquillar: una reconstruccion paga una lectura extra de
las existencias de la empresa (las mismas que borra enseguida) y una segunda reconstruccion sobre un
historial sin cambios sube la version uno por corrida; las cantidades no cambian.

L20 — Los benchmarks encontraron un defecto real en T4, y la migracion quedo verificada.

**El defecto.** `firstEntryOrder` tardaba **103 s con 1.000.000 de movimientos** y 500 lotes, y crecia
con el historial y no con los lotes. La causa no era el indice —`movement_lot_arrival` estaba bien— sino
la forma de la consulta: el cruce `join unnest(...) on asked.lot_id is not distinct from
movement.destination_lot_id` no sirve como prefijo del indice, asi que el planificador terminaba
ordenando **499 millones** de filas (el producto entre las 500 claves y el historial). Medido con
`EXPLAIN (ANALYZE, BUFFERS)`: 186 s con los lotes entrando al principio y **305 s** con los lotes
repartidos en el historial, que es el caso realista.

Arreglado sin tocar el puerto ni la semantica: cada identidad se resuelve con una subconsulta
correlacionada —el `min(recorded_seq)` de su tramo en el indice— y el lote se compara con **igualdad**,
con el caso sin lote en una segunda consulta con `is null`. Resultado con el mismo millon de movimientos
y los lotes repartidos: **22 a 53 ms** de mediana segun la carga de la maquina, `Index Cond` sobre las
cuatro columnas y 500 busquedas de indice, ninguna fila ordenada. Los cinco casos de contrato del puerto siguen verdes, sin cambios.

**El resto, medido y sin sorpresas** (1.000.000 de movimientos, 500 existencias, 200 reservas):
`findByPairs` 9,2 ms; pagina por keyset de 101 filas 6,6 ms; `findMany` de una clave 4,0 ms;
`saveMany` leyendo y escribiendo una fila 8,8 ms; `replaceAll` —la lectura de versiones de la epoca mas
el reemplazo de 500 filas— 68,1 ms. El script queda en `packages/postgres/scripts/bench.mjs` para que
los numeros se puedan reproducir.

**La migracion.** Verificada sobre una base con **200.000 existencias** creada sin la columna:
`alter table stock add column version integer not null default 0` tarda **5 ms** porque es solo
metadatos, el chequeo como `not valid` mas `validate` tarda **69 ms**, y las 200.000 filas quedan en
version `0`. Contra el motor: la fila migrada se lee con cantidad 10 y version 0, la primera escritura
la deja en 20 y version 1, y la escritura que salio de la lectura vieja se rechaza con
`StockVersionConflictError`. La receta quedo en §Migrar una base existente del README de postgres.

L21 — Decision del humano sobre la reentrada de lotes, textual: «No se reutilizan los códigos de lote».
Con eso el caso no existe: una partida agotada no vuelve a entrar, asi que el `min(recorded_seq)` del
primer ingreso historico **es** la antiguedad del lote y no hace falta distinguir una reentrada de un
ingreso original. S5 lo dice ahora en vez de dejarlo implicito. No hay codigo que cambiar y no hay
costo nuevo: la regla del catalogo —un codigo de lote pertenece a una partida y no se recicla— es lo
que sostiene el criterio, y por eso queda escrita. Si algun dia el catalogo empieza a reciclar codigos,
esto vuelve a ser una decision abierta y la opcion correcta seria la edad desde el ultimo agotamiento,
que pide caminar el historial del lote.

L22 — Correccion de los cinco hallazgos de la revision del corte de rendimiento, todos de legibilidad y
todos reales: (a) el sembrado del banco clavaba el tramo en 2.000 movimientos, asi que por encima del
millon **los codigos de lote se repetian** y el ejemplo documentado de 5.000.000 sembraba justo la
reentrada que el catalogo no permite —ahora el tramo se deriva de la escala y con un millon se siembran
500 lotes distintos, verificado con `count(distinct)`—; (b) la «mediana» tomaba el elemento de arriba en
muestras pares, ahora promedia los dos del medio; (c) el `EXPLAIN` usaba una copia a mano de la consulta
del adaptador y ahora pide el plan de `FIRST_ENTRY_ORDER_SQL`, que es el texto que el adaptador ejecuta;
(d) `#firstEntryOf` recibe una rama tipada y no un predicado SQL como texto; y (e) los numeros del JSDoc
y del README ahora dicen el rango medido —**22 a 53 ms**— en vez de una cifra clavada, porque la mediana
depende de la carga de la maquina aunque el plan sea el mismo.

Tambien quedo un dato honesto que no estaba: una corrida de `pnpm check` fallo en
`a registration of another company does not wait for the rebuild window`, y no se reprodujo ni aislada
ni en la suite completa despues (205/205 dos veces). Es una prueba de ventana por tiempo, y queda como
sospecha de inestabilidad, no como defecto confirmado.

L23 — Las dos observaciones de la revision del corte de las correcciones, y la primera es una
**repeticion**: al partir la consulta del orden de ingreso en dos ramas deje el segundo `filter` despues
del primer `await`, que es exactamente el defecto que la primera revision de T3 me marco («captura antes
de la primera lectura») y que yo habia arreglado en `AvailabilityQueries`. Las dos ramas se arman ahora
antes de la primera consulta y hay un caso que lo fija: una sesion de mentira cambia el pedido mientras
la primera consulta esta en vuelo, y las dos ramas tienen que usar la misma foto —falla con el codigo
anterior, pasa con el arreglo—. La segunda: el banco afirma que el sembrado dejo exactamente
`min(lotes, movimientos)` lotes distintos, en vez de que eso viva como un chequeo manual en este
documento.

Dejo escrito lo que aprendi, porque es lo unico que evita la tercera: **cada vez que una consulta pasa
de una a dos llamadas, la captura de los argumentos va antes de la primera**. El defecto no lo encontro
un test mio; lo encontro la revision, dos veces.

L24 — Los dos ultimos hallazgos, cosmeticos y aplicados: `kinds` paso a `lotCountRows` en la asercion
del banco, y el test del lector nombra `LOT_PARAMETER` en vez de indexar `parameters[3]` sin
explicacion. Cuatro lineas, ninguna de comportamiento. Con esto la revision dejo de encontrar defectos y
paso a encontrar nombres: la senal de que el codigo convergio. `pnpm check` verde: core 446, postgres
206.
