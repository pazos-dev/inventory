# Pruebas de carga del inventario

Carpeta `bench/`: un paquete privado del workspace, fuera de `packages/`, para medir el adaptador
Postgres de dos maneras con la misma base y el mismo driver:

- **`direct`** manda el SQL del adaptador por un cliente `pg` y nada más. No construye existencias, no
  valida identificadores y no pasa por el motor. Es la mitad "base de datos" de la comparación.
- **`engine`** recorre el camino real: `InventoryDb` de `@pazos-dev/inventory-postgres`, las lecturas
  de existencias por `StockQueries` del core y el registro por `MovementCommands.register`, con su
  unidad de trabajo y su bloqueo por par. El registro se puede mezclar en sus tres clases —entrada
  (`register-in`), salida (`register-out`) y traslado (`register-transfer`)— y pesarlas entre sí. Con
  `--ops=rebuild` corre además `StockRebuild.run`, la reconstrucción del historial, que se mide aparte
  porque no es una llamada de petición y respuesta.

La diferencia entre las dos tablas, sobre el mismo Postgres y los mismos datos, es lo que el motor
cuesta arriba del adaptador. La comparación solo vale si la carga es la misma: por eso las dos
modalidades comparten los flags, el sembrador, el muestreo de identidades y el driver.

## La empresa

El esquema es de varias empresas y el bench mide **una**: `BENCH`. La empresa es el alcance de la
instancia del motor —se entrega una sola vez, al armarlo, `InventoryDb.connect(config, BENCH)`— y no
viaja en cada llamada, así que el modo `engine` no tiene dónde declarar otra. El id es estable y vive
en `bench/src/database.mjs`: lo escribe la siembra en `warehouse`, `location`, `movement` y `stock`, lo
lleva el SQL del modo `direct` como primer predicado igual que el adaptador (`where stock.company_id =
$1`), y lo usa la reconstrucción, cuyas dependencias salen de la fachada ya armada con la empresa
(`InventoryDb.stockRebuildDependencies()`). La base del bench guarda solo esa empresa, así que el
muestreo de identidades y los conteos de la siembra la leen entera: los que llevan el filtro son las
consultas que se miden, porque son las del adaptador.

El esquema aísla por esa columna: las seis tablas llevan `company_id text not null` y la empresa va
adelante en la clave de todas —`(company_id, id)` en `warehouse`, `location`, `movement` y
`reservation`, `(company_id, article_id, warehouse_id)` en `stock_minimum`, y el único
`nulls not distinct` de `stock` sobre `(company_id, article_id, warehouse_id, lot_id, location_id)`—, y
cada una tiene RLS con `using (company_id = current_company())`. La base del bench se conecta como
dueña de las tablas, que **no** queda sujeta a las políticas (`enable` y no `force`); lo que el bench
mide es el aislamiento de las consultas, que filtran por su cuenta. Por eso arma el motor con
`applicationRole: 'not-checked'`: con el default, la primera transacción acotada rechazaría esa
conexión con `ApplicationRoleReachesAllError` (ver «El rol de la aplicación» en el README del
adaptador). Que una empresa no vea las filas de
otra lo prueba la suite de aislamiento (`packages/postgres/tests/isolation.test.mjs`), que consulta con
el rol de la aplicación —no con el dueño, a quien RLS no alcanza—, no el bench.

**Reconstruir todas las empresas es una operación de mantenimiento, no una corrida del bench.** La que
se mide con `--ops=rebuild` es la de su empresa: corre con el alcance normal del motor, así que solo
alcanza sus filas y su ventana exclusiva no frena a las demás. La global enumera las empresas de
`warehouse` y reconstruye cada una con su alcance, y para eso necesita una conexión que no esté sujeta
a RLS: la dueña de las tablas. El bench no la usa ni la mide.

**Los números de este documento son históricos**: se midieron antes del cambio de multiempresa, sobre
un esquema sin `company_id`. Cada consulta lleva ahora un predicado más —la empresa adelante de la
clave—, así que las tablas y los ejemplos de abajo no son una comparación contra lo que esta rama mide.

## Puesta en marcha

El bench importa los paquetes del workspace por su `exports`, que apuntan a `dist/`. Antes de correrlo
hay que construir:

```bash
pnpm install
pnpm build
```

No trae Docker ni migraciones: la base vive en el mismo clúster descartable que levantan los
contratos (`packages/postgres/scripts/ensure-database.mjs`, `/tmp/inventory-pg` sobre
`127.0.0.1:55432`, `fsync` apagado). El bench crea **su propia base**, `inventory_bench`, al lado de
`inventory_test`, y aplica el esquema con
`packages/postgres/scripts/schema-sql.mjs` — el mismo texto que ejecutaría `psql -f schema.sql`,
incluido el `drop` inicial. Nunca toca la base de los contratos ni el clúster del sistema.

Para apuntar a otra base descartable:

```bash
BENCH_DATABASE_URL=postgres://postgres@127.0.0.1:55432/inventory_bench pnpm --filter bench run load -- ...
# o, si solo se quiere cambiar el nombre de la base sobre el clúster de siempre:
INVENTORY_BENCH_DATABASE=inventory_bench_2 pnpm --filter bench run load -- ...
```

## Datos

