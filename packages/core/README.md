# @pazos-dev/inventory-core

Núcleo de inventario embebible. El dominio y la capa de aplicación viven acá, sin dependencias de
transporte, ORM ni base de datos; las extensiones (por ejemplo PostgreSQL) son paquetes hermanos que
implementan sus puertos.

## Modelo de dominio

Las entidades son **objetos (clases)**: validan en el constructor y se congelan al nacer, así que
una instancia que existe es una instancia válida. Cada entidad tiene su carpeta con `dto`, `rules`,
`errors`, `value-objects` e `index`.

| Entidad | Estado | Reglas |
| --- | --- | --- |
| `Warehouse` | Implementada | Identidad y nombre obligatorios. El nombre se recorta y conserva su grafía; no se exige unicidad. Igualdad por identidad. |
| `Location` | Implementada | Ubicación física dentro de un almacén. La **identidad es el id**; la **forma exacta** —entre 1 y 4 segmentos recortados, no vacíos y sin el separador `-`— es lo que distingue una ubicación de otra y de ella se deriva el `code`, que no viaja en el DTO. El almacén es parte de lo que la ubicación significa: el DTO de cambio no lo lleva, así que una ubicación no se muda de almacén. Igualdad por id. |
| `Movement` | Implementada | Identidad propia, artículo, **motivo**, **origen**, **destino**, cantidad positiva y `occurredAt`. La clase no se declara: **la deduce el core** — solo destino = `inbound`, solo origen = `outbound`, ambos = `transfer`. Sin ningún almacén no es un movimiento, y un traslado a la **misma identidad** —mismo almacén, mismo lote y misma ubicación— se rechaza. Igualdad por identidad. También deduce `effects`: la lista de almacén + lote + ubicación + dirección que el caso de uso recorre, primero lo que sale y después lo que entra. El lote y la ubicación de cada lado los declara quien registra el hecho, y si el artículo se sigue por lote lo dice el catálogo. El **motivo** es obligatorio y acota las direcciones posibles; la **referencia** es opaca y opcional. |
| `Stock` | Implementada | Identidad = artículo + almacén + lote + ubicación; la cantidad no la define. Lote y ubicación son opcionales y `null` es la existencia **sin** lote y la existencia **sin ubicar**: existencias válidas y distintas de las que sí lo tienen. Cantidad como `Quantity` (entero no negativo), operaciones `increase`/`decrease` que devuelven una existencia nueva, y nunca queda negativa: sacar de más es `InsufficientStockError`. Lleva también **`version`**, la cuenta de escrituras aplicadas: nace en `0` y `increase`/`decrease` devuelven `version + 1` (§La versión de la existencia). |
| `StockMinimum` | Implementada | Identidad = **artículo + almacén**, sin lote: el mínimo se mide contra el total del par. `minimum` es `Quantity | null`, `0` se normaliza a `null` y un mínimo negativo, fraccionario o `NaN` es `InvalidStockMinimumError`. Igualdad por identidad. |
| `Reservation` | Implementada | Existencia **comprometida** para un **artículo + almacén**, con lote y ubicación opcionales (`null` es «cualquier lote» y «cualquier ubicación»). Cantidad positiva, referencia opaca obligatoria y `expiresAt: Date | null` como dato. Nace `active` y solo pasa a `consumed`, `released` o `expired`: **nunca vuelve a estar activa**. Igualdad por id. |

Los nombres van en inglés, igual que en el resto del ecosistema: `Warehouse` = almacén,
`Movement` = movimiento, `Stock` = existencia, `Location` = ubicación, `Reservation` = reserva.

### Ubicaciones físicas

`Location` es el lugar físico dentro de un almacén: un estante, un nivel, un hueco. Su **identidad
es la forma exacta**, no un código libre: una lista ordenada de segmentos, `['E', 'A', '3']`, que se
lee de lo general a lo particular.

El **código es derivado**, no un dato de entrada: `code = segments.join('-')` → `E-A-3`. El DTO no
acepta un código y la entidad lo calcula al construirse; un código que llegue por el llamador se
ignora, porque tener dos fuentes de verdad sobre la misma ubicación es exactamente lo que hay
que evitar con un código de entrada.

Reglas de los segmentos:

- Entre **1 y 4** segmentos: cuatro niveles ya son una ubicación; más es una ruta.
- Cada segmento se recorta y no puede quedar vacío.
- Un segmento **no puede contener el separador `-`**: `A-B` haría ambiguo el código, que no
distinguiría un segmento con guion de dos segmentos. Se rechaza en vez de escaparse.

La ubicación **pertenece a un almacén** (`warehouseId`) y su identidad es el id. Una lista vacía, un
segmento vacío o con el separador, más de cuatro segmentos o un id inválido son errores de dominio
(`LocationError`) al construir la entidad, antes de tocar cualquier puerto.

La ubicación **participa de la identidad de la existencia** y del efecto del movimiento
(§Ubicación en la identidad de la existencia), y solo puede usarse en efectos de **su** almacén.

Una ubicación que guarda existencias **no se borra**: `LocationCommands.remove(stocks, writer, id)`
lee las existencias de la ubicación con `stocks.findByLocation` y falla con `LocationInUseError`
cuando hay alguna, sin llegar al puerto de escritura. Borrarla dejaría existencias y efectos de
movimientos apuntando a una ubicación que ya no está. Una ubicación sin existencias se borra igual
que siempre y la que no existe sigue respondiendo `false`, así que el orden de las preguntas es
lectura primero y escritura después.

### Ubicación en la identidad de la existencia

La ubicación es **parte de la identidad**: una existencia es
`(articleId, warehouseId, lotId, locationId)`. Dos estantes del mismo almacén con el mismo lote son
dos existencias distintas, cada una con su cantidad; no son dos filas del mismo saldo. La ubicación
es **opcional**: `locationId: LocationId | null`, y `null` significa «sin ubicar», una existencia
válida y distinta de las que sí están ubicadas. No hay asignación automática: quien registra el
movimiento declara la ubicación de cada lado, igual que el lote.

El movimiento la declara por lado —`originLocationId` y `destinationLocationId`— y el **efecto la
lleva**: `effects` es almacén + lote + ubicación + dirección, primero lo que sale y después lo que
entra.

La regla de autotraslado compara la **identidad entera**: mismo almacén, mismo lote **y** misma
ubicación es un traslado que no mueve nada (`InvalidMovementSelfTransferError`); mover entre dos
ubicaciones del mismo almacén **sí** es un movimiento.

Una ubicación solo vale dentro de **su** almacén, y el core no puede saberlo: no tiene repositorio
de ubicaciones. Lo pregunta el registro del movimiento por el puerto
`LocationDirectory.existsIn(warehouseId, locationId)`, **antes** de abrir la transacción, igual que
el catálogo. Una ubicación que no existe y una que pertenece a otro almacén son el mismo caso para
el puerto —responde una sola pregunta— y por eso las dos fallan con
`MovementLocationNotInWarehouseError`.

Las existencias se leen y se escriben por la identidad completa: `StockKey` lleva `locationId` en
`findMany`, `saveMany` y `replaceAll`, y la reconstrucción agrupa por esa misma clave de cuatro
valores (§Reconstruir la existencia desde el historial). La lectura inversa también existe:
`StockReader.findByLocation` devuelve todo lo que una ubicación guarda, de cualquier artículo y
lote, y es la pregunta que decide si la ubicación se puede borrar (§Ubicaciones físicas).

La clave con la que el core correlaciona esa identidad en memoria la exporta
`stockIdentity(articleId, parts)`, la del par artículo + almacén —la de los mínimos, las reservas y el
bloqueo del registro— `pairIdentity(articleId, warehouseId)`, y la del lote dentro de un almacén —la
del orden de ingreso (§Reparto por lote)— `lotIdentity(articleId, warehouseId, lotId)`. Las tres
devuelven un JSON de los valores y no una concatenación, así ningún identificador puede fabricar la
clave de otro partiendo el separador. Un adaptador que guarde claves en memoria tiene que usar las
mismas: dos claves distintas para la misma existencia serían dos existencias.

### Lotes

El lote es **parte de la identidad** de una existencia: una existencia es
`(articleId, warehouseId, lotId, locationId)`. Dos lotes del mismo artículo en el mismo almacén son
dos existencias distintas, cada una con su cantidad; no son dos filas del mismo saldo. La ubicación
es la cuarta dimensión y se explica en §Ubicación en la identidad de la existencia.

El lote es **opcional**: `lotId: LotId | null`, y `null` significa «sin lote». La existencia sin
lote es una existencia válida y completa, no una existencia incompleta ni un comodín: no se
confunde con ninguna de las que sí tienen lote, y todo lo que funcionaba sin lote sigue
funcionando con `null`.

**No hay asignación automática de una salida.** No hay FIFO, FEFO ni un puerto que reparta una salida entre lotes: quien registra el movimiento declara el lote de cada lado, y omitirlo significa que el movimiento toca la existencia sin lote. Repartir una salida entre varios lotes es una decisión que hoy no existe en el core; cuando exista, será una operación explícita, no un efecto implícito de registrar un movimiento. Lo que sí existe es el reparto **de la lectura**: el disponible por lote imputa lo reservado por FIFO (§Reparto por lote), y eso no mueve ninguna existencia.

Lo que sí existe es la **política de lote por artículo** (§Política de lote por artículo): el
catálogo dice si el artículo se sigue por lote, y eso decide si el movimiento puede o debe
declararlo.

### Política de lote por artículo

Si un artículo se sigue por lote lo decide **el catálogo**, no el inventario. El puerto
`ArticleCatalog.describe` devuelve, en una sola consulta, si el artículo existe y su `lotPolicy`
(`'none'` o `'required'`); el inventario no guarda esa política ni la deduce del historial.

| `lotPolicy` | Qué exige el core | Error |
| --- | --- | --- |
| `'none'` | ningún efecto declara lote | `MovementLotNotAllowedError` |
| `'required'` | **todos** los efectos declaran lote | `MovementLotRequiredError` |

La regla es `MovementRules.assertLotPolicy(effects, policy)` y la aplica el caso de uso con el dato
que ya trajo del catálogo, antes de abrir la transacción. En un traslado «todos los efectos» son los
dos lados: origen y destino, cada uno con su lote.

### Stock mínimo por artículo y almacén

El mínimo de existencia es **opcional** y se guarda por **artículo + almacén**, nunca por lote ni
por ubicación: un artículo con tres lotes en un almacén tiene un solo mínimo, y la comparación usa la
**suma** de los tres, estén ubicados o no. Esa suma es la **existencia física** del par; lo que se
compara con el mínimo es lo **disponible** —la física menos lo que las reservas activas
comprometieron—, no el total físico: un almacén lleno de existencia comprometida igual se repone.
`StockMinimum` es la entidad —`articleId`, `warehouseId` y `minimum: Quantity | null`— y su
igualdad es la del par.

