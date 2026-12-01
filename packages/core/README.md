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
| `Movement` | Implementada | Identidad propia, artículo, **origen**, **destino**, cantidad positiva y `occurredAt`. La clase no se declara: **la deduce el core** — solo destino = `inbound`, solo origen = `outbound`, ambos = `transfer`. Sin ningún almacén no es un movimiento, y un traslado al mismo almacén se rechaza. Igualdad por identidad. |
| `Stock` | Implementada | Identidad = par artículo + almacén; la cantidad no la define. Cantidad como `Quantity` (entero no negativo), operaciones `increase`/`decrease` que devuelven una existencia nueva, y nunca queda negativa: sacar de más es `InsufficientStockError`. |

Los nombres van en inglés, igual que en el resto del ecosistema: `Warehouse` = almacén,
`Movement` = movimiento, `Stock` = existencia.

### Dónde termina el inventario

El **artículo pertenece al motor de catálogo**, que es otro paquete: define su identidad, su SKU, su
nombre y su unidad de medida, y es el único que puede asignar un código o garantizar que sea único.
El inventario no crea artículos ni propone SKU: guarda una **referencia** (`ArticleId`, un texto
recortado y no vacío) y los hechos de existencia sobre ella.

Por eso acá no hay `Article`, `Sku`, `UnitOfMeasure`, alta de artículos ni sugerencia de códigos. Un
artículo manipulado desde el inventario sería una segunda fuente de verdad sobre el mismo código, y
el historial de existencias quedaría indexado por un dato que el catálogo puede recodificar.

### Jerarquía de errores

Cada entidad expone **una sola clase de error** con constructores nombrados: un import por entidad,
y `error.name` conserva el caso concreto.