El sembrador carga `--rows` existencias sobre `--articles` artículos y `--warehouses` almacenes. La
identidad de una existencia es `(artículo, almacén, lote, ubicación)` con el índice único
`nulls not distinct` de `stock`, así que las filas sembradas son todas identidades distintas: el lote
sale de una ranura de 4 (la ranura 0 es "sin lote") y la ubicación de otra (la ranura 0 es "sin
ubicar"), y cada par artículo + almacén avanza su propia ranura. Resultado: **un cuarto de las filas
sin lote, un cuarto sin ubicación y una de cada dieciséis sin ninguno de los dos**, que son los casos
que el lector trata con `is not distinct from`. Las cantidades van de 1 a 500.

`--quantity=N` cambia ese reparto por una cantidad fija: las `--rows` existencias quedan con `N`
unidades cada una. Sin el flag se siembra el reparto de 1 a 500 de siempre, que es el que reproduce
las mediciones anteriores del documento; con él, una mezcla que saca unidades se puede correr sin que
las identidades se agoten (la aritmética está en
[Movimientos mezclados](#movimientos-mezclados-cinco-a-la-vez)).

Con `--movements` el sembrador agrega historial que **explica esas existencias**: son compras
(`reason = 'purchase'`, sin almacén de origen) cuya cantidad suma exactamente la cantidad de su fila,
repartidas en una o más compras por identidad. Las dos tablas salen de la misma historia generada, así
que reconstruir las existencias desde el historial devuelve exactamente lo sembrado y
`StockRebuild` no aborta con un historial incoherente —eso sería una siembra rota, no una medición—.
Una compra no puede partir una cantidad en más partes que unidades tiene la fila, así que el reparto
parejo se completa con las primeras filas que todavía tengan lugar; el resultado es el mismo en cada
corrida.

Los movimientos se intercalan: la vuelta `n` lleva la compra `n` de cada existencia que todavía tenga
algo que comprar, de modo que una página de 100 movimientos toca artículos y almacenes distintos y no
cien compras de la misma fila. El `occurred_at` avanza un minuto por movimiento en el orden en que se
insertan, así que la fecha crece con `recorded_seq` y el historial se lee como una línea de tiempo
(aunque lo que manda el orden es `recorded_seq`, como dice el puerto). Las compras sembradas llevan
`reference = 'BENCH-SEED'`: es un documento opaco como cualquier otro y sirve para contar lo sembrado
sin confundirlo con los movimientos que dejan las corridas de registro.

La siembra se saltea cuando los dos conteos ya coinciden —`--rows` existencias y `--movements` compras
del sembrador— porque sembrar 200 000 filas en cada corrida haría que nadie corriera el bench dos
veces, y `--reseed` la fuerza. Una entrada y una salida escriben sobre una identidad que ya existía, así
que no cambian el conteo de `stock` ni el de las compras sembradas, y la siembra sigue salteándose
entre corridas. Un traslado, en cambio, escribe la identidad de destino: cuando esa combinación de
lote y ubicación ya estaba sembrada —lo más común, porque cada par artículo + almacén siembra doce de
las dieciséis combinaciones— la fila se actualiza y el conteo no cambia; cuando no estaba, la fila se
crea y el conteo de `stock` deja de coincidir, así que la corrida siguiente vuelve a sembrar. No se
pierde nada: el plan es el mismo en cada corrida.

## Flags

Los mismos para las dos modalidades. Valor por defecto entre paréntesis; `--help` los imprime.

| Flag | Qué hace | Defecto |
| --- | --- | --- |
| `--mode=direct\|engine` | qué se mide: el SQL del adaptador o el motor completo | `direct` |
| `--rows` | existencias sembradas en la base del bench | `100000` |
| `--quantity` | unidades de cada existencia sembrada; `0` deja el reparto de 1 a 500 | `0` |
| `--movements` | compras sembradas que explican esas existencias; `rebuild` las necesita | `0` |
| `--articles` | artículos distintos sobre los que se reparten las filas | `2000` |
| `--warehouses` | almacenes distintos sobre los que se reparten las filas | `8` |
| `--keys` | claves o pares que pide cada llamada del modo `direct` | `10` |
| `--concurrency` | trabajadores en vuelo; `1` es la línea de base secuencial | `1` |
| `--duration` | segundos de carga; `0` la desactiva | `10` |
| `--iterations` | total de llamadas; `0` la desactiva | `0` |
| `--ops` | operaciones a correr, separadas por coma | las del modo |
| `--weights` | peso relativo de cada operación, `nombre:peso` | `1` por operación |
| `--explain` | imprime `EXPLAIN (ANALYZE, BUFFERS)` en vez de correr la carga | `false` |
| `--reseed` | vuelve a sembrar aunque el conteo de filas coincida | `false` |

Operaciones por modalidad:

| Modo | Operaciones |
| --- | --- |
| `direct` | `findMany`, `findByPairs`, `findByArticle`, `existsInWarehouse` |
| `engine` | `get` (una existencia por `StockQueries.get`), `levels` (un par por `StockQueries.levels`), `register-in` (compra por `MovementCommands.register`), `register-out` (venta por el mismo caso de uso), `register-transfer` (traslado entre dos ubicaciones del mismo almacén), `rebuild` (`StockRebuild.run`) |

`rebuild` es la única operación que **no** corre por defecto en `engine`: tarda segundos en vez de
milisegundos, toma la ventana exclusiva de la empresa del bench —bloqueo de asesoramiento, no `lock
table`—, y su latencia arruinaría los percentiles de las demás. Se pide con `--ops=rebuild` —sola, o
junto a otras— y se reporta aparte (ver
[Reconstrucción de existencias](#reconstrucción-de-existencias)). Sin `--movements` no se puede medir:
reconstruir un historial vacío deja la tabla de existencias vacía, y el bench lo rechaza.

`--keys` solo tiene sentido en `direct`: es el tamaño del arreglo que viaja en cada llamada. En
`engine` cada llamada es una operación del caso de uso y pide una sola clave o un solo par.

`--weights` reparte las llamadas entre las operaciones que se pidieron, sea cual sea la modalidad;
las tres clases de registro se pesan igual que `get` o `levels`. El peso se escribe `nombre:peso`,
una vez por operación, separado por comas: `--weights=register-in:3,register-out:2,
register-transfer:1` es el reparto 3 : 2 : 1 del ejemplo de abajo. Un nombre que no está en `--ops`
se rechaza con el mismo mensaje que una operación desconocida en `--ops`.

Los dos comandos del documento, tal cual:

```bash
pnpm --filter bench run load -- --mode=direct --rows=200000 --keys=10 --concurrency=10 --duration=10
pnpm --filter bench run load -- --mode=engine --rows=200000 --concurrency=10 --duration=10 --ops=register-in,get,levels
```

## Driver

`--concurrency` trabajadores en vuelo: cada uno espera su llamada antes de pedir la siguiente, nunca
dos a la vez por trabajador. Las operaciones rotan por una lista armada con los pesos, y cada
trabajador toma el siguiente número de llamada de un contador compartido (entre la condición y el
incremento no hay `await`), así que el reparto por peso se cumple sobre el total y no por trabajador.
La corrida termina con la primera de las dos cotas: `--duration` segundos o `--iterations` llamadas
totales. Con `--concurrency=1` queda la línea de base secuencial: una llamada, después la otra.

Antes de medir se hace **una llamada por operación** de calentamiento: el primer viaje paga la
conexión y el plan y no es carga. Si el calentamiento falla, la corrida no empieza.

Las identidades de las llamadas se muestrean una vez al arrancar (`order by random() limit n`) y
después se rotan con una ventana corrediza. El pool de claves escala con `--keys` y `--concurrency`;
así dos trabajadores no piden siempre la misma fila y la carga no se concentra en una sola clave
caliente. Como consecuencia, la latencia es de caché caliente en el pool de claves muestreado, no de
un patrón de acceso nuevo por llamada. Si `--keys` pide más claves que pares distintos tiene el pool,
una misma clave puede repetirse adentro de la llamada: el SQL del adaptador tolera repetidos.

## Cómo leer la salida

```
         operacion   peso    llamadas       ops/s   errores       p50       p95       p99      p999
------------------  -----  ----------  ----------  --------  --------  --------  --------  --------
          findMany      1        5127       512.5         0     6.352     9.607    12.517    22.079
       findByPairs      1        5127       512.5         0     4.272     7.076    10.215    19.607
     findByArticle      1        5127       512.5         0     3.023     5.756     8.835    14.716
 existsInWarehouse      1        5127       512.5         0     4.962     8.679    11.232    21.189
             total      4      20.508      2050.1         0     4.657     8.524    11.287    21.033

medido: 10.00 s  latencia en ms; percentiles sobre las llamadas que terminaron
```

- **peso**: el `--weights` efectivo de la operación; la fila `total` es la suma de los pesos.
- **llamadas**: llamadas terminadas de esa operación, errores incluidos.
- **ops/s**: llamadas de esa operación divididas por el tiempo medido. En una fila de operación es su
  cuota del total; la fila `total` es el throughput agregado.
- **errores**: llamadas rechazadas (por ejemplo un timeout de statement bajo contención). Si hay
  alguno, abajo de la tabla va la primera excepción de cada operación. Un bench con errores no es un
  bench válido: es una medición de fallas.
- **p50/p95/p99/p999**: latencia por llamada en milisegundos, por rango más cercano —el valor de una
  llamada real, sin interpolar—. `p999` es el caso peor del milésimo superior y es donde se ven los
  bloqueos y los recoles de plan.
- La latencia del driver incluye la espera en el pool. Si la cola del pool es más chica que la
  concurrencia, eso aparece en los percentiles altos; el pool se abre con `--concurrency + 2`.

`--explain` no corre carga: imprime `EXPLAIN (ANALYZE, BUFFERS)` de las cuatro consultas del lector
con las mismas claves que usaría la carga. Ejemplo con 200 000 filas y 10 claves, recortado:

```
=== findMany (10 claves)
Hash Semi Join  (cost=438.51..1720.20 rows=1 width=31) (actual time=1.187..2.566 rows=10.00 loops=1)
  Hash Cond: ((stock.article_id = asked.article_id) AND (stock.warehouse_id = asked.warehouse_id))
  Join Filter: ((NOT (asked.lot_id IS DISTINCT FROM stock.lot_id)) AND (NOT (asked.location_id IS DISTINCT FROM stock.location_id)))
  Buffers: shared hit=534
  ->  Bitmap Heap Scan on stock  (actual time=1.023..2.012 rows=760.00 loops=1)
        ->  Bitmap Index Scan on stock_article_id_warehouse_id_lot_id_location_id_key
Execution Time: 2.735 ms
```

## Ejemplo trabajado

Corrida real en esta máquina: **200 000 filas**, 2 000 artículos, 8 almacenes, modo `direct`,
10 claves por llamada, concurrencia 10, 10 segundos.

```bash
pnpm --filter bench run load -- --mode=direct --rows=200000 --keys=10 --concurrency=10 --duration=10
```

```
base: postgres://postgres@127.0.0.1:55432/inventory_bench
modo: direct  filas: 200.000  cantidad por fila: 1-500  movimientos: 0 (sembradas ahora en 7.2 s)  articulos: 2000  almacenes: 8
claves: 10  concurrencia: 10  pool: 12  duracion: 10 s  iteraciones: sin cota
operaciones: findMany x1, findByPairs x1, findByArticle x1, existsInWarehouse x1
muestras: 250 existencias, 247 pares, 96 identidades de registro

         operacion   peso    llamadas       ops/s   errores       p50       p95       p99      p999
------------------  -----  ----------  ----------  --------  --------  --------  --------  --------
          findMany      1        5127       512.5         0     6.352     9.607    12.517    22.079
       findByPairs      1        5127       512.5         0     4.272     7.076    10.215    19.607
     findByArticle      1        5127       512.5         0     3.023     5.756     8.835    14.716
 existsInWarehouse      1        5127       512.5         0     4.962     8.679    11.232    21.189
             total      4      20.508      2050.1         0     4.657     8.524    11.287    21.033

medido: 10.00 s  latencia en ms; percentiles sobre las llamadas que terminaron
```

Lectura: veinte mil llamadas en diez segundos, 2 050 por segundo en agregado, cero errores. Las
cuatro operaciones se reparten por igual (peso 1), así que cada una hizo 5 127 llamadas. `findMany` es
la más cara en p50 (6,35 ms con 10 claves completas: el plan es el `Hash Semi Join` de arriba) y
`existsInWarehouse` la más barata por p50 (4,96 ms) aunque su p999 (21,19 ms) muestre que el
`Index Only Scan` de almacén no siempre alcanza. Los p999 de 20 ms con p50 de 4-6 ms son la espera en
el pool cuando los diez trabajadores piden a la vez, no una consulta lenta.

La misma corrida **por el motor** (`--mode=engine --rows=200000 --concurrency=10
--ops=register-in,get,levels`), con el registro incluido:

```
modo: engine  filas: 200.000  cantidad por fila: 1-500  movimientos: 0 (sembradas ahora en 7.2 s)  articulos: 2000  almacenes: 8
claves: 10  concurrencia: 10  pool: 12  duracion: 10 s  iteraciones: sin cota
operaciones: register-in x1, get x1, levels x1

         operacion   peso    llamadas       ops/s   errores       p50       p95       p99      p999
------------------  -----  ----------  ----------  --------  --------  --------  --------  --------
      register-in      1        5218       521.4         0    10.511    16.465    22.361    34.928
               get      1        5218       521.4         0     2.743     4.446     6.234    11.781
            levels      1        5217       521.3         0     5.119     7.716    10.189    19.734
             total      3      15.653      1564.2         0     5.182    13.800    18.045    29.890
```

`get` es la lectura de una sola existencia: 2,74 ms de p50 contra los 6,35 ms de un `findMany` de
diez claves, que es otra carga. `levels` es el par completo —`findByPairs` más las reservas activas—
y paga 5,12 ms. `register-in` es una transacción con dos escrituras, el bloqueo por par y la lectura de
mínimos y reservas: 10,51 ms de p50 con diez trabajadores, el precio de la atomicidad y del lock.

## Movimientos mezclados, cinco a la vez

El registro se mide en sus tres clases, todas por el mismo caso de uso `MovementCommands.register`, con
los puertos reales del adaptador (`PgUnitOfWork`, `PgMovementWriter`, `PgStockRepository`) y los mismos
cuatro fakes del suite de contratos:

| Operación | Hecho que registra | Efecto sobre la existencia |
| --- | --- | --- |
| `register-in` | compra: `reason: 'purchase'`, sin almacén de origen | entra en la identidad sembrada |
| `register-out` | venta: `reason: 'sale'`, sin almacén de destino | sale de la identidad sembrada, que ya tiene unidades |
| `register-transfer` | traslado: mismo almacén, otra ubicación. `reason: 'adjustment'`, el único motivo del vocabulario que no limita el sentido del hecho | sale de una ubicación y entra en otra del mismo almacén |

Las tres devuelven lo que devuelve el caso de uso (`{ status: 'recorded', ... }` o
`alreadyRecorded`), y un rechazo —existencia insuficiente, lote que no corresponde, ubicación de otro
almacén— lo cuenta el driver como error y lo reporta con su primera excepción. Nada se descarta en
silencio: un bench con errores es un bench que midió fallas.

Cada clase tiene su propia ventana corrediza sobre el muestreo de identidades. Con un solo cursor
compartido, la identidad avanza con el mismo contador que la clase y el reparto por peso tiene
período: con 3 : 2 : 1 sobre 99 identidades, un tercio de ellas recibía siempre entrada y traslado y
nunca vendía. Con una ventana por clase cada identidad ve las tres, y dos clases pueden caer sobre la
misma existencia a la vez —que es la contención que el bloqueo por par existe para resolver—.

### La cantidad sembrada: `--quantity`

Una salida solo puede sacar de una identidad que tenga unidades. Con el reparto de 1 a 500 hay filas de
una sola unidad: la primera venta sobre ellas se rechaza y la corrida mediría rechazos, no throughput.
De ahí `--quantity=N`: las `--rows` existencias quedan con `N` unidades y ninguna identidad se agota
antes de que la corrida termine.

La aritmética del peor caso, que es la que se usa para elegir el número:

```
llamadas        = ops/s medidos × segundos de la corrida
peor caso        = llamadas × 10        (todas las llamadas sobre la misma identidad
                                         y todas con el tope de cantidad del bench, 10)
cantidad >= peor caso
```

La corrida de abajo hace 767 ops/s durante 20 s: **15 350 llamadas**, y el peor caso son **153 500
unidades en una sola identidad**. Sembrada con `--quantity=200000`, la identidad aguanta hasta 20 000
llamadas de 10 unidades, es decir ~26 s a ese ritmo: un 30 % de margen sobre la corrida reportada. En
la práctica el peor caso no se da —la rotación reparte las llamadas sobre ~100 identidades, unas 150
cada una, ~830 unidades con la media de 5,5 por hecho—, pero el techo no depende de que la rotación se
porte bien.

Sin `--quantity` el bench no cambia la siembra por atrás: imprime un aviso en la cabecera
(`aviso: register-out, register-transfer consume existencias sembradas de 1 a 500; con
--quantity=N ...`) y la corrida sigue. Si aparece stock insuficiente, la tabla lo muestra como error
en vez de esconderlo.

### Los números

Máquina y clúster de siempre —8 vCPU, PostgreSQL 18.6 descartable con `fsync=off`—, 200 000 filas,
concurrencia 5, 20 segundos por corrida, `--quantity=200000`. Latencia en ms.

**Reparto 3 : 2 : 1** — `--weights=register-in:3,register-out:2,register-transfer:1`

```bash
pnpm --filter bench run load -- --mode=engine --rows=200000 --quantity=200000 --concurrency=5 \
  --duration=20 --ops=register-in,register-out,register-transfer \
  --weights=register-in:3,register-out:2,register-transfer:1
```

Corrida 1 (sembró ahora, 8,8 s):

```
         operacion   peso    llamadas       ops/s   errores       p50       p95       p99      p999
------------------  -----  ----------  ----------  --------  --------  --------  --------  --------
       register-in      3        7676       383.7         0     5.906    10.123    15.229    29.500
      register-out      2        5116       255.7         0     5.998    10.205    15.436    47.962
 register-transfer      1        2558       127.9         0     6.144    10.422    15.480    30.436
             total      6      15.350       767.3         0     5.974    10.211    15.326    31.050
```

Corrida 2:

```
         operacion   peso    llamadas       ops/s   errores       p50       p95       p99      p999
------------------  -----  ----------  ----------  --------  --------  --------  --------  --------
       register-in      3        6600       329.9         0     6.807    12.554    20.460    40.070
      register-out      2        4398       219.8         0     6.845    12.638    20.967    44.602
 register-transfer      1        2199       109.9         0     7.112    12.956    20.864    39.816
             total      6      13.197       659.7         0     6.864    12.616    20.808    40.309
```

Corrida 3, la que decide si las dos primeras están en la misma banda:

```
         operacion   peso    llamadas       ops/s   errores       p50       p95       p99      p999
------------------  -----  ----------  ----------  --------  --------  --------  --------  --------
       register-in      3        7329       366.4         0     6.281    10.674    16.964    27.527
      register-out      2        4886       244.3         0     6.340    10.595    16.151    34.232
 register-transfer      1        2443       122.1         0     6.547    11.153    17.202    31.473
             total      6      14.658       732.8         0     6.339    10.747    16.814    29.675
```

**Reparto parejo 1 : 1 : 1** — sin `--weights`, cada operación con peso 1

```bash
pnpm --filter bench run load -- --mode=engine --rows=200000 --quantity=200000 --concurrency=5 \
  --duration=20 --ops=register-in,register-out,register-transfer
```

Corrida 1:

```
         operacion   peso    llamadas       ops/s   errores       p50       p95       p99      p999
------------------  -----  ----------  ----------  --------  --------  --------  --------  --------
       register-in      1        5098       254.7         0     4.369     9.637    16.593    31.320
      register-out      1        5098       254.7         0     5.823    11.378    18.969    29.678
 register-transfer      1        5097       254.7         0     7.085    13.653    22.073    41.323
             total      3      15.293       764.2         0     5.929    11.791    19.491    37.287
```

Corrida 2:

```
         operacion   peso    llamadas       ops/s   errores       p50       p95       p99      p999
------------------  -----  ----------  ----------  --------  --------  --------  --------  --------
       register-in      1        4731       236.5         0     4.957     9.792    14.740    30.125
      register-out      1        4731       236.5         0     6.495    11.234    16.979    33.844
 register-transfer      1        4730       236.4         0     7.993    12.893    20.158    36.306
             total      3      14.192       709.4         0     6.577    11.665    17.707    33.844
```

**¿Coinciden?** El reparto parejo sí: 764,2 y 709,4 ops/s agregados, 7 % de diferencia, y el peso 1
se cumple exacto en las tres filas (5 098 / 5 098 / 5 097 en la primera corrida, 4 731 / 4 731 / 4 730
en la segunda). El 3 : 2 : 1 también, con más ruido: 767,3 / 659,7 / 732,8, es decir 660–767 ops/s
—un 14 % entre la primera y la segunda, que es la corrida más lenta de las cinco—. La tercera se hizo
justamente por eso: cae en 732,8, entre las dos, así que la banda es de ±7 % alrededor de ~730 ops/s y
el valor bajo es ruido de la máquina (la carga del sistema estaba en 7,7 sobre 8 vCPU durante la
serie), no un cambio de régimen.

**Lectura:**

- Cero errores en las cinco corridas de 20 s. Con `--quantity=200000` ninguna identidad se quedó sin
  unidades: las salidas y los traslados consumieron su existencia y el registro no rechazó nada.
- El reparto por peso se cumple sobre el total: 7 676 : 5 116 : 2 558 es 3 : 2 : 1 sobre 15 350
  llamadas (redondeo de la última llamada de cada trabajador al cortar por duración).
- Con una sola clase de movimiento por llamada, el throughput agregado es de ~730 ops/s con cinco
  trabajadores, contra los ~1 564 de la corrida de arriba con diez: no es una regresión, es otra
  carga. Ahí dos tercios de las llamadas eran lecturas y solo un tercio escribía; acá **las cinco
  conexiones escriben** y cada escritura es una transacción con el bloqueo por par. La contención no
  está en Postgres, está en el lock de la aplicación, y por eso el agregado no escala con la
  concurrencia: lo que crece es la cola (p95 10,7 ms y p99 16,8 ms contra un p50 de 6,3).
- La entrada es la más barata de las tres (p50 4,4–5,0 ms en el reparto parejo) y el traslado la más
  cara (7,1–8,0 ms): un traslado toca dos identidades, escribe dos filas de `stock` y bloquea el par
  con las dos escrituras adentro de la misma transacción. La venta queda en el medio (5,8–6,5 ms).
- En el 3 : 2 : 1 los tres p50 se pegan (5,9 / 6,0 / 6,1): con cinco trabajadores y más llamadas por
  segundo la cola del pool domina la diferencia entre clases, y no el trabajo de cada una.

## Reconstrucción de existencias

```bash
pnpm --filter bench run load -- --mode=engine --rows=200000 --movements=200000 --ops=rebuild
```

La operación corre `StockRebuild.run` del core con los puertos reales del adaptador:
`PgMovementReader` como historial, `PgStockRepository` como proyección y `PgUnitOfWork` como
transacción, que es lo que devuelve `InventoryDb.stockRebuildDependencies()` sobre la fachada ya armada
con la empresa del bench. La exclusión que la reconstrucción pide —`{ isolation: 'snapshot',
exclusive: true }`— no se traduce en un `lock table movement, stock in access exclusive mode`, sino en
el bloqueo de asesoramiento **de esa empresa**: es la ventana que este cambio acotó, y el `lock table`
quedó solo para el alcance de sistema —una unidad de trabajo exclusiva sin empresa, la que bloquea las
tablas del historial y su proyección—, que el bench no usa. Nada del camino es un doble; lo único que
agrega el bench es un envoltorio sobre el lector que cuenta las llamadas a `listAfter`
(`bench/src/rebuild.mjs`), porque **ese es el número de la decisión**: la reconstrucción pagina por
keyset con página de 1000 y cada viaje es un rango del índice.

No entra en la tabla de percentiles: no es una llamada de petición y respuesta que se repita hasta una
cuota, es una operación de mantenimiento que lee el historial entero una vez y termina. Se reporta
línea por línea, con tres corridas —una en frío y dos de repetición—; si `rebuild` es la única
operación, `--iterations=N` fija cuántas corridas se hacen (el millón de movimientos se reconstruye en
minuto y medio por keyset, así que hay tiempo para una corrida de cada tamaño).

Salida real con 200 000 filas y 200 000 compras:

```
reconstruccion de existencias (StockRebuild.run, paginas de 1000):
  corrida 1: 200.000 movimientos aplicados, 200.000 existencias escritas, 201 llamadas a listAfter, 16.2 s (12.333 movimientos/s)
  corrida 2: 200.000 movimientos aplicados, 200.000 existencias escritas, 201 llamadas a listAfter, 15.4 s (12.966 movimientos/s)
  corrida 3: 200.000 movimientos aplicados, 200.000 existencias escritas, 201 llamadas a listAfter, 15.7 s (12.712 movimientos/s)
  llamadas a listAfter por millon de movimientos: 1.005 (piso de 1.000: una por pagina)
  memoria: 341 MB de RSS del proceso al terminar
```

### Antes y después de la paginación por keyset

Misma máquina y mismo clúster que el resto del documento —8 vCPU, PostgreSQL 18.6 en el descartable con
`fsync=off`—. Cada identidad tiene una compra, así que los movimientos son tantos como las existencias.
«Antes» es el mismo bench con la reconstrucción que paginaba con `list({ limit: 100, offset })`;
«después» es `listAfter` con página de 1000. Entre las dos columnas cambian dos cosas y nada más: la
lectura del puerto y el tamaño de la página.

| Existencias y movimientos | Llamadas antes | Tiempo antes | RSS antes | Llamadas después | Tiempo después | RSS después |
| --- | --- | --- | --- | --- | --- | --- |
| 50 000 | 501 | 6,45 / 6,07 / 6,09 s | 225 MB | 51 | 3,53 / 3,24 / 3,31 s | 222 MB |
| 200 000 | 2 001 | 48,8 / 48,1 / 48,8 s | 370 MB | 201 | 16,2 / 15,4 / 15,7 s | 341 MB |
| 1 000 000 | 10 001 | 956,4 s | 739 MB | 1 001 | 86,9 s | 710 MB |

Las tres corridas de 50 000 y de 200 000 son tres repeticiones de la misma medición; las del millón son
una corrida por columna (`--iterations=1`). La base sembrada mide 28, 89 y 448 MB; después de la
reconstrucción por keyset del millón la misma base midió 522 MB, porque `replaceAll` borra y reinserta
un millón de filas y los tuplos muertos quedan hasta que haya `vacuum`. El millón entra en esta máquina,
pero apenas: la siembra deja el `tmpfs` del clúster en 448 MB y el proceso que reconstruye llega a
710 MB de RSS.

### Qué dicen los números

- **Los viajes bajan en la razón de la página, exactamente**: 501 → 51, 2 001 → 201 y 10 001 → 1 001,
  diez veces menos, que es la razón entre 100 y 1000. El viaje de más de cada caso es la última página,
  que vuelve vacía y es la que corta el bucle.
- **El tiempo deja de crecer en superlineal**: veinte veces más historial (50 000 → 1 000 000) es 25,9
  veces más tiempo (3,4 s → 87 s), es decir ~N^1,1; con `offset` era 154 veces (6,2 s → 956 s), ~N^1,7.
  La mejora crece con el historial porque lo que se elimina es justamente lo que crecía: cada página
  recorría el índice desde el principio para descartar lo salteado. `EXPLAIN (ANALYZE, BUFFERS)` de la
  consulta nueva con la página de 1000 sobre 200 000 movimientos, en los dos extremos del historial:

```
-- cursor en el primer movimiento
Limit  (cost=8.85..604.04 rows=1000 width=40) (actual time=0.101..0.601 rows=1000.00 loops=1)
  InitPlan 1
    ->  Index Scan using movement_pkey on movement movement_1  (actual time=0.047..0.048 rows=1.00)
          Index Cond: (id = 'MOV-BENCH-SEED-1'::text)
  ->  Index Scan using movement_recorded_seq_key on movement  (actual time=0.100..0.467 rows=1000.00)
        Index Cond: (recorded_seq > (InitPlan 1).col1)
Execution Time: 0.780 ms

-- cursor en el último movimiento
Limit  (cost=8.85..604.04 rows=1000 width=40) (actual time=0.130..0.131 rows=0.00 loops=1)
  InitPlan 1
    ->  Index Scan using movement_pkey on movement movement_1  (actual time=0.075..0.076 rows=1.00)
          Index Cond: (id = 'MOV-BENCH-SEED-200000'::text)
  ->  Index Scan using movement_recorded_seq_key on movement  (actual time=0.128..0.128 rows=0.00)
        Index Cond: (recorded_seq > (InitPlan 1).col1)
Execution Time: 0.217 ms
```

  Las dos páginas cuestan lo mismo, y ninguna se parece a los 459,9 ms que tardaba la última página de
  100 por `offset` sobre un millón de movimientos. La consulta del cursor que no existe cuesta lo mismo
  que cualquier otra: el subselect no encuentra fila, no devuelve ninguna, y el lector comprueba la
  existencia sólo en ese caso.
- **La memoria no es el problema, y el keyset no la cambia**: el RSS va de 739 a 710 MB al millón y de
  370 a 341 MB a 200 000. Lo que domina es el `Map` con las existencias reconstruidas y la escritura,
  no la lectura. El costo restante es el disco: la base del millón ocupa 448 MB y llegó a 522 MB después
  de una reconstrucción.
- **Los datos quedaron coherentes**: la consulta que compara cada fila de `stock` con la suma de sus
  movimientos devuelve 0 diferencias después de la corrida por keyset, y ninguna de las corridas abortó
  con `StockRebuildError.inconsistentHistory` —la reconstrucción entera del millón lo certifica por
  construcción: aplica el historial completo y corta con el movimiento que no cierra—.

## Las seis corridas de esta máquina

Máquina: 8 vCPU (Intel i5-1035G1), Node 26.13.0, pnpm 12.19.0, PostgreSQL 18.6 en el clúster
descartable con `fsync=off` y `synchronous_commit=off`. Latencia en ms.

### `direct`

| Filas | Claves | Conc. | Operación | ops/s | p50 | p95 | p99 | p999 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 50 000 | 1 | 1 | `findMany` | 355,7 | 0,831 | 1,360 | 1,736 | 2,541 |
| 50 000 | 1 | 1 | `findByPairs` | 355,7 | 0,761 | 1,283 | 1,602 | 3,202 |
| 50 000 | 1 | 1 | `findByArticle` | 355,6 | 0,566 | 1,010 | 1,357 | 2,305 |
| 50 000 | 1 | 1 | `existsInWarehouse` | 355,6 | 0,440 | 0,826 | 1,105 | 2,370 |
| 50 000 | 1 | 1 | **total** | **1 422,6** | 0,647 | 1,210 | 1,549 | 2,410 |
| 200 000 | 10 | 10 | `findMany` | 512,5 | 6,352 | 9,607 | 12,517 | 22,079 |
| 200 000 | 10 | 10 | `findByPairs` | 512,5 | 4,272 | 7,076 | 10,215 | 19,607 |
| 200 000 | 10 | 10 | `findByArticle` | 512,5 | 3,023 | 5,756 | 8,835 | 14,716 |
| 200 000 | 10 | 10 | `existsInWarehouse` | 512,5 | 4,962 | 8,679 | 11,232 | 21,189 |
| 200 000 | 10 | 10 | **total** | **2 050,1** | 4,657 | 8,524 | 11,287 | 21,033 |
| 200 000 | 100 | 25 | `findMany` | 144,9 | 73,168 | 155,887 | 173,362 | 340,086 |
| 200 000 | 100 | 25 | `findByPairs` | 144,8 | 72,756 | 141,337 | 157,067 | 240,457 |
| 200 000 | 100 | 25 | **total** | **289,7** | 72,913 | 151,200 | 167,478 | 336,998 |

La tercera corrida es la que muestra el costo de pedir de más: con 100 claves por llamada y 25
trabajadores, cada llamada devuelve hasta 1 200 filas y la latencia salta de 4,6 a 72,9 ms de p50. El
throughput agregado cae a 290 ops/s porque el trabajo por llamada es diez veces mayor.

### `engine`

| Filas | Conc. | Operación | ops/s | p50 | p95 | p99 | p999 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 50 000 | 1 | `get` | 173,3 | 0,912 | 1,433 | 1,836 | 2,516 |
| 50 000 | 1 | `levels` | 173,2 | 1,679 | 2,676 | 3,195 | 3,829 |
| 50 000 | 1 | `register-in` | 173,2 | 2,900 | 4,443 | 5,147 | 6,911 |
| 50 000 | 1 | **total** | **519,7** | 1,707 | 3,730 | 4,685 | 5,883 |
| 200 000 | 10 | `register-in` | 521,4 | 10,511 | 16,465 | 22,361 | 34,928 |
| 200 000 | 10 | `get` | 521,4 | 2,743 | 4,446 | 6,234 | 11,781 |
| 200 000 | 10 | `levels` | 521,3 | 5,119 | 7,716 | 10,189 | 19,734 |
| 200 000 | 10 | **total** | **1 564,2** | 5,182 | 13,800 | 18,045 | 29,890 |
| 200 000 | 25 | `register-in` | 498,7 | 28,585 | 47,600 | 61,938 | 151,225 |
| 200 000 | 25 | `get` | 498,7 | 5,238 | 11,128 | 14,579 | 62,435 |
| 200 000 | 25 | `levels` | 498,7 | 10,258 | 21,159 | 28,760 | 68,690 |
| 200 000 | 25 | **total** | **1 496,2** | 10,913 | 38,895 | 53,832 | 89,179 |

De 1 a 10 trabajadores el throughput agregado se triplica (520 → 1 564 ops/s) y de 10 a 25 baja un
poco: el adaptador ya está saturado y lo que crece es la cola — el p999 de `register-in` pasa de 35 a
151 ms. Ese es el punto que la persona que corre el bench tiene que decidir con los números a la
vista: cuánta concurrencia aguanta el caso de uso sin que la cola se vuelva el problema.

El modo `engine` hace ~1 564 llamadas por segundo con diez trabajadores contra las ~2 050 del modo
`direct`, pero no son la misma operación: `direct` rota cuatro consultas de una llamada y `engine`
mezcla una lectura de una existencia, un par con sus reservas y una transacción de registro.

## `tinybench`: comparar alternativas in-process

`tinybench` se usa para lo único que hace bien: comparar código del proceso, sin I/O, lado a lado.
No es el driver de carga —no maneja conexiones, concurrencia contra una base ni percentiles de una
carga real— y por eso la carga va por el driver propio.

```bash
pnpm --filter bench run inproc -- --time=500
```

```
tarea                                      ops/s        p50        p99       p999    muestras
----------------------------------  ------------  ---------  ---------  ---------  ----------
row -> plain object (5 filas)            4449742      0.000      0.001      0.011     1849366
row -> Stock (5 filas)                    182050      0.005      0.021      0.049       83393
StockQueries.get (lector falso)           130598      0.007      0.030      0.070       57489

latencia en ms. Sin base de datos: el bench no mide I/O, mide lo que corre en el proceso.
```

Lectura: mapear cinco filas a objetos planos es lo que cuesta leer un resultado; construir las cinco
`Stock` —con la validación del constructor y la inmutabilidad— baja de 4,4 M a 182 k operaciones por
segundo, es decir ~5 µs por cinco filas. Pedir la existencia por `StockQueries.get` con un lector falso
cuesta otros ~0,7 µs. Con eso, la diferencia entre las tablas de `load` se puede atribuir: **el motor
no es lo que hace lenta una lectura; la consulta sí.** Un `get` del modo `engine` tarda 2,7 ms de p50
con diez trabajadores y acá el motor completo sobre un lector falso tarda 0,007 ms.

## Límites

- **Las tres clases de registro escriben.** Cada corrida inserta movimientos (con ids nuevos por
  cantidades a existencias que ya existían: la entrada suma, la salida resta, el traslado resta en una
  ubicación y suma en otra. El conteo de `movement` crece con cada corrida y el de `stock` solo cambia
  si la ubicación de destino de un traslado no estaba sembrada. Para volver a un estado limpio,
  `--reseed` o cambiar `--rows`.
- **Una mezcla con salidas necesita `--quantity`.** Sin él, la siembra de 1 a 500 se queda corta y la
  corrida mide rechazos por existencia insuficiente: el bench los reporta como errores, no los esconde.
- **`rebuild` también escribe, y más**: reemplaza las existencias de su empresa —todas las del bench—
  adentro de una transacción con la ventana exclusiva de esa empresa tomada, y el conteo no cambia
  porque lo escrito es lo que el historial produce. El borrado y la reinserción dejan tuplos muertos: la
  base del millón pasó de 448 MB a 522 MB después de una reconstrucción. Sembrar un millón de
  existencias y un millón de compras tardó 93,1 s y ocupó 448 MB en el `tmpfs` del clúster descartable.
- **Los números de `register-in`, `register-out` y `register-transfer` son optimistas**: el clúster
  descartable corre con `fsync=off` y `synchronous_commit=off`. Un clúster con durabilidad real va a
  mostrar p50 y p99 más altos. Además, la serie de movimientos mezclados se corrió con la máquina
  cargada (load average 7,7 sobre 8 vCPU), así que su dispersión entre corridas es parte del número.
- **Tres puertos son fakes**: el catálogo de artículos (es de otro módulo), los mínimos, las reservas
  y la ubicación. Son los mismos que modela
  `packages/postgres/tests/contracts/registration-race.test.mjs`. Lo que se mide es el costo del
  inventario, no el de los módulos vecinos.
- **No hay caché de aplicación ni red**: el cliente y el servidor están en la misma máquina y el
  muestreo de claves deja la caché caliente. Sirve para comparar, no para presupuestar producción.
- **El SQL del modo `direct` está copiado a mano** de `packages/postgres/src/stock/pg-stock-reader.ts`
  (`bench/src/sql.mjs` lo dice en cada sentencia). Si el adaptador cambia su consulta, hay que cambiar
  la copia: es el precio de medir el texto que viaja y no un método de TypeScript.
- El paquete no tiene `test` ni entra en `pnpm check`: no agrega tiempo ni resultados al check del
  monorepo. Se corre a mano.