`0` y `null` significan lo mismo —ese par no avisa— y el constructor normaliza `0` a `null`, así hay
una sola forma de decir «sin mínimo». Un mínimo negativo, fraccionario o `NaN` no es un mínimo:
falla con `InvalidStockMinimumError` al construir la entidad, en vez de quedar guardado como un
aviso que nunca se cumple. El par que no tiene mínimo simplemente no existe para el inventario: no
es un error ni un cero implícito.

El aviso se dispara con la regla **estrictamente por debajo** (`disponible < mínimo`): estar justo
en el mínimo alcanza y no avisa. La regla es del dominio (`StockRules.isBelowMinimum`) y la aplica el
registro del movimiento, que devuelve los avisos en su propio resultado:

```ts
{ status: 'recorded', movement, stocks, alerts: readonly StockMinimumAlert[] }
// StockMinimumAlert = { articleId, warehouseId, available, minimum }
```

**El aviso viaja en el resultado**, no por un canal lateral: quien registra el hecho se entera en la
misma respuesta y el core no notifica a nadie. `available` es lo **disponible** del par después del
movimiento —física menos reservado, sin bajar de cero— y `minimum` el mínimo con el que se comparó.
Una repetición (`alreadyRecorded`) no cambió nada, así que **no lleva avisos** y ni siquiera pregunta
por los mínimos.

### Motivo y referencia

Un movimiento dice **por qué** ocurre (`reason`) y puede llevar una **referencia opaca**
(`reference`), como un remito o una factura. El motivo es obligatorio y sale de un vocabulario
cerrado: `MOVEMENT_REASONS` es la lista en ejecución y `MovementReason` el tipo que sale de ella.
Cualquier otro texto es `InvalidMovementReasonError`.

| `reason` | Direcciones admitidas |
| --- | --- |
| `purchase` | `in` |
| `return` | `in` y `out` |
| `sale` | `out` |
| `repair` | `out` |
| `writeOff` | `out` |
| `adjustment` | `in` y `out` |

El motivo y los almacenes tienen que decir lo mismo: una `sale` con un efecto de entrada, o una
`purchase` con uno de salida, es `MovementReasonDirectionMismatchError`. `return` y `adjustment`
admiten los dos sentidos porque el hecho en sí no tiene uno.

La referencia es **opaca**: el core la recorta y la guarda, y no la interpreta ni la usa para
decidir nada. Ausente o `null` es «sin referencia» —no todo hecho tiene un documento detrás—;
texto vacío o de sólo espacios es `InvalidMovementReferenceError`.

### Reservas

Una `Reservation` es existencia **comprometida**, todavía no consumida: alguien apartó unidades de un
artículo en un almacén para un hecho posterior —una venta, una orden de trabajo—. Se reserva para un
**par artículo + almacén**, porque es ahí donde se cuenta la existencia; el **lote y la ubicación son
opcionales** y `null` significa «cualquier lote» y «cualquier ubicación». Cuál se toma es una decisión
del consumo, no de la reserva, así que la reserva no elige lote ni ubicación.

El **estado** cuenta una historia que no vuelve atrás:

| Desde | Hacia |
| --- | --- |
| `active` | `consumed`, `released`, `expired` |

Cualquier otra transición es `InvalidReservationTransitionError` y una reserva **nunca vuelve a estar
activa**: consumida, liberada o vencida es un estado final. Las transiciones permitidas son **dato**
(`RESERVATION_TRANSITIONS`, con `RESERVATION_STATUSES` como vocabulario) y la entidad las aplica en
`withStatus(status)`, que devuelve una reserva nueva y no muta la actual. La reserva nace `active` y
el estado no viaja en el DTO de alta; el estado guardado se rehidrata por el segundo parámetro del
constructor, que no valida transiciones porque leer no es mover.

El **vencimiento es dato, no temporizador**: `expiresAt: Date | null`, `null` es «no vence» y el core
nunca lee el reloj. `reservation.isExpiredAt(now)` responde si la fecha ya llegó —el vencimiento es el
límite, así que en `expiresAt` exacto ya venció— y quién barre las vencidas y las pasa a `expired` es
quien llama. Una fecha que no es fecha es `InvalidReservationExpiresAtError`.

La **referencia** es opaca (el id de una venta, de una orden de trabajo): se guarda recortada y no
vacía, y el core no la interpreta. `ReservationReader.findByReference` agrupa por ella.

**La disponible no la calcula el dominio.** Reservar más de lo disponible falla, y disponible es
`existencia física del par − reservas activas del par`, atravesando lotes y ubicaciones, porque la
reserva no los distingue. Ese cálculo necesita dos puertos, así que lo hace el caso de uso
(`ReservationCommands.reserve`) y falla con `InsufficientAvailableStockError`, que lleva el par y los
números. La regla del dominio es solo `cantidad positiva`: reservar `0` o menos no compromete nada.
La misma resta es la que `AvailabilityQueries` publica para mostrar, con las dos granularidades
(§Disponible).

**Consumir la reserva es parte del movimiento que la salda.** Cuando `MovementCommands.register`
recibe un `reference` y hay una reserva **activa** del mismo **par artículo + almacén** con esa
referencia, la consume con `ReservationWriter.updateStatus(id, 'consumed')` **dentro de la misma
unidad de trabajo**: el movimiento y el cambio de estado son un solo hecho. La coincidencia es por
par, no por lote: una reserva que nombra un lote cubre la salida de cualquier lote de ese par. Si la
reserva no cubre la cantidad del movimiento, falla con `InsufficientAvailableStockError` y la reserva
sigue activa. Una salida sin referencia —o cuya referencia no nombra ninguna reserva activa— es una
salida normal, y una entrada o el lado de destino de un traslado nunca consumen. Lo reservado también
se descuenta de lo disponible en las consultas de existencia y en la comparación con el mínimo
(§Consultas de existencia, §Stock mínimo por artículo y almacén).

### Dónde termina el inventario

El **artículo pertenece al motor de catálogo**, que es otro paquete: define su identidad, su SKU, su
nombre y su unidad de medida, y es el único que puede asignar un código o garantizar que sea único.
El inventario no crea artículos ni propone SKU: guarda una **referencia** (`ArticleId`, un texto
recortado y no vacío) y los hechos de existencia sobre ella.

Por eso acá no hay `Article`, `Sku`, `UnitOfMeasure`, alta de artículos ni sugerencia de códigos. Un
artículo manipulado desde el inventario sería una segunda fuente de verdad sobre el mismo código, y
el historial de existencias quedaría indexado por un dato que el catálogo puede recodificar.

### La empresa: el alcance del motor

La empresa también es una **referencia externa**, como el artículo: el inventario no define la empresa,
su razón social ni su ciclo de vida, y no mantiene el catálogo de empresas. Guarda `CompanyId` —un
texto recortado y no vacío, con las mismas reglas que `ArticleId`: recorta, rechaza vacío, se congela y
compara por texto— y su error es `InvalidCompanyIdError`.

**Y es el alcance de la instancia del motor, no un dato del hecho.** Se entrega una sola vez, al armar
el motor que habla con la base —en el adaptador de PostgreSQL, `InventoryDb.connect(config, company)` o
`fromPool(pool, company)`—, y todo lo que esa instancia lee y escribe es de esa empresa. Ni el DTO, ni
el puerto, ni la entidad, ni la firma de un caso de uso llevan `companyId`: quien llama no puede
declarar una empresa distinta de la del motor que está usando, porque no hay dónde declararla. Lo que
el core recibe sigue siendo lo mismo que antes —un almacén, un movimiento, una existencia— y la
empresa no aparece en ninguna de sus firmas.

**El aislamiento vive en el adaptador, no en el dominio.** El dominio no puede saber que una fila es de
otra empresa: no tiene repositorios, y una comprobación por entidad repetiría en cada caso de uso lo
que el adaptador ya garantiza. El adaptador arma sus puertos con el alcance de la instancia, filtra por
la empresa en cada consulta y deja que la base cierre el paso —en PostgreSQL, una columna compartida
`company_id` con una política de fila por empresa—. Por eso ninguna suite de contrato cambió de firma:
un motor acotado a una empresa implementa los mismos puertos que uno de una sola. La contracara es que
**un caso de uso no alcanza dos empresas a la vez**, y no hace falta: los invariantes del inventario
—existencia, mínimo, reserva— viven dentro de una.

### Jerarquía de errores

Cada entidad expone **una sola clase de error** con constructores nombrados: un import por entidad,
y `error.name` conserva el caso concreto.

```
DomainError                    shared/errors — atrapa cualquier error de negocio
├── QuantityError              → InvalidQuantityError
├── ArticleIdError             → InvalidArticleIdError
├── CompanyIdError             → InvalidCompanyIdError
├── WarehouseError             → InvalidWarehouseIdError, InvalidWarehouseNameError
├── LocationError              → InvalidLocationIdError, EmptyLocationSegmentsError,
│                                TooManyLocationSegmentsError, LocationSegmentSeparatorError
├── MovementError              → InvalidMovementIdError, InvalidMovementQuantityError,
│                                InvalidMovementOccurredAtError, InvalidMovementWarehousesError,
│                                InvalidMovementSelfTransferError, InvalidMovementReasonError,
│                                InvalidMovementReferenceError, MovementLotRequiredError,
│                                MovementLotNotAllowedError, MovementReasonDirectionMismatchError,
│                                UnknownMovementArticleError, MovementLocationNotInWarehouseError
├── StockError                 → InsufficientStockError, InvalidStockMinimumError
├── LotIdError                 → InvalidLotIdError
├── ReservationError           → InvalidReservationIdError, InvalidReservationQuantityError,
│                                InvalidReservationReferenceError, InvalidReservationExpiresAtError,
│                                InvalidReservationStatusError, InvalidReservationTransitionError
└── ApplicationError           casos de uso, también error de negocio
    ├── InsufficientAvailableStockError → InsufficientAvailableStockError
    ├── LocationInUseError     → LocationInUseError
    ├── PaginationError        → InvalidPageLimitError, InvalidPageOffsetError
    ├── StockRebuildError      → InconsistentStockHistoryError
    ├── StockVersionConflictError → StockVersionConflictError
    └── WarehouseInUseError    → WarehouseInUseError
```

```ts
import { ArticleIdError } from '@pazos-dev/inventory-core';

try {
  new ArticleId(' ');
} catch (error) {
  if (error instanceof ArticleIdError) {
    error.name;    // 'InvalidArticleIdError'
    error.message; // 'article id must be a non-empty string'
  }
}
```

Cada agregado sigue la misma forma: un adaptador atrapa `StockError` y responde "existencia
inválida"; el host atrapa `DomainError` y no necesita conocer el catálogo de errores.

Las **reglas** siguen la misma idea: `WarehouseRules`, `MovementRules`, `StockRules` y las
compartidas `TextRules`, `NumberRules`, `DateRules` son clases con métodos estáticos. Un solo import
por archivo en vez de seis funciones sueltas.

El principio de las entidades es **asignar, no decidir**: el constructor tiene cero `if` y el
método del agregado delega la decisión en su regla.

