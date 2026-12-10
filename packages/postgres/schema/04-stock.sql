create table stock (
  company_id   text not null,
  article_id   text not null,
  warehouse_id text not null,
  lot_id       text,
  location_id  text,
  quantity     integer not null check (quantity >= 0),
  -- `nulls not distinct` es la razon de existir de este indice: sin el, dos filas con lote nulo no
  -- colisionan y la idempotencia de la existencia se rompe para los articulos sin lote. La empresa va
  -- adelante porque la identidad de una existencia empieza por el almacen, y el almacen es de una.
  unique nulls not distinct (company_id, article_id, warehouse_id, lot_id, location_id),
  foreign key (company_id, warehouse_id) references warehouse (company_id, id) on delete restrict,
  foreign key (company_id, location_id) references location (company_id, id) on delete restrict
);

-- `findMany`, `findByPairs` y `findByArticle` empiezan por articulo (y almacen), que estan en el unico
-- de arriba despues de la empresa; el almacen solo, en cambio, no esta indexado, y
-- `existsInWarehouse` pregunta exactamente eso. Es tambien el lado del `delete from warehouse`.
create index stock_warehouse on stock (company_id, warehouse_id);

-- `findByLocation` filtra por ubicacion, y la ubicacion puede faltar: el parcial deja afuera las
-- filas sin ubicar en vez de indexar un nulo que nadie pregunta.
create index stock_location on stock (company_id, location_id) where location_id is not null;