```
DomainError                    shared/errors — atrapa cualquier error de negocio
├── QuantityError              → InvalidQuantityError
├── ArticleIdError             → InvalidArticleIdError
├── WarehouseError             → InvalidWarehouseIdError, InvalidWarehouseNameError
├── MovementError              → InvalidMovementIdError, InvalidMovementQuantityError,
│                                InvalidMovementOccurredAtError, InvalidMovementWarehousesError,
│                                InvalidMovementSelfTransferError, UnknownMovementArticleError
├── StockError                 → InsufficientStockError
└── ApplicationError           casos de uso, también error de negocio
    └── PaginationError        → InvalidPageLimitError, InvalidPageOffsetError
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

- **Objetos de valor con igualdad propia** (`ArticleId`, `WarehouseId`, `MovementId`, `Quantity`):
  comparan por valor y se congelan al construirse, en vez de viajar como texto suelto.
- **Normalización en el borde**: las identidades se recortan para que dos cargas del mismo código
  se refieran al mismo objeto. La normalización del SKU (mayúsculas) y de la unidad de medida
  (minúsculas) es del catálogo, que es quien asigna esos códigos.
- **El DTO lleva primitivos**, la entidad valida y convierte. La validación no se puede saltear.
- **Errores tipados por entidad**, nunca `null`, `undefined` silencioso ni excepciones genéricas.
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

## Capa de aplicación

Un caso de uso orquesta: valida construyendo la entidad, resuelve lo que el dominio no puede saber
—preguntar al catálogo, abrir una transacción, pedir una página— y escribe por los puertos. Nunca
repite una regla del agregado.

Hoy hay un solo caso de uso: `MovementUseCases.register`. Registra un movimiento y aplica su efecto
sobre las existencias que toca. Es el único lugar del core donde el hecho del historial y la
existencia que lo refleja se escriben juntos, y por eso el único que necesita una transacción.

| Puerto | Contrato |
| --- | --- |
| `ArticleCatalog` | `exists(articleId)`. Único punto por donde el core pregunta por el artículo: el catálogo es otro proyecto, así que solo pregunta si existe. |
| `MovementRepository` | `findById(id)` y `save(movement)`. El historial se escribe una vez. |
| `StockRepository` | `find(articleId, warehouseId)` y `save(stock)`. La identidad es el par. |
| `UnitOfWork` | `run(work)`. El core pide atomicidad y el adaptador la resuelve con su motor. |

| Paso de `register` | Qué hace |
| --- | --- |
| 1 | Construye el `Movement` con el DTO. Un DTO inválido falla como error de dominio sin tocar ningún puerto. |
| 2 | `findById` fuera de la transacción: si el movimiento ya está registrado devuelve `{ status: 'alreadyRecorded', movement }` sin abrir transacción ni preguntar por el catálogo. Es el camino del reintento. |
| 3 | `articles.exists`: si el artículo no existe falla con `UnknownMovementArticleError`, antes de leer o escribir una existencia. |
| 4 | Dentro de `unitOfWork.run`: repite `findById` —la decisión que vale es la de adentro, porque una lectura de afuera puede quedar vieja—, lee (o crea en cero) las existencias de origen y destino, aplica `decrease`/`increase`, las guarda y guarda el movimiento. |

Un traslado mueve de un almacén al otro; una entrada crea la existencia si no existía; una salida
sobre cero falla con `InsufficientStockError` sin necesidad de una regla aparte. Si algo falla adentro
de `run`, no queda movimiento ni existencia escrita: por eso la transacción es un puerto y no un
detalle del adaptador.

La repetición está garantizada **dentro** del proceso, mientras la unidad de trabajo serialice sus
trabajos. Entre procesos no alcanza con leer primero: el adaptador necesita un índice único sobre el
id del movimiento y traducir el conflicto, porque dos transacciones concurrentes pueden pasar el
chequeo a la vez. La garantía entre procesos es del adaptador, no de esta lectura.

Queda además el contrato de los listados que van a usar `Warehouse` y `Stock`: `Page`, `PageQuery`,
`PaginationError` y el techo de página (`PaginationRules.MAX_LIMIT = 100`). Sin ese techo, un listado
puede pedir la tabla entera y el adaptador no tiene con qué negarse.

### Fuera de esta capa (por ahora)

- **Alta, búsqueda y edición del artículo**: son del motor de catálogo. El inventario recibe la
  referencia ya creada y no opina sobre su código ni sobre su nombre.
- **Paginación por cursor**: los listados usan `limit`/`offset`. Si el volumen lo pide, el puerto
  cambia de contrato, no el caso de uso.
- **Aplicar movimientos sobre la existencia**: ya está en `MovementUseCases.register`.
- **Reconstruir la existencia desde el historial**: hoy la existencia se escribe al aplicar cada
  movimiento; recalcularla desde cero (auditoría, recuperación) es otra operación y no existe.

## Comandos

```bash
pnpm typecheck   # tsc --noEmit
pnpm build       # tsc -p tsconfig.build.json -> dist/
pnpm test        # node --test sobre tests/**/*.test.mjs
```

## Estructura

| Ruta | Contenido |
| --- | --- |
| `src/domain/shared/value-objects/` | `Quantity`, la cantidad compartida, y `ArticleId`, la referencia al artículo del catálogo |
| `src/domain/shared/errors/` | `DomainError`, raíz de los errores de negocio |
| `src/domain/shared/rules/` | Reglas reusables: texto (recorte y no-vacío), número y fecha |
| `src/domain/<entidad>/` | Una carpeta por entidad: `dto.ts`, `rules.ts` (`XRules` estática), `errors.ts` (`XError` estática), `value-objects/`, la entidad y su `index.ts` |
| `src/application/shared/errors/` | `ApplicationError`, raíz de los errores de los casos de uso |
| `src/application/shared/pagination/` | `Page`, `PageQuery`, `PaginationRules` y `PaginationError`: contrato y techo de los listados |
| `src/application/<entidad>/` | Una carpeta por agregado, cuando tenga casos de uso: `ports.ts` (`XRepository`), `use-cases.ts` (`XUseCases` estática) y su `index.ts` |
| `src/index.ts` | Superficie pública del paquete |
| `tests/domain/` | Pruebas de las reglas de cada entidad |
| `tests/application/` | Pruebas de la capa de aplicación: paginación y casos de uso |
| `tests/public-api.test.mjs` | Fija la lista de símbolos exportados |
| `scripts/run-tests.mjs` | Descubre y ejecuta las pruebas |

## Pendiente

- **Reconstruir la existencia desde el historial**: aplicar movimientos ya funciona, pero recalcular
  una existencia desde cero (auditoría o recuperación tras una inconsistencia) todavía no.
- Casos de uso y puertos de `Warehouse` y `Stock`: alta de almacén, consulta de existencia y listados.
- Idempotencia entre procesos: el core decide la repetición adentro de la transacción, pero el índice
  único sobre el id del movimiento y la traducción del conflicto son del adaptador.
- Actualización perdida entre movimientos distintos sobre la misma existencia: `Stock` no lleva
  versión, así que dos movimientos concurrentes que tocan el mismo par leen y escriben de memoria.
  El adaptador necesita bloqueo de fila o aislamiento serializable.
- Extensión `packages/postgres` (`@pazos-dev/inventory-postgres`).