```ts
// Warehouse
this.name = WarehouseRules.name(dto.name);

// Stock
decrease(quantity: Quantity): Stock {
  return this.next(StockRules.quantityAfterDecrease(this.quantity, quantity));
}
```

La regla valida y falla con el error tipado de su agregado; la entidad nunca pregunta primero para
después actuar.

### Decisiones tomadas

- **Objetos de valor con igualdad propia** (`ArticleId`, `CompanyId`, `WarehouseId`, `MovementId`,
  `LotId`, `Quantity`):
  comparan por valor y se congelan al construirse, en vez de viajar como texto suelto.
- **Normalización en el borde**: las identidades se recortan para que dos cargas del mismo código
  se refieran al mismo objeto. La normalización del SKU (mayúsculas) y de la unidad de medida
  (minúsculas) es del catálogo, que es quien asigna esos códigos.
- **El DTO lleva primitivos**, la entidad valida y convierte. La validación no se puede saltear.
- **Errores tipados por entidad**, nunca `null`, `undefined` silencioso ni excepciones genéricas.
- **El lote es identidad, no atributo**: `(articleId, warehouseId, lotId)` define la existencia, y
  `null` es un valor más de esa identidad, no su ausencia. Por eso `findMany` recibe la identidad
  completa y `Stock.zero` la exige: un caso de uso no puede olvidarse del lote sin que el tipo se
  lo diga.
- **La ubicación también es identidad**: se suma a la clave —`(articleId, warehouseId, lotId,
  locationId)`— y `null` es «sin ubicar», un valor más. La regla de autotraslado compara la
  identidad entera, así que mover entre dos estantes del mismo almacén es un movimiento y no un
  traslado vacío.
- **La ubicación pertenece a un almacén y lo verifica el caso de uso**: el dominio no puede saberlo
  sin repositorios, así que el registro pregunta por `LocationDirectory` antes de abrir la
  transacción. El puerto responde una sola pregunta —¿esa ubicación está en ese almacén?— y por eso
  una ubicación inexistente y una de otro almacén fallan con el mismo error.
- **Sin política de asignación de lote**: no hay FIFO/FEFO ni puerto que reparta una salida entre
  lotes. Declarar el lote es responsabilidad de quien registra el movimiento; el core no adivina.
  Lo que sí decide el catálogo es **si el artículo se sigue por lote**, y eso el core lo exige, no
  lo elige.
- **El motivo explica el hecho y lo acota**: no reemplaza la deducción de la clase, porque el
  sentido lo siguen diciendo los almacenes, pero un motivo incompatible con ese sentido es un
  error. Una venta que aumenta existencia es un hecho que no existe, no un dato a corregir después.
- **La referencia es opaca**: el core la guarda sin interpretarla. Si hay que validar contra el
  documento de origen, eso es del sistema que lo emite, no del inventario.
- **La política de lote es del catálogo, no del inventario**: `describe` responde existencia y
  `lotPolicy` en una sola consulta, así el caso de uso no abre dos viajes contra otro proyecto por
  el mismo hecho ni guarda una copia que se pueda desincronizar.
- **`Quantity` es compartida**: la usan `Stock` y `Movement` porque un número que no puede ser una
  cantidad no es un problema de stock ni de movimiento, es un problema de la cantidad misma.
- **El movimiento no declara su clase, la deduce el core**: solo destino es una entrada, solo
  origen es una salida y ambos es un traslado. Así no existe el estado incoherente «entrada con
  cantidad negativa»: el sentido ya lo dicen los almacenes, y la cantidad es siempre positiva.
- **`occurredAt` es la fecha del negocio**, la aporta quien registra el hecho; no se confunde con
  `updated_at`, que es de la persistencia.
- **El movimiento no valida que el artículo o los almacenes existan**: el dominio no tiene
  repositorios. Que las referencias sean reales lo garantiza quien registra el movimiento.
- **La fecha de actualización es de la persistencia**: `updated_at` es una columna de la tabla, no
  estado del dominio. Crear y rehidratar dejan de ser un conflicto: una existencia leída de la base
  conserva la fecha almacenada en vez de que el constructor la pise con la hora del request.
- **Sin dinero en el core**: no hay costo, precio ni valuación; eso entra como kernel separado.
- **La reserva es del par, no del lote**: se compromete existencia para un artículo en un almacén y
  el lote y la ubicación son opcionales, con `null` como «cualquiera». Elegir cuál se toma es una
  decisión del consumo, y una reserva que ya eligiera lote obligaría a repartirla cuando ese lote no
  alcanza.
- **El estado de una reserva es una historia que no vuelve**: `active` y tres estados finales, con
  las transiciones como dato. La reserva nace activa y una consumida, liberada o vencida no se
  reabre: si hace falta más existencia, es otra reserva.
- **El vencimiento es dato, no temporizador**: el core no lee el reloj. `isExpiredAt(now)` responde
  si la fecha ya llegó y quién barre las vencidas es quien llama, igual que `occurredAt` es del hecho
  y no del request.
- **La reserva se consume con el movimiento, no después**: la salida y el cambio de estado van en la
  misma unidad de trabajo, así no existe el estado intermedio «existencia descontada y reserva
  todavía activa», que dejaría el par sobre-comprometido y haría fallar la siguiente venta sin motivo.
- **La empresa es el alcance de la instancia, no un dato del hecho**: se entrega al armar el motor y no
  viaja en el DTO, el puerto ni la entidad. Es la diferencia entre «el pedido dice de qué empresa es»
  —donde quien llama puede mentir o equivocarse— y «este motor es de esta empresa», donde no hay nada
  que declarar. Por eso el aislamiento no agregó ni un parámetro a las firmas del core.
- **`CompanyId` es una referencia externa**, igual que `ArticleId`: el inventario guarda la clave y no
  el catálogo. El formato del código y su unicidad son del motor de empresas; acá solo hay recorte y
  rechazo de vacío. Como la empresa es parte de la identidad, `ALM-1` es un código de cada empresa y no
  del sistema: dos empresas pueden usarlo y son dos almacenes distintos.
- **El aislamiento es del adaptador**: el dominio no ve empresas ni puede compararlas, y el puerto no
  cambia de forma. El adaptador filtra por su alcance en cada consulta y la base lo respalda con una
  política de fila, porque una consulta que se olvide del filtro no puede devolver de más.
- **La ausencia de fila es la versión `0`**: la versión cuenta escrituras y la primera lleva `1`, así
  la regla del puerto es una sola —el valor previo de la clave, la fila **o la ausencia**, tiene que
  ser `V − 1`— y no hay un caso especial para el alta. El caso especial que la primera versión
  soportaba —«no hay fila y la versión es `0`»— se contradecía con `Stock.zero` en `0` y con
  `increase` devolviendo `version + 1`: la primera escritura de una identidad nueva habría sido `1` y
  la regla la rechazaba, así que ninguna existencia se habría podido crear por el camino vivo.

## Capa de aplicación

Un caso de uso orquesta: valida construyendo la entidad, resuelve lo que el dominio no puede saber
—preguntar al catálogo, abrir una transacción, pedir una página— y escribe por los puertos. Nunca
repite una regla del agregado.

Hoy hay seis conceptos con casos de uso, partidos por intención. `MovementCommands.register`
registra un movimiento y aplica su efecto sobre las existencias que toca: es el único lugar del core
donde el hecho del historial, la existencia que lo refleja y la reserva que el hecho salda se
escriben juntos, y por eso el único que necesita una transacción. `WarehouseCommands` y
`WarehouseQueries` son el alta, la edición, el borrado, la consulta y el listado del almacén, el
concepto sobre el que se apoyan los demás.
`LocationCommands` y `LocationQueries` son el alta, la edición, el borrado, la consulta y el listado
**por almacén** de la ubicación física (§Ubicaciones físicas): el listado siempre pide el almacén,
porque una ubicación solo existe dentro de uno, y el borrado consulta las existencias de la ubicación
antes de escribir, porque una ubicación en uso no se borra.
`StockQueries` es la lectura de existencias y no tiene comandos: la existencia se escribe aplicando
un movimiento, nunca a mano. `ReservationCommands` y `ReservationQueries` son las reservas
(§Reservas): reservar, liberar y consumir, y las consultas por id y por referencia. `StockMinimumCommands` y `StockMinimumQueries` son los comandos y las
consultas del mínimo por artículo + almacén (§Stock mínimo por artículo y almacén): `set` es un
upsert, `remove` borra por el par y las consultas leen uno o muchos pares. `StockRebuild` no es un
comando de negocio sino una operación de mantenimiento (§Reconstruir la existencia desde el
historial): recalcula la existencia desde el
historial que ya existe, así que tampoco la edita a mano.

