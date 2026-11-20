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
| `Movement` | Pendiente | — |
| `Stock` | Implementada | Identidad = par artículo + almacén; la cantidad no la define. Cantidad como `Quantity` (entero no negativo), operaciones `increase`/`decrease` que devuelven una existencia nueva, y nunca queda negativa: sacar de más es `InsufficientStockError`. |

Los nombres van en inglés, igual que en el resto del ecosistema: `Article` = artículo,
`Warehouse` = almacén, `Movement` = movimiento, `Stock` = existencia.

### Jerarquía de errores

```
DomainError                    shared/errors — atrapa cualquier error de negocio
├── QuantityError              shared/errors — la cantidad misma no es válida
│   └── InvalidQuantityError
├── ArticleError               article/errors — atrapa cualquier error del agregado
│   ├── InvalidArticleIdError
│   ├── InvalidArticleSkuError
│   ├── InvalidArticleNameError
│   └── InvalidArticleUnitOfMeasureError
├── WarehouseError             warehouse/errors — atrapa cualquier error del agregado
│   ├── InvalidWarehouseIdError
│   └── InvalidWarehouseNameError
└── StockError                 stock/errors — atrapa cualquier error del agregado
    ├── InvalidStockTimestampError
    └── InsufficientStockError
```

Un adaptador atrapa `ArticleError` y responde "artículo inválido"; el host atrapa `DomainError` y
no necesita conocer el catálogo. `error.name` es siempre el nombre de la clase concreta.

### Decisiones tomadas

- **Objetos de valor con igualdad propia** (`ArticleId`, `Sku`, `UnitOfMeasure`): comparan por
  valor y se congelan al construirse, en vez de viajar como texto suelto.
- **Normalización en el borde**: el SKU sube a mayúsculas y la unidad baja a minúsculas, para que
  dos cargas del mismo código no creen dos artículos distintos.
- **El DTO lleva primitivos**, la entidad valida y convierte. La validación no se puede saltear.
- **Errores tipados por entidad**, nunca `null`, `undefined` silencioso ni excepciones genéricas.
- **`Quantity` es compartida**: la usan `Stock` y `Movement` porque un número que no puede ser una
  cantidad no es un problema de stock ni de movimiento, es un problema de la cantidad misma.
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
| `src/domain/shared/rules/` | Reglas reusables: texto (recorte y no-vacío) y número |
| `src/domain/<entidad>/` | Una carpeta por entidad: `dto.ts`, `rules.ts`, `errors.ts`, `value-objects/`, la entidad y su `index.ts` |
| `src/index.ts` | Superficie pública del paquete |
| `tests/domain/` | Pruebas de las reglas de cada entidad |
| `tests/public-api.test.mjs` | Fija la lista de símbolos exportados |
| `scripts/run-tests.mjs` | Descubre y ejecuta las pruebas |

## Pendiente

- `Movement`, con el mismo patrón de carpetas. Es la que falta para reconstruir el stock desde el
  historial: hoy `Stock` sabe sumar y restar, pero nadie le aplica todavía los movimientos.
- Casos de uso y puertos: alta de artículos, registro de movimientos, consulta de existencias.
- Extensión `packages/postgres` (`@pazos-dev/inventory-postgres`).
