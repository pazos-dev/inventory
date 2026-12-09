create table stock (
  article_id   text not null,
  warehouse_id text not null references warehouse (id) on delete restrict,
  lot_id       text,
  location_id  text references location (id) on delete restrict,
  quantity     integer not null check (quantity >= 0),
  -- `nulls not distinct` es la razon de existir de este indice: sin el, dos filas con lote nulo no
  -- colisionan y la idempotencia de la existencia se rompe para los articulos sin lote.
  unique nulls not distinct (article_id, warehouse_id, lot_id, location_id)
);

-- `findMany`, `findByPairs` y `findByArticle` empiezan por articulo (y almacen), que son las dos
-- primeras columnas del unico de arriba; el almacen solo, en cambio, no esta indexado, y
-- `existsInWarehouse` pregunta exactamente eso. Es tambien el lado del `delete from warehouse`.
create index stock_warehouse on stock (warehouse_id);

-- `findByLocation` filtra por ubicacion, y la ubicacion puede faltar: el parcial deja afuera las
-- filas sin ubicar en vez de indexar un nulo que nadie pregunta.
create index stock_location on stock (location_id) where location_id is not null;