| Puerto | Contrato |
| --- | --- |
| `ArticleCatalog` | `describe(articleId)`: único punto por donde el core pregunta por el artículo. Una sola consulta responde `ArticleDescription = { exists, lotPolicy }`: si existe y si se sigue por lote. El catálogo es otro proyecto, así que el inventario no pide nada más. |
| `MovementReader` | `findById(id)`, `list(query)`, `listAfter(after, limit)`, `findByReference(reference)` y `findByArticle(articleId, query)`. Estrategia de lectura del historial: `list` y `listAfter` devuelven movimientos **en el orden en que se registraron**, estable entre llamadas, que es el que necesita la reconstrucción para componer la historia completa página a página. `occurredAt` es tiempo del negocio y no define ese orden: dos hechos pueden compartir la fecha. **El adaptador tiene que persistir una secuencia de registro monótona** —una columna que solo crece al insertar— y ordenar por ella: sin ese dato el orden de registro no se puede reconstruir. Las dos lecturas existen porque no son la misma: `list` pagina por `offset` para una pantalla, y `listAfter` pagina por **keyset** desde un cursor —`null` arranca en el más viejo— para recorrer el historial entero, que es lo que hace la reconstrucción; con `offset` cada viaje recorre el índice desde el principio para descartar lo salteado, y con el cursor la página es un rango, igual de barata al final que al principio. Un cursor que no existe no responde una página vacía —eso cortaría el historial en silencio—: el adaptador falla. `findByReference` devuelve **todos** los movimientos de esa referencia, en cualquier motivo y sin orden garantizado; la referencia llega recortada y no vacía, porque el caso de uso la construye antes del puerto. `findByArticle` devuelve hasta `limit` movimientos del artículo saltando `offset`, en un orden estable entre llamadas para que dos páginas consecutivas compongan la misma secuencia que una sola, y el caso de uso pide `limit + 1` para responder `hasMore`. |
| `MovementWriter` | `insert(movement)`: `inserted`, o `alreadyRecorded` con el movimiento guardado. La repetición la resuelve el adaptador con su índice único. |
| `StockReader` | `findMany(keys)`, `findByPairs(pairs)`, `findByArticle(articleId, query, filter?)`, `findByArticleAfter(articleId, after, limit, filter?)`, `findByLocation(locationId)` y `existsInWarehouse(warehouseId)`. Lectura de existencias, sin forma de escribir: `findMany` se pide por la identidad completa —lote y ubicación incluidos, `null` para la existencia sin lote y sin ubicar— y devuelve solo las existencias que ya están; `findByPairs` lee varias parejas `StockPair = articleId + warehouseId` en **una sola** llamada, de cualquier lote y ubicación, porque un movimiento toca varios pares y no paga un viaje por cada uno, y sin pares responde `[]`; la lectura por artículo ofrece **las dos formas de paginar**, porque no prometen lo mismo: `findByArticle(articleId, query, filter?)` devuelve hasta `limit` existencias saltando `offset`, que es lo que pide una pantalla, y `findByArticleAfter(articleId, after, limit, filter?)` pagina **por keyset** desde un cursor `after` que es la `StockKey` de la última fila devuelta (`null` arranca en la primera). Las dos comparten un orden que es parte del contrato —**`warehouseId`, después `lotId` con los nulos primero, después `locationId` con los nulos primero**— y es lo que hace que concatenar las páginas por `offset` y caminar con el cursor den la misma secuencia que leer el artículo de una vez, y el contrato lo exige con un caso; el orden es total porque la clave de una existencia es el artículo, el almacén, el lote y la ubicación, y `null` es un valor del orden —la existencia sin lote va antes que todas las que lo tienen— y no una ausencia. Una fila insertada antes del punto repetiría o saltearía una fila con `offset`, y con cursor no: por eso son dos métodos y no uno con la entrada unida, que escondería esa diferencia. `StockFilter = { warehouseId?, locationId? }` acota las dos, sin ninguno es el artículo entero, y una página vacía es el final en las dos; el cursor continúa dentro de lo acotado, un cursor que no existe no responde una página vacía —eso cortaría la lectura en silencio— y el adaptador falla. En las dos el caso de uso pide `limit + 1` para responder `hasMore`. `findByLocation` devuelve todas las existencias de una ubicación, de cualquier artículo y lote, sin orden garantizado y `[]` cuando no guarda ninguna; `existsInWarehouse` responde si el almacén guarda alguna existencia, sea cual sea el artículo, el lote o la ubicación, porque quien borra el almacén no sabe qué artículos lo ocupan. |
| `StockRepository` | `lockByPairs(pairs)`, `saveMany(stocks)`, `replaceAll(stocks)` y hereda `StockReader`, con `StockKey = articleId + warehouseId + lotId + locationId`. `lockByPairs` toma el bloqueo de esos pares `StockPair` hasta el final de la transacción, **exista o no** la existencia que hoy los ocupa —el bloqueo de fila no bloquea nada para la identidad que todavía no está—, y es lo que impide que dos registros del mismo par lean la misma base y el segundo pise el efecto del primero; un adaptador que no puede bloquear rechaza el pedido en vez de cumplirlo a medias. La escritura va en lote porque un movimiento toca varias existencias, y **cada existencia tiene que continuar la versión guardada**: `saveMany` acepta una con versión `V` solo si el valor previo de su clave —la fila guardada, o la ausencia, que cuenta como `0`— es `V − 1`, deja el resto como estaba y rechaza el lote **entero** con `StockVersionConflictError` cuando una no continúa (§La versión de la existencia); un lote que trae la misma identidad varias veces la escribe **en orden**, cada aparición continuando la versión que dejó la anterior, y no como un solo valor final; `replaceAll` deja el guardado exactamente como el lote —lo que no está, no existe— y es **la época**: no compara continuidad, escribe la versión que la reconstrucción calculó y, en una identidad que ya estaba guardada, la deja al menos uno por encima de la guardada —`max(calculada, guardada + 1)`—, así la escritura de un lector que leyó antes de reconstruir no continúa la fila y se rechaza (§La versión de la existencia); quien solo consulta recibe el lector y no puede escribir. |
| `StockMinimumReader` | `findMany(keys)` con `StockMinimumKey = articleId + warehouseId`. Lectura de mínimos **en lote**, porque un movimiento toca varios pares y el registro no paga un viaje por cada uno: devuelve solo los mínimos que existen, así que el par sin mínimo no es un error. La clave no lleva lote: el mínimo es del par. |
| `StockMinimumWriter` | `save(minimum)` y `remove(key)`. `save` es un **upsert**, no un alta: la identidad es el par, no hay un id que elegir ni un estado previo que consultar. `remove` borra el mínimo de ese par. |
| `WarehouseReader` | `findById(id)` y `list(query)`. Estrategia de lectura: `list` devuelve hasta `limit` almacenes en un orden estable, y el caso de uso pide `limit + 1` para responder `hasMore` sin exigirle un `COUNT` al adaptador. |
| `WarehouseWriter` | `insert(warehouse)`, `update(warehouse)` y `delete(id)`. Estrategia de escritura sin lectura previa: `insert` responde `inserted` o `idTaken` con el almacén guardado, `update` responde si el almacén **existe** —repetir los mismos datos sigue siendo una escritura, no una ausencia— y `delete` si borró algo. |
| `LocationReader` | `findById(id)`, `listByWarehouse(warehouseId, query)`, `listByWarehouseAfter(warehouseId, after, limit)` y `existsInWarehouse(warehouseId)`. Lectura de ubicaciones **por almacén**, que es el único ámbito donde existen, y ofrece **las dos formas de paginar** porque no prometen lo mismo: `listByWarehouse(warehouseId, query)` devuelve hasta `limit` ubicaciones saltando `offset`, que es lo que pide una pantalla, y `listByWarehouseAfter(warehouseId, after, limit)` pagina por **keyset** desde un cursor `after` que es la última ubicación devuelta (`null` arranca en la primera). Las dos ordenan **por `id`** y el orden es parte del contrato: es lo que hace que concatenar las páginas por `offset` y caminar con el cursor den la misma secuencia que leer el almacén de una vez, y el contrato lo exige con un caso; sin ese orden serían dos listas distintas. Las dos existen porque una fila insertada antes del punto repetiría o saltearía una fila con `offset`, y con cursor no. Con el cursor la página se traduce por clave primaria a su posición y es un tramo del índice, igual de barata al principio que al final; con `offset` cada viaje recorre desde la primera fila del almacén para descartar lo salteado. En las dos el caso de uso pide `limit + 1` para responder `hasMore` sin exigirle un `COUNT` al adaptador, y un `offset` más allá del final es una página vacía. Un cursor que no existe no responde una página vacía —eso cortaría el listado en silencio—: el adaptador falla, y el almacén sin ubicaciones con cursor `null` sigue siendo una página vacía de verdad. `existsInWarehouse` responde si el almacén tiene alguna ubicación: es la pregunta del borrado del almacén, que no puede verlas desde su puerto de escritura. |
| `LocationWriter` | `insert(location)`, `update(location)` y `delete(id)`, con los mismos significados que el almacén: `insert` responde `inserted` o `idTaken` con la ubicación guardada, `update` si la ubicación **existe** —repetir los mismos datos sigue siendo una escritura— y `delete` si borró algo. |
| `LocationDirectory` | `existsIn(warehouseId, locationId)`. La única pregunta que el registro del movimiento necesita del directorio de ubicaciones: si esa ubicación pertenece a ese almacén. Va **fuera** de la transacción porque la tabla de ubicaciones es de otro módulo, y una ubicación de otro almacén es, para este puerto, una ubicación que no está. |
| `ReservationReader` | `findById(id)`, `findActiveFor(pairs)` y `findByReference(reference)`. Lectura de reservas: `findActiveFor` devuelve **solo las activas** de esos pares `StockPair`, de cualquier lote, ubicación y referencia, en **una sola** llamada, porque las consumidas, liberadas y vencidas ya no comprometen existencia; `findByReference` devuelve **todas** las reservas de esa referencia, en cualquier estado y sin orden garantizado. |
| `ReservationWriter` | `insert(reservation)` responde `inserted` o `idTaken` con la reserva guardada, y `updateStatus(id, status)` responde si **había** una reserva con ese id —no si cambió algo—, porque la transición ya la validó el agregado. El registro del movimiento lo usa para consumir la reserva de su referencia adentro de la misma transacción. |
| `UnitOfWork` | `run(work, request?)`. El core pide atomicidad y el adaptador la resuelve con su motor. `request.isolation = 'snapshot'` pide además que toda la unidad de trabajo vea un solo instante del historial: el adaptador lo cumple con snapshot de lectura (`REPEATABLE READ`/`SERIALIZABLE`) o con un bloqueo que dure lo mismo que `run`. `request.exclusive = true` pide que además nadie escriba durante el `run`: el adaptador lo cumple bloqueando los recursos antes de la primera lectura, o rechaza el pedido si no puede —cumplirlo a medias deja una proyección reescrita sobre un historial que sigue creciendo—. |

El movimiento inyecta los ocho juntos —historial, existencias, catálogo, mínimos, reservas, escritor
de reservas, ubicaciones y unidad de trabajo— como `MovementDependencies`; el almacén inyecta una
estrategia por caso de uso, porque cada operación necesita una sola.

| Paso de `register` | Qué hace |
| --- | --- |
| 1 | Construye el `Movement` con el DTO, que **no lleva la clase**: sale de los almacenes. Valida también el motivo, la referencia y la coherencia entre motivo y dirección. Un DTO inválido falla como error de dominio sin tocar ningún puerto. |
| 2 | `articles.describe`, **fuera** de la transacción y **una sola vez**: si el artículo no existe falla con `UnknownMovementArticleError` antes de abrir la unidad de trabajo; si existe, la misma respuesta trae la `lotPolicy` con la que aplica `MovementRules.assertLotPolicy` —`MovementLotRequiredError` si falta un lote, `MovementLotNotAllowedError` si sobra—. Va afuera porque el catálogo es otro proyecto: una caída suya no puede retener el lock del movimiento insertado. |
| 3 | `locations.existsIn`, también **fuera** de la transacción, **una vez por cada efecto que declara ubicación** y en el orden de `movement.effects`: una ubicación que no está en el almacén de su efecto falla con `MovementLocationNotInWarehouseError` sin abrir la unidad de trabajo. Un movimiento sin ubicaciones no le pregunta nada al directorio. |
| 4 | Dentro de `unitOfWork.run`: `movements.insert`. Si la identidad ya estaba, devuelve `{ status: 'alreadyRecorded', movement }` con el guardado y no lee nada más. Si insertó, bloquea esos pares (`stocks.lockByPairs`) —el hecho primero y la existencia después, el mismo orden que la ventana exclusiva de la reconstrucción— y recién ahí lee **una sola vez** las existencias de los pares artículo + almacén que el movimiento toca (`stocks.findByPairs`) y **una sola vez** las reservas activas de esos pares (`reservations.findActiveFor`). De esa misma lectura de existencias salen las dos cosas: la existencia de cada identidad de `movement.effects` —almacén + lote + ubicación— y el total físico del par contra el que se mide la disponible, así que no hay un viaje más para el mismo dato. |
| 5 | Si el movimiento tiene `reference` y hay una reserva **activa** de esa referencia en el par del **efecto de salida**, esa reserva es la que el hecho consume: si su cantidad no cubre la del movimiento, falla con `InsufficientAvailableStockError` y la reserva queda activa. Después, cada efecto de salida —el origen de un traslado es el único— tiene que cumplir `cantidad <= física del par − reservas activas restantes`, donde «restantes» excluye la que el hecho consume porque deja de estar activa en esta misma transacción. Si no se cumple, falla con `InsufficientAvailableStockError`. Una entrada no tiene efecto de salida, así que no comprueba nada. Todo esto ocurre **antes** de escribir: un movimiento rechazado no deja existencia ni estado cambiado. |
| 6 | Ya aprobada la disponible, escribe el consumo —un solo `reservationWriter.updateStatus(id, 'consumed')`, solo si hay reserva que consumir—, aplica `MovementRules.applyTo` sobre cada efecto —`increase` o `decrease` según su dirección, y una `Stock.zero` con ese lote y esa ubicación para la identidad que todavía no existía— y escribe el lote entero de existencias con **un solo** `saveMany`. La versión la pone el dominio en el mismo paso: la identidad nueva nace en `0` y su primer efecto la deja en `1`, que es la primera versión que el puerto acepta (§La versión de la existencia). |
| 7 | Después de escribir, y adentro de la misma transacción, pide **una sola vez** los mínimos de los pares artículo + almacén que el movimiento tocó (`minimums.findMany`) y lee **de una vez** las existencias de los pares que tienen mínimo (`stocks.findByPairs`) —los lotes que no cambiaron siguen contando, y un solo par también se lee por ahí—. Los pares cuya suma queda **por debajo** de su mínimo vuelven como `alerts`; los que no tienen mínimo y los que quedan justo en el mínimo no avisan. |

