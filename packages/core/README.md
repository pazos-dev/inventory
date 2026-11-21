# @pazos-dev/inventory-core

Núcleo de inventario embebible. El dominio vive acá, sin dependencias de transporte, ORM ni base
de datos; las extensiones (por ejemplo PostgreSQL) son paquetes hermanos que implementan sus puertos.

## Modelo de dominio

Las entidades son **objetos (clases)**: validan en el constructor y se congelan al nacer, así que
una instancia que existe es una instancia válida. Cada entidad tiene su carpeta con `dto`, `rules`,
`errors`, `value-objects` e `index`.

| Entidad | Estado | Reglas |
| --- | --- | --- |
| `Article` | Implementada | Identidad, SKU (normalizado a mayúsculas), nombre y unidad de medida (normalizada a minúsculas), todos obligatorios. Igualdad por identidad. |
| `Warehouse` | Implementada | Identidad y nombre obligatorios. El nombre se recorta y conserva su grafía; no se exige unicidad. Igualdad por identidad. |
| `Movement` | Implementada | Identidad propia, artículo, **origen**, **destino**, cantidad positiva y `occurredAt`. La clase no se declara: **la deduce el core** — solo destino = `inbound`, solo origen = `outbound`, ambos = `transfer`. Sin ningún almacén no es un movimiento, y un traslado al mismo almacén se rechaza. Igualdad por identidad. |
| `Stock` | Implementada | Identidad = par artículo + almacén; la cantidad no la define. Cantidad como `Quantity` (entero no negativo), operaciones `increase`/`decrease` que devuelven una existencia nueva, y nunca queda negativa: sacar de más es `InsufficientStockError`. |

Los nombres van en inglés, igual que en el resto del ecosistema: `Article` = artículo,
`Warehouse` = almacén, `Movement` = movimiento, `Stock` = existencia.

### Jerarquía de errores

Cada entidad expone **una sola clase de error** con constructores nombrados: un import por entidad,
y `error.name` conserva el caso concreto.

```
DomainError                    shared/errors — atrapa cualquier error de negocio
├── QuantityError              → InvalidQuantityError
├── ArticleError               → InvalidArticleIdError, InvalidArticleSkuError,
│                                InvalidArticleNameError, InvalidArticleUnitOfMeasureError
├── WarehouseError             → InvalidWarehouseIdError, InvalidWarehouseNameError
├── MovementError              → InvalidMovementIdError, InvalidMovementQuantityError,
│                                InvalidMovementOccurredAtError, InvalidMovementWarehousesError,
│                                InvalidMovementSelfTransferError
└── StockError                 → InsufficientStockError
```

```ts
import { ArticleError } from '@pazos-dev/inventory-core';

try {
  new Article(dto);
} catch (error) {
  if (error instanceof ArticleError) {
    error.name;    // 'InvalidArticleSkuError'
    error.message; // 'sku must be a non-empty string'
  }
}
```

Un adaptador atrapa `ArticleError` y responde "artículo inválido"; el host atrapa `DomainError` y
no necesita conocer el catálogo.

Las **reglas** siguen la misma idea: `ArticleRules`, `WarehouseRules`, `MovementRules`, `StockRules`
y las compartidas `TextRules`, `NumberRules`, `DateRules` son clases con métodos estáticos. Un solo
import por archivo en vez de seis funciones sueltas.

El principio de las entidades es **asignar, no decidir**: el constructor tiene cero `if` y el
método del agregado delega la decisión en su regla.

```ts
// Article
this.name = ArticleRules.name(dto.name);

// Stock
decrease(quantity: Quantity): Stock {
  return this.next(StockRules.quantityAfterDecrease(this.quantity, quantity));
}
```

La regla valida y falla con el error tipado de su agregado; la entidad nunca pregunta primero para
después actuar.

### Decisiones tomadas

- **Objetos de valor con igualdad propia** (`ArticleId`, `Sku`, `UnitOfMeasure`): comparan por
  valor y se congelan al construirse, en vez de viajar como texto suelto.
- **Normalización en el borde**: el SKU sube a mayúsculas y la unidad baja a minúsculas, para que
  dos cargas del mismo código no creen dos artículos distintos.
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

## Comandos

```bash
pnpm typecheck   # tsc --noEmit
pnpm build       # tsc -p tsconfig.build.json -> dist/
pnpm test        # node --test sobre tests/**/*.test.mjs
```

## Estructura

| Ruta | Contenido |
| --- | --- |
| `src/domain/shared/value-objects/` | `Quantity`, la cantidad compartida por los agregados |
| `src/domain/shared/errors/` | `DomainError`, raíz de los errores de negocio |
| `src/domain/shared/rules/` | Reglas reusables: texto (recorte y no-vacío), número y fecha |
| `src/domain/<entidad>/` | Una carpeta por entidad: `dto.ts`, `rules.ts` (`XRules` estática), `errors.ts` (`XError` estática), `value-objects/`, la entidad y su `index.ts` |
| `src/index.ts` | Superficie pública del paquete |
| `tests/domain/` | Pruebas de las reglas de cada entidad |
| `tests/public-api.test.mjs` | Fija la lista de símbolos exportados |
| `scripts/run-tests.mjs` | Descubre y ejecuta las pruebas |

## Pendiente

- **Nadie aplica todavía los movimientos sobre la existencia**: `Movement` y `Stock` existen y no se
  conocen. Unir eso (aplicar un movimiento al stock, reconstruir la existencia desde el historial)
  es trabajo de la capa de aplicación, no de las entidades.
- Casos de uso y puertos: alta de artículos, registro de movimientos, consulta de existencias.
- Extensión `packages/postgres` (`@pazos-dev/inventory-postgres`).