Un traslado mueve del origen al destino la cantidad del lote y de la ubicación declarados en cada
lado; una entrada crea la existencia de ese lote y esa ubicación si no existía —la existencia sin
ubicar es otra identidad—; una salida que no entra en la **disponible** del par falla con
`InsufficientAvailableStockError`, y una que sí entra pero pide más de lo que ese lote y esa ubicación
tienen falla con `InsufficientStockError`, aunque otro lote u otra ubicación del mismo almacén tenga
unidades. Las reservas se suman por par y no por lote, así que una reserva cubre el lote que el
movimiento declare. Si algo falla adentro de `run`, no queda movimiento ni existencia escrita ni
reserva consumida: por eso la transacción es un puerto y no un detalle del adaptador.

La repetición no cuesta ninguna lectura previa: `insert` la resuelve adentro de la transacción con el
índice único del adaptador y devuelve el movimiento guardado. La unidad de trabajo sigue haciendo
falta por otra razón: la existencia se lee, se calcula y se escribe, y esa secuencia tiene que ser
atómica frente a otro movimiento que toque el mismo par. Para eso el adaptador necesita bloqueo de
fila o aislamiento serializable; el core no lo puede garantizar con una lectura.

### Movimientos: comandos y consultas

El DTO de un movimiento no dice qué se quiere hacer: **el motor lo deduce de los parámetros**. Solo
destino es `inbound`, solo origen es `outbound`, los dos es `transfer`, y ninguno es inválido. El
llamador describe el hecho —artículo, almacenes, cantidad, fecha— y no puede mentir sobre la
intención. El **motivo** no reemplaza esa deducción: dice *por qué* ocurre el hecho, no qué
dirección tiene, y el core se encarga de que las dos cosas coincidan (§Motivo y referencia).

`Movement.effects` es esa deducción hecha dato: la lista de almacén + lote + ubicación + dirección,
primero lo que sale y después lo que entra. El lote y la ubicación viajan en el efecto y no en
`kind`: dos movimientos del mismo artículo en el mismo almacén pueden afectar existencias distintas. El caso de uso la recorre
y no conoce ninguna clase, así que un tipo nuevo —una merma, un ajuste— aparece en el dominio y el
comando no se toca. Por eso no hay un handler por
`kind`: `kind` es la etiqueta para leer y listar, no el que conduce el efecto.

| Operación | Firma | Peticiones | Resultado |
| --- | --- | --- | --- |
| `MovementCommands.register` | `(deps, dto)` | 1 (`describe`) y 1 `existsIn` por cada efecto con ubicación, ambas fuera de la transacción; adentro, 1 (`insert`), 1 (`lockByPairs`), 1 (`findByPairs`), 1 (`findActiveFor`), 1 (`updateStatus`) solo si consume una reserva, 1 (`saveMany`) y, cuando algún par tiene mínimo, 1 (`minimums.findMany`), 1 (`findByPairs`) y 1 (`findActiveFor`) más para el aviso | `{ status: 'recorded', movement, stocks, alerts }` o `{ status: 'alreadyRecorded', movement }` con el guardado; la repetición no lleva avisos. |
| `MovementQueries.get` | `(reader, id)` | 1 (`findById`) | El movimiento o `null`. |
| `MovementQueries.list` | `(reader, query)` | 1 (`list`) | `Page<Movement>` con la sonda de `limit + 1`. |
| `MovementQueries.byReference` | `(reader, reference)` | 1 (`findByReference`) | Todos los movimientos de esa referencia, en cualquier motivo y sin orden garantizado. La referencia se recorta antes del puerto y un texto en blanco falla como error de dominio. |
| `MovementQueries.byArticle` | `(reader, articleId, query)` | 1 (`findByArticle`) | `Page<Movement>` del artículo, con la sonda de `limit + 1`. El id del artículo y la página se validan antes del puerto. |

**El aviso se mide sobre lo disponible.** Cuando algún par del movimiento tiene mínimo, el registro
lee otra vez las existencias de esos pares con una sola `findByPairs` y sus reservas activas con una
sola `findActiveFor` —después de escribir, para que el total salga del guardado—, resta por par y
compara contra el mínimo. Dos pares con mínimo cuestan dos viajes —uno por puerto— y no uno por par;
un movimiento cuyos pares no tienen mínimo no suma ninguna lectura a las que ya hizo el registro, y
sin mínimo no hay nada que comparar.

**La disponible se comprueba antes de escribir.** Es la física del par menos las reservas activas del
par, sin contar la que el propio hecho consume; una venta sin reserva que deje el par por debajo de
lo pedido falla con `InsufficientAvailableStockError` sin escribir nada, y el error lleva el par, lo
disponible y lo pedido. Como la disponible nunca supera la física, esa comprobación cubre también la
salida que pide más de lo que hay en el almacén.

Queda además el contrato de los listados: `Page`, `PageQuery`, `PaginationError` y el techo de página
(`PaginationRules.MAX_LIMIT = 100`). Sin ese techo, un listado puede pedir la tabla entera y el
adaptador no tiene con qué negarse. Los listados de almacén y de movimientos ya lo usan; el de `Stock`
todavía no.

### Comandos y consultas del almacén

El almacén es el concepto sobre el que se apoyan los demás: sin almacén no hay existencia que
proyectar. Sus casos de uso están separados por intención, no por comodidad: `WarehouseCommands`
cambia estado y `WarehouseQueries` solo lee. La separación llega hasta el puerto —`WarehouseWriter`
y `WarehouseReader`—, así que una consulta no puede escribir ni por accidente y cada caso de uso
recibe únicamente la estrategia que necesita.

| Operación | Firma | Peticiones | Resultado |
| --- | --- | --- | --- |
| `WarehouseCommands.create` | `(writer, dto)` | 1 (`insert`) | `{ status: 'created', warehouse }` o `{ status: 'idTaken', warehouse }` con el que ya estaba guardado. No pisa nada: la identidad la elige quien llama, así que repetir el alta no es un hecho nuevo. |
| `WarehouseCommands.update` | `(writer, dto)` | 1 (`update`) | El almacén actualizado o `null` si no existe. La identidad no cambia: se reconstruye la entidad con el nombre nuevo, y el `UpdateWarehouseDto` solo lleva el nombre como dato editable. |
| `WarehouseCommands.remove` | `(stocks, locations, writer, id)` | 1 (`existsInWarehouse`) en cada lector y, solo si el almacén está vacío, 1 (`delete`) | `true` si existía. Un almacén con existencias, ubicaciones o las dos cosas falla con `WarehouseInUseError` —lleva el id y qué lo impide: `stock`, `locations` o `both`— sin llegar al puerto de escritura. |
| `WarehouseQueries.get` | `(reader, id)` | 1 (`findById`) | El almacén o `null`. La ausencia es una respuesta; una identidad inválida falla como error de dominio. |
| `WarehouseQueries.list` | `(reader, query)` | 1 (`list`) | `Page<Warehouse>`: normaliza `limit`/`offset` con `PaginationRules`, pide `limit + 1` y recorta. |

**Una petición por operación.** El caso de uso no pregunta «¿existe?» antes de escribir: le pide al
adaptador que lo haga y que responda. `insert` devuelve `idTaken` con el almacén guardado, `update` y
`delete` devuelven si tocaron algo. Menos viajes y, sobre todo, sin ventana entre la lectura y la
escritura, donde otro proceso podía ganar. La garantía entre procesos concurrentes sigue siendo del
adaptador: índice único para el alta, condición sobre la identidad para el resto.

**El borrado pregunta primero.** Es la excepción que el puerto de escritura no puede cubrir: las
existencias y las ubicaciones viven en otros puertos, así que `remove` pregunta a los dos —**siempre
a los dos**, aunque el primero ya lo impida, porque el error nombra todo lo que el almacén guarda—
antes de borrar. Un almacén vacío se borra igual que siempre, la identidad inválida falla antes de
preguntar y un almacén en uso no llega al puerto de escritura. La ventana entre la lectura y el
borrado sigue siendo del adaptador: si otro proceso ocupa el almacén en el medio, la garantía es la
de su motor.

**Validación sin repetir.** El nombre lo valida `WarehouseRules` y la identidad `WarehouseId`, al
construir la entidad; ningún caso de uso repite esa comprobación ni la delega al adaptador.

**Estrategia inyectada.** `WarehouseWriter` y `WarehouseReader` son las estrategias: el core solo
conoce la interfaz y cambiar de motor es cambiar la implementación, no la operación. Se inyectan como
parámetro porque el repo no usa contenedor de dependencias; hoy la única implementación es el doble en
memoria de las pruebas y el adaptador persistente sigue pendiente.

El nombre **no** se exige único: no hay regla de dominio que lo pida y el caso de uso no inventa una.
Si el negocio decide que dos almacenes no pueden llamarse igual, primero aparece el error en el
catálogo del dominio y después el chequeo —que necesita el repositorio— en el caso de uso.

### Consultas de existencia

`StockQueries` es la lectura de existencias y recibe únicamente un `StockReader`, así que una consulta
no puede escribir ni por accidente.

| Operación | Firma | Peticiones | Resultado |
| --- | --- | --- | --- |
| `StockQueries.get` | `(reader, { articleId, warehouseId, lotId?, locationId? })` | 1 (`findMany`) | La existencia de ese lote y esa ubicación, o `null` si no existe. |
| `StockQueries.list` | `(reader, { articleId, warehouseId?, locationId? }, query)` | 1 (`findByArticle`) | Una página de las existencias del artículo por `limit`/`offset`, una por lote y ubicación, la que no tiene lote y la que no está ubicada incluidas: con almacén solo las de ese par, con ubicación solo las de esa ubicación y con los dos solo las que cumplen las dos cosas; sin filtros, las de todos sus almacenes. `query` es `{ limit, offset }` y el caso de uso pide `limit + 1` y recorta para responder `hasMore`, como el resto de los listados. La página y el salto se validan antes del puerto, y un `offset` más allá del final es una página vacía. |
| `StockQueries.listAfter` | `(reader, { articleId, warehouseId?, locationId? }, after, limit)` | 1 (`findByArticleAfter`) | La misma página, pero desde el cursor: `after` es `{ warehouseId, lotId?, locationId? }` —la clave de la última fila devuelta— o `null` para arrancar en la primera, y `limit` son las filas pedidas, con la misma sonda de `limit + 1` para `hasMore`. Es la lectura que camina el artículo entero sin volver a recorrer lo ya leído, y la que usa `total`. Los ids del cursor se validan antes del puerto. |
| `StockQueries.total` | `(reader, { articleId, warehouseId?, locationId? })` | 1 (`findByArticleAfter`) o más | La suma de las cantidades de las existencias del artículo, recorriendo sus páginas con el cursor hasta la última: sin existencias, `0`. Es una derivación de las dos lecturas, no un camino de consulta propio, y la página del recorrido es la del flujo (`MAX_STREAM_LIMIT`) y no la de un listado, porque acá no pagina una pantalla sino una suma que necesita el artículo entero. Dos llamadas separadas a `list` y `total` no son una foto única —entre una y otra puede entrar un movimiento—, así que para comparar cantidad y detalle hay que quedarse con una sola respuesta. |
| `StockQueries.levels` | `(stocks, reservations, { articleId, warehouseId })` | 1 (`findByPairs`) y 1 (`findActiveFor`) | Los tres niveles del par: `physical`, `reserved` y `available`, con el mismo recorte en cero que `AvailabilityQueries.byPair`, en quien delega (§Disponible). |

```ts
// La pantalla pide una página: `limit`/`offset`.
const page = await StockQueries.list(
  reader,
  { articleId: 'ART-1', warehouseId: 'WH-1' },
  { limit: 20, offset: 0 },
);
// El que recorre el artículo entero sigue con el cursor, sin volver a recorrer lo leído.
const last = page.items[page.items.length - 1];
const nextPage = await StockQueries.listAfter(
  reader,
  { articleId: 'ART-1', warehouseId: 'WH-1' },
  {
    warehouseId: last.warehouseId.value,
    lotId: last.lotId?.value ?? null,
    locationId: last.locationId?.value ?? null,
  },
  20,
);
const total = await StockQueries.total(reader, { articleId: 'ART-1', locationId: 'LOC-1' });
const { physical, reserved, available } = await StockQueries.levels(stocks, reservations, {
  articleId: 'ART-1',
  warehouseId: 'WH-1',
});
// 23 físicos, 10 reservados por dos referencias distintas → 13 disponibles
```

**La ausencia es una respuesta.** Una existencia que todavía no se creó responde `null`, no es un
error: la existencia es la proyección del historial. Una identidad inválida —artículo, almacén, lote
o ubicación— sí falla como error de dominio, antes de tocar el puerto. `lotId` y `locationId`
ausentes o `null` son la existencia **sin** lote y **sin ubicar**, la misma identidad, no una
consulta distinta.

**El listado declara su orden y pagina de las dos formas.** `list` devuelve una página por
`limit`/`offset` y `listAfter` la misma página desde el cursor: las dos, una por lote y ubicación, la
que no tiene lote y la que no está ubicada incluidas, en el orden del puerto —almacén, después lote
con los nulos primero, después ubicación con los nulos primero—. El orden es lo que hace que las dos
den el mismo recorrido: concatenar las páginas por `offset` y caminar con el cursor componen la misma
secuencia que leer el artículo de una vez, y el contrato lo exige con un caso. Las dos existen porque
no prometen lo mismo: con `offset` una fila insertada antes del punto repetiría o saltearía una fila,
y con cursor no; un solo método con la entrada unida escondería esa diferencia. `warehouseId` y
`locationId` acotan cada uno por su lado y los dos juntos acotan más, y sin ninguno recorre todos los
almacenes del artículo; el cursor continúa dentro de lo acotado, con el mismo orden. Una página vacía
es el final en las dos, un `offset` más allá del final también, y un cursor que no existe falla en vez
de responderla.

**El total sale del listado.** `total` suma las cantidades de las existencias que devuelven las dos
lecturas del artículo, caminando con el cursor y sin camino de consulta propio: el total de un
artículo, un almacén o una ubicación sin existencias es `0`, y no puede decir algo distinto que el
listado porque son las mismas existencias, en el mismo orden. Camina con el cursor y no con `offset`
porque quien suma lee el artículo entero: con `offset` cada viaje recorrería desde la primera fila
para descartar lo ya sumado. La página de ese recorrido es la del flujo y no la de un listado: quien
suma necesita el artículo entero, y pedirlo de a cien sería un viaje por cada cien existencias.

**Los tres niveles de un par.** `StockQueries.levels` responde un `StockLevels`
—`{ physical, reserved, available }`, los tres `Quantity`— de un par artículo + almacén con **una
lectura por puerto**: `findByPairs` para lo físico y `findActiveFor` para lo reservado, las dos con el
mismo par. No abre transacción porque es una lectura. La física suma **todas** las existencias del
par —todos los lotes y todas las ubicaciones— y la reservada suma **todas** las reservas activas del
par, de cualquier referencia.

**Lo reservado se suma por par, no por lote ni por ubicación.** Una reserva que nombra un lote o una
ubicación guarda ese dato, pero cuenta contra el par entero: mientras esté activa bloquea la
disponible de todo el almacén y no solo la de ese lote. Es la consecuencia de que la reserva sea del
par —cuál se toma es decisión del consumo—, así que `available` no se puede repartir por lote a
partir de este número: para eso hace falta una reserva que elija lote, y hoy no existe.

**La disponible se deriva, nunca se guarda.** `available` es `physical − reserved` recortado en
cero, porque una cantidad negativa no existe y un par sobre-reservado no ofrece nada: responde `0` y
sigue mostrando lo reservado tal como está guardado. El recorte es solo de la vista —la comprobación
de una reserva nueva usa la resta cruda, así que ese par rechaza cualquier alta hasta que se libere o
se consuma algo (§Reservas)—. Un par sin existencias responde `0` en los tres niveles, y una reserva
liberada, consumida o vencida no cuenta como reservada.

### Disponible: la pregunta exacta y la del par

`AvailabilityQueries` recibe los dos puertos en su constructor —ninguna de sus preguntas se contesta
con uno solo— y responde `StockLevels` en las dos granularidades. Es una lectura, no una transacción:
la foto de las existencias y la de las reservas pueden no coincidir.

| Operación | Pide | Resultado |
| --- | --- | --- |
| `exact({ articleId, warehouseId, lotId?, locationId? })` | `findMany` con esa clave y `findActiveFor` con el par: una lectura por puerto | La disponible de **una existencia**: lo físico de ese lote en esa ubicación menos lo comprometido contra ella. Una clave sin fila de existencia responde física `0` con lo comprometido tal cual. |
| `byPair({ articleId, warehouseId })` | `findByPairs` y `findActiveFor`, las dos con el par | La disponible del **par**: todas sus existencias menos todas sus reservas, cruzando lotes y ubicaciones. Es la pregunta de quien solo conoce el almacén. |
| `LotAvailabilityQueries.byPair({ articleId, warehouseId })` | `findByPairs`, `findActiveFor` y `firstEntryOrder`: una lectura de cada uno | Lo mismo que la anterior **y** su reparto por lote: los tres niveles del par más `lots`, una entrada por lote —o sin lote— con sus tres niveles, asignada por FIFO (§Reparto por lote). |

**Una reserva sin lote o sin ubicación es «cualquiera» y no se imputa a una existencia concreta.**
`exact` se queda solo con las reservas que nombran lote **y** ubicación iguales a la clave; una que
deja un lado en `null` compromete el par y aparece únicamente en `byPair`. Imputarla a una fila sería
inventar el lote que nadie eligió: repartir lo reservado entre lotes es del consumo, no de la lectura.

**Una sola lectura de reservas por pregunta.** La exacta no tiene una lectura por clave: pide las del
par y filtra en memoria, así que la misma pregunta no cuesta un segundo viaje.

**El vencimiento lo manda el estado.** Por defecto solo descuenta lo `active`; con
`{ includeExpired: true }` descuenta también lo `expired`, que sigue apartando mercadería hasta que
alguien la libere. La bandera es la del puerto —`findActiveFor(pairs, options)`— y el instante nunca
viaja en el pedido: el dominio no lee reloj y quien barre las vencidas ya movió el estado con
`withStatus('expired')`.

**Lo comprometido se informa tal cual y la disponible se recorta.** Si las reservas superan a la
existencia, `reserved` aparece con su número y `available` en `0`, nunca negativo.

### Reparto por lote: la asignación FIFO

`LotAvailabilityQueries` responde lo mismo que `AvailabilityQueries.byPair` y además **el reparto por
lote** de esas cifras, que es la pregunta de quien solo conoce el almacén: «si solo se da almacén
descuenta por FIFO». Recibe un **tercer** puerto —`LotArrivalReader`, el orden de ingreso— y por eso
es una clase aparte: `AvailabilityQueries` sigue recibiendo dos y sus llamadores no cambian.

| Operación | Pide | Resultado |
| --- | --- | --- |
| `byPair({ articleId, warehouseId })` | `findByPairs`, `findActiveFor` y `firstEntryOrder`, una lectura de cada uno | `LotStockLevels`: `physical`, `reserved` y `available` del par —los mismos números que `AvailabilityQueries.byPair`— más `lots`, una entrada por identidad, `{ lotId, physical, reserved, available }`, en el orden de ingreso. |

**El orden de ingreso lo da el historial.** `LotArrivalReader.firstEntryOrder(keys)` responde el
número de secuencia del **primer ingreso** de cada identidad —`lotIdentity(articleId, warehouseId,
lotId)`, sin la ubicación: el ingreso es del lote al almacén—, la única noción de orden que el
inventario tiene. No es la fecha del negocio: `occurredAt` puede llegar desordenada y el orden que
existió es el de registro. Un lote cuya llegada el historial no tiene va **después** de todos los que
sí aparecen —no puede probar que sea más viejo—, con el id como desempate para que dos corridas den
el mismo orden. FEFO queda afuera: necesita el vencimiento del lote, que es del catálogo.

**Una reserva que nombra lote se imputa a ese lote, cruce la ubicación que cruce.** El lote es lo que
se eligió y la ubicación no lo cambia; la física de un lote suma todas sus ubicaciones, porque el
reparto es entre lotes. Una reserva que nombra una ubicación en la que ese lote no está también se
imputa al lote.

**Lo que no nombra lote se reparte por FIFO, con el tope de lo que cada lote tiene libre.** La reserva
sin lote es «cualquiera» —la ubicación no la imputa— y lo comprometido se asigna del lote más viejo al
más nuevo tomando de cada uno su cantidad libre, `física − reservado`, y nunca la física entera: una
reserva que nombra ese lote ya lo comprometió, y con el tope viejo el lote quedaba comprometido por
encima de su física y el sobrante caía en un lote más nuevo, que es justo lo que el FIFO tiene que
evitar. Lo que no entra en ningún lote sigue contando en el total del par y se informa en la parte
**sin lote**.

**La existencia sin lote se informa aparte.** `lotId: null` es una identidad más: participa del
reparto en **su** lugar del orden y aparece con su física y lo que le tocó.

**Una entrada puede tener física `0`, y no es solo la que no tiene lote.** Aparece toda identidad con
física o con algo comprometido, así que un lote sin existencia y con una reserva que lo nombra se
informa con `physical: 0`, su comprometido tal cual y disponible `0`, porque no hay nada de dónde
descontar. La parte **sin lote** es una entrada más, no la única: ahí cae lo que el reparto FIFO no
pudo poner en ningún lote.

**Los totales no pueden divergir.** La suma de `physical` de las entradas es el `physical` del par y
la de `reserved` es su `reserved`: las dos cifras del par salen de `totalQuantity` sobre las mismas
lecturas y el disponible de `availableLevel`, así que no hay aritmética nueva que pueda decir algo
distinto. Cada entrada se recorta en cero por su lado: un lote sobre-comprometido muestra `0`
disponible y lo comprometido tal cual.

### La versión de la existencia

La existencia lleva `version`, la cuenta de escrituras que ya se le aplicaron, y no es identidad ni
cantidad: es lo que distingue «leí esta existencia» de «esta existencia sigue como la leí». `Stock`
nace en `0` —y `Stock.zero` también—, y `increase`/`decrease` devuelven la existencia con
`version + 1`, que es la versión que la fila va a tener una vez escrita. El dominio lleva la cuenta y
no compara nada: la regla la aplica el puerto.

`StockRepository.saveMany` acepta una existencia con versión `V` solo si el valor previo de su clave
—la fila guardada, **o la ausencia, que cuenta como `0`**— es exactamente `V − 1`. Cualquier otra
cosa es una escritura vieja y rechaza **el lote entero**, nunca una parte, con
`StockVersionConflictError`, que lleva la clave y las dos versiones: escribir la mitad dejaría un
movimiento aplicado a medias y un saldo que no dice que lo está. La primera escritura de una
identidad lleva `1`, que es lo que produce un movimiento sobre `Stock.zero`.

La comparación y la escritura son un solo paso del adaptador, así que entre la lectura que produjo la
versión y la escritura no hay ventana. Lo que defiende la actualización perdida son dos capas:
`lockByPairs` cierra la ventana del par —dos registros del mismo par no se pisan—, y la versión cierra
la de la identidad para quien escribe sin pedir ese bloqueo, porque una escritura que no continúa la
fila guardada se rechaza.

**La reconstrucción es una época, y así cierra al escritor viejo.** La versión es una cuenta de
escrituras y la reconstrucción la recalcula desde el historial, así que después de reconstruir un
escritor que leyó la versión `N` antes sigue teniendo `N + 1` en la mano, y ese número puede volver a
ser el que la reconstrucción contó si la historia es la misma. La ventana exclusiva **no** alcanza:
frena escritores concurrentes, no a un lector que leyó antes y escribe después. Lo que lo cierra es la
época del adaptador: antes de borrar, `replaceAll` lee las versiones guardadas de la empresa en la
misma transacción y adentro de la ventana que ya pide, y escribe en cada fila
`max(calculada, guardada + 1)`. Toda fila que ya estaba guardada queda al menos uno por encima de la
que tenía, así que la escritura del lector viejo —que lleva `guardada + 1`— no continúa la fila
reconstruida y `saveMany` la rechaza con `StockVersionConflictError`; una identidad que no estaba
guardada lleva exactamente la versión calculada, porque no hay nada de donde avanzar.

`replaceAll` no compara continuidad —es la reconstrucción, que calcula el valor— pero sí lee lo
guardado para no volver a un número que un lector vivo pueda nombrar. **La versión guardada es al
menos la que el historial cuenta**, y por encima de la que tenía la fila: un stock con `N` movimientos
lleva al menos `N`, y después de cada reconstrucción queda estrictamente por encima de lo que estaba
guardado antes. Quien tenga una existencia en la mano después de una reconstrucción tiene que
releerla.

### Reconstruir la existencia desde el historial

`StockRebuild.run(deps, { pageSize? })` recalcula las existencias desde cero aplicando el historial
entero. La existencia es la proyección del historial, y esto es esa frase tomada en serio: sirve
para auditar después de una deriva y para recuperar un inventario cuyo estado guardado ya no se cree.

```ts
import { StockRebuild } from '@pazos-dev/inventory-core';

const { movements, stocks } = await StockRebuild.run(
  { movements: history, stocks: repository, unitOfWork },
  { pageSize: 50 },
);
```

**Es una operación de mantenimiento, no un comando.** No crea movimientos, no toca el almacén y no
falla porque la existencia guardada difiera de la reconstruida: la pisa y devuelve la que el historial
produce. Correrla dos veces devuelve la misma proyección —las mismas existencias y las mismas
cantidades—; la **versión** avanza en cada corrida, porque cada reconstrucción es una época
(§La versión de la existencia).

| Paso | Qué hace |
| --- | --- |
| 1 | Normaliza un `pageSize` explícito con `PaginationRules` —entero entre 1 y 100— y usa **1000 por defecto**; un valor que no puede ser una página falla con `InvalidPageLimitError` antes de leer nada. |
| 2 | Abre `unitOfWork.run(work, { isolation: 'snapshot', exclusive: true })` y **adentro** pide páginas de `movements.listAfter(cursor, pageSize)` —la primera con `cursor = null` y las siguientes con el id del último movimiento aplicado— hasta que una vuelve incompleta. |
| 3 | Aplica cada efecto con `MovementRules.applyTo` sobre la existencia de esa clave —artículo + almacén + lote + ubicación—, arrancando de `Stock.zero` cuando la clave todavía no apareció. Quién suma y quién resta lo sigue diciendo el dominio, no la reconstrucción, y no pregunta por las ubicaciones: el historial ya las lleva. La **versión** sale del mismo recorrido: cada efecto la incrementa, así que la reconstrucción cuenta `N` para una existencia con `N` movimientos, el mismo número al que llega el camino vivo. |
| 4 | En la misma transacción reemplaza todo con `stocks.replaceAll(stocks)` —un solo viaje—: lo que el historial no produce deja de existir, historial vacío incluido. |

**Reconstruir cuenta la versión desde el historial, y `replaceAll` la escribe al menos así**: el core
contó `N` y el adaptador escribe `max(N, guardada + 1)`, así que la fila queda en `N` o más adelante,
nunca en un número que un lector vivo pueda continuar (§La versión de la existencia). Esa es la
época, y es del adaptador: el core no lee la versión guardada, y la reconstrucción sigue produciendo
la que el historial cuenta. Quien tenía una existencia en la mano antes de reconstruir no la puede
escribir: su versión no continúa la fila reconstruida y tiene que releerla.

**La página del flujo no es la de un listado.** El tope de 100 existe para que una pantalla no pida
la tabla entera; acá el que pagina es la reconstrucción leyendo la historia completa, así que la
página por defecto es de 1000 y el cursor es el último movimiento aplicado, no un desplazamiento. En
el bench de esta máquina, un millón de movimientos pasa de **10 001 viajes y ~956 s a 1 001 viajes y
~87 s**, y el tiempo deja de crecer en superlineal: 200 000 movimientos tardan ~16 s y un millón ~87 s,
cinco veces más historia por unas cinco veces más tiempo. Quien necesita otra página la pide con
`{ pageSize }`, que sigue validándose con la regla de los listados. La medición está en el README de
`bench/`.

**Leer adentro de la transacción no es un detalle.** Si el historial se leyera afuera y se escribiera
después, un movimiento registrado en el medio quedaría fuera de la reconstrucción y el guardado
viejo lo pisaría. Por eso la reconstrucción no pide solo atomicidad: abre la unidad de trabajo con
`{ isolation: 'snapshot', exclusive: true }`. El adaptador debe dar ese aislamiento durante todo el
`run` —snapshot de lectura (`REPEATABLE READ`/`SERIALIZABLE`) o bloqueo del historial—; bajo
`READ COMMITTED` las páginas se leen en instantes distintos y componen una historia que nunca existió.

**El instante fijo no alcanza, y por eso la ventana es exclusiva.** Que la lectura sea de un solo
instante no impide que otro commitee mientras se reescribe: ese movimiento queda en el historial y no
en la proyección que se escribe, y la proyección deja de ser la proyección de ese historial. Con
`exclusive`, el adaptador bloquea antes de la primera lectura, así que espera a lo que estaba en vuelo
y deja afuera a lo que venga después. El costo es el que se espera de una operación de mantenimiento:
mientras dura, nadie escribe.

**Depende del orden del puerto.** `MovementReader.listAfter` entrega lo que sigue al cursor en el
mismo **orden de registro** que promete `list`, así que aplicar las páginas una tras otra es lo mismo
que aplicar la historia completa, y el orden es parte del contrato con sus casos en la suite del
puerto. Ordenar por `occurredAt` no sirve: dos hechos pueden compartir la fecha del negocio, y
reproducir la salida antes que la entrada que la hizo posible declararía corrupto un inventario
válido.

**Ese orden lo guarda el adaptador, no la fecha.** El orden de registro solo existe si el adaptador lo
persiste: la tabla del historial lleva una **secuencia de registro monótona** —una columna que solo
crece en cada `insert`, como `serial`, `identity` o un contador propio del adaptador— y `list` ordena
por ella, con el id del movimiento como desempate si hiciera falta. `occurredAt` no puede ocupar ese
lugar: es dato del hecho —cuándo ocurrió— y dos hechos pueden compartirlo, así que ordenar por fecha no
reproduce la historia. Un adaptador que no persiste esa secuencia no puede cumplir el contrato, y el
caso del orden de la suite lo deja a la vista.

**Un historial incoherente no se tapa.** Si un movimiento saca más de lo que el historial acumuló
hasta ahí —datos corruptos, no un saldo negativo válido—, falla con `InconsistentStockHistoryError` y
no escribe nada; el error lleva el `movementId` del movimiento que rompió la historia y conserva como
`cause` el `InsufficientStockError` del dominio.

**Dos operaciones, no una.** Con la empresa como alcance, reconstruir es una cosa por empresa y otra
—de mantenimiento— por la base entera. El caso de uso no cambió: `StockRebuild.run` no recibe ninguna
empresa, porque el alcance ya lo llevan los puertos que se le inyectan.

- **Por empresa**, que es la reconstrucción de siempre: `StockRebuild.run` con el alcance de la
  instancia solo alcanza las filas de esa empresa, y su ventana exclusiva es la de esa empresa —un
  bloqueo de asesoramiento que la reconstrucción toma en exclusivo y que todo lo que escribe el
  historial o la proyección toma en compartido—, así que no frena a las demás, que no tienen nada que
  ver con esta reconstrucción. En una base de una sola empresa es exactamente la operación de antes.
- **Global de sistema**, que enumera las empresas que hay y reconstruye cada una con su alcance, con el
  mismo `StockRebuild.run` y en su propia transacción. No hay atomicidad entre empresas y no hace
  falta: ninguno de los invariantes del inventario cruza dos, y la reconstrucción de cada una es
  consistente por sí misma. Una empresa que falla deja reconstruidas las anteriores y sin tocar las
  siguientes, y quien llamó se entera por el rechazo. La enumeración la hace una conexión que no está
  sujeta a las políticas de la base —en PostgreSQL, la dueña de las tablas o un rol con `bypassrls`—, y
  esa operación no está en el core: es del adaptador, que además rechaza pedirla desde una instancia
  acotada a una empresa en vez de no hacer nada en silencio (§Pendiente).

### Reservas: comandos y consultas

`ReservationCommands` crea, libera y consume reservas; `ReservationQueries` las lee. Cada caso de uso
recibe solo el puerto que necesita, así que una consulta no puede escribir.

| Operación | Firma | Peticiones | Resultado |
| --- | --- | --- | --- |
| `ReservationCommands.reserve` | `(stocks, reservations, writer, dto)` | 1 (`findByPairs`), 1 (`findActiveFor`) y 1 (`insert`) | La reserva guardada. Un DTO inválido falla como error de dominio antes de tocar un puerto, y una cantidad que no entra en la disponible falla con `InsufficientAvailableStockError` sin escribir. |
| `ReservationCommands.release` | `(reservations, writer, id)` | 1 (`findById`) y 1 (`updateStatus`) | `true` si había una reserva con ese id. Una reserva que no está activa falla con `InvalidReservationTransitionError` sin escribir. |
| `ReservationCommands.consume` | `(reservations, writer, id)` | 1 (`findById`) y 1 (`updateStatus`) | Igual que `release`, hacia `consumed`. |
| `ReservationQueries.get` | `(reader, id)` | 1 (`findById`) | La reserva o `null`. |
| `ReservationQueries.listByReference` | `(reader, reference)` | 1 (`findByReference`) | Todas las reservas de esa referencia, en cualquier estado. La referencia se recorta y un texto en blanco falla. |

**Cómo se cuenta lo ya reservado.** `reserve` construye la entidad primero —los ids, la cantidad, la
referencia y el vencimiento se validan antes de cualquier puerto— y después hace **dos lecturas, en
este orden**: una `findByPairs` con el par para sumar la **existencia física** de todos sus lotes y
ubicaciones, y una `findActiveFor` con ese mismo par para sumar lo que las **reservas activas** ya
comprometieron, de cualquier referencia. La disponible es la resta de las dos sumas y no se recorta:
si las reservas activas superan la existencia física, la disponible queda negativa y cualquier alta
falla hasta que se libere o consuma algo. La escritura ocurre recién cuando la cantidad pedida entra
en la disponible, así que un rechazo no deja nada escrito. Las dos lecturas no son una foto única:
entre una y otra puede entrar otra reserva, y cerrar esa ventana es del adaptador —índice, bloqueo o
transacción—, no del caso de uso.

### Fuera de esta capa (por ahora)

- **Alta, búsqueda y edición del artículo**: son del motor de catálogo. El inventario recibe la
  referencia ya creada y no opina sobre su código ni sobre su nombre.
- **Paginación por cursor donde falta**: los movimientos (`listAfter`), el listado de ubicaciones
  (`listByWarehouseAfter`) y las existencias por artículo (`findByArticleAfter`) ya paginan por
  keyset; los almacenes siguen con `limit`/`offset` y `MovementReader.findByArticle` también. Las
  ubicaciones y las existencias por artículo conservan además su lectura por `offset`, que es otra
  lectura y no un alias: las dos dan el mismo recorrido sobre una tabla quieta y el contrato lo exige,
  pero una fila insertada antes del punto se repite o se saltea con `offset` y no con cursor. Cambiar
  de contrato es del puerto, no del caso de uso.
- **Aplicar movimientos sobre la existencia**: ya está en `MovementCommands.register`.
- **Políticas de asignación de lote al registrar (FIFO/FEFO)**: el lote lo declara quien registra el
  movimiento. Repartir una cantidad entre lotes al escribir es otra operación y no se implementa acá;
  la lectura sí reparte, con el FIFO del disponible por lote (§Reparto por lote).
- **Existencias por ubicación**: `findByLocation` devuelve todo lo que la ubicación guarda, sin
  paginar ni prometer orden, porque solo lo usa el borrado de la ubicación para decidir si está en
  uso. Filtrar las existencias de un artículo por ubicación ya lo hace `findByArticle` con su filtro.

## Suites de contrato

Cada puerto de la capa de aplicación tiene su suite en `src/contracts`, publicada por el subcamino
`./contracts`: la suite registra los casos que el adaptador tiene que cumplir y el adaptador la corre
contra su propio motor, en su propio repo de pruebas. Va en un subcamino aparte porque importa
`node:test` y no es parte del núcleo embebible. La fábrica tiene que devolver un adaptador nuevo y
vacío por caso; los lectores de movimientos y almacenes reciben además el sembrado, que trae tres
elementos —el del movimiento acepta otra lista, que es como el caso del orden siembra su propia
historia—, el lector de existencias recibe el gancho opcional `seedStocks` para dejar escritas las
existencias que los casos leen, el lector de ubicaciones recibe `seedLocations` con el mismo sentido
—su sembrado lo arma la suite, tres ubicaciones de un almacén y una de otro— y el lector de mínimos
usa el mismo gancho —ahora con mínimos— o el
`save` del adaptador cuando también escribe. La unidad de trabajo acepta además `requests`
—**obligatorio**—, que devuelve las peticiones recibidas por `run`: con ese gancho la suite verifica
que la petición de aislamiento del llamador llega hasta el motor, y un adaptador que la descarte
falla el contrato. El catálogo de artículos recibe el sembrado en la fábrica —`createCatalog(seed)`,
con un artículo de cada política— porque el puerto solo pregunta y el catálogo es otro motor; el
directorio de ubicaciones recibe `seedLocations` con el mismo sentido que el lector de ubicaciones —dos
ubicaciones de un almacén y una de otro—, y el escritor de mínimos recibe un arnés `createHarness` que
devuelve `{ writer, reader }` sobre el mismo guardado: `save` y `remove` se comprueban leyendo por el
puerto de lectura. El lector de reservas recibe `seedReservations` con el mismo sentido que las
existencias —la suite arma su propio sembrado, con reservas de varios estados y de dos pares—, y el
escritor de reservas recibe otro `createHarness` que devuelve `{ writer, reader }` sobre el mismo
guardado: el estado que escribe `updateStatus` se comprueba leyendo por el puerto de lectura. El
lector del orden de ingreso de los lotes recibe `seedEntries` con el mismo sentido —una lista de
identidades en el orden en que entraron, que puede repetir una identidad para darle dos ingresos—.

```ts
import { warehouseWriterContract } from '@pazos-dev/inventory-core/contracts';

warehouseWriterContract({ createWriter: () => new PostgresWarehouseWriter(pool) });
```

## Comandos

```bash
pnpm typecheck   # tsc --noEmit
pnpm build       # tsc -p tsconfig.build.json -> dist/
pnpm test        # node --test sobre tests/**/*.test.mjs
```

## Estructura

| Ruta | Contenido |
| --- | --- |
| `src/domain/shared/value-objects/` | `Quantity`, la cantidad compartida, `ArticleId`, la referencia al artículo del catálogo, y `CompanyId`, la referencia a la empresa |
| `src/domain/stock/value-objects/` | `LotId`, la referencia al lote que declara quien registra el movimiento |
| `src/domain/shared/errors/` | `DomainError`, raíz de los errores de negocio |
| `src/domain/shared/rules/` | Reglas reusables: texto (recorte y no-vacío), número y fecha |
| `src/domain/<entidad>/` | Una carpeta por entidad: `dto.ts`, `rules.ts` (`XRules` estática), `errors.ts` (`XError` estática), `value-objects/`, la entidad y su `index.ts` |
| `src/application/shared/errors/` | `ApplicationError`, raíz de los errores de los casos de uso |
| `src/application/shared/pagination/` | `Page`, `PageQuery`, `PaginationRules` y `PaginationError`: contrato y techo de los listados |
| `src/application/<entidad>/` | Una carpeta por agregado, cuando tenga casos de uso: `ports.ts` (puertos y estrategias), `commands.ts` (`XCommands`), `queries.ts` (`XQueries`) y las operaciones de mantenimiento como `rebuild.ts` (`XRebuild`), más `index.ts` |
| `src/index.ts` | Superficie pública del paquete |
| `tests/domain/` | Pruebas de las reglas de cada entidad |
| `tests/application/` | Pruebas de la capa de aplicación: paginación y casos de uso |
| `tests/public-api.test.mjs` | Fija la lista de símbolos exportados |
| `scripts/run-tests.mjs` | Descubre y ejecuta las pruebas |

## Pendiente

- Listado paginado de existencias: la consulta por par devuelve lo que hay, sin paginar ni prometer
  orden.
- Idempotencia entre procesos: el core decide la repetición adentro de la transacción, pero el índice
  único sobre el id del movimiento y la traducción del conflicto son del adaptador.
- Reconstrucción global: enumerar las empresas y reconstruir cada una no es un caso de uso del core
  —ningún invariante cruza dos empresas—, así que vive en el adaptador, junto con la conexión de
  mantenimiento que hace falta para enumerarlas. Otro motor resuelve esa enumeración a su manera.
- Actualización perdida entre movimientos distintos sobre la misma existencia: **defendida** por dos
  capas. `stocks.lockByPairs(pairs)` cierra la ventana entre la lectura y la escritura del mismo par
  —lo pide el core adentro de la transacción y después de insertar el hecho, y quien lo cumple es el
  adaptador o el pedido se rechaza—, y la versión de la existencia cierra la escritura vieja sobre
  una identidad: `saveMany` compara la versión que trae cada existencia con la guardada, acepta solo
  la que la continúa y rechaza el lote entero con `StockVersionConflictError` (§La versión de la
  existencia). Queda una cosa que **no** defiende: la escritura que no pasa por `StockRepository` —un
  `UPDATE` directo sobre la tabla, o un consumidor que guarde cantidades por su cuenta, no compara
  versiones, y el bloqueo por par solo frena a quien lo pide—. La escritura que sale de una lectura
  anterior a una reconstrucción sí queda defendida: la reconstrucción es una época y deja la fila en un
  número que esa escritura no puede continuar.
- Extensión `packages/postgres` (`@pazos-dev/inventory-postgres`).
