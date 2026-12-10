create table stock (
  company_id   text not null,
  article_id   text not null,
  warehouse_id text not null,
  lot_id       text,
  location_id  text,
  quantity     integer not null check (quantity >= 0),
  -- La version es la cuenta de escrituras que la existencia lleva: `saveMany` la compara con la
  -- guardada y rechaza la que no continua. La ausencia de fila cuenta como cero, asi que la primera
  -- escritura guarda uno; el default es la version de una fila que nadie movio por ese camino.
  version      integer not null default 0 check (version >= 0),
  -- `nulls not distinct` es la razon de existir de este indice: sin el, dos filas con lote nulo no
  -- colisionan y la idempotencia de la existencia se rompe para los articulos sin lote. La empresa va
  -- adelante porque la identidad de una existencia empieza por el almacen, y el almacen es de una.
  unique nulls not distinct (company_id, article_id, warehouse_id, lot_id, location_id),
  foreign key (company_id, warehouse_id) references warehouse (company_id, id) on delete restrict,
  foreign key (company_id, location_id) references location (company_id, id) on delete restrict
);

-- `findMany` y `findByPairs` empiezan por articulo (y almacen), que estan en el unico de arriba
-- despues de la empresa; el almacen solo, en cambio, no esta indexado, y `existsInWarehouse` pregunta
-- exactamente eso. Es tambien el lado del `delete from warehouse`.
create index stock_warehouse on stock (company_id, warehouse_id);

-- Las dos lecturas por articulo ordenan por almacen, lote y ubicacion con los nulos primero, y el
-- unico de arriba no sirve para eso: ordena con los nulos al final y su lote y su ubicacion son
-- columnas, no `coalesce`. Este indice lleva las tres expresiones del orden, asi que la lectura de
-- cursor compara contra ellas como rango del indice y la de `offset` recorre el tramo y paga el salto. Con la empresa, el articulo y el almacen adelante el filtro y el orden
-- quedan resueltos, y `(warehouse_id, coalesce(lot_id, ''), coalesce(location_id, '')) > (...)` es el
-- arranque de un rango del indice —los tres terminos son estas tres ultimas columnas—, asi que la
-- pagina cuesta lo mismo al principio que al final en vez de recorrer el articulo entero en cada
-- viaje. El sentinelo es el texto vacio porque ningun id legal lo es: `LotId` y `LocationId` recortan
-- y rechazan el texto en blanco.
create index stock_article_keyset on stock (
  company_id,
  article_id,
  warehouse_id,
  coalesce(lot_id, ''),
  coalesce(location_id, '')
);

-- `findByLocation` filtra por ubicacion, y la ubicacion puede faltar: el parcial deja afuera las
-- filas sin ubicar en vez de indexar un nulo que nadie pregunta.
create index stock_location on stock (company_id, location_id) where location_id is not null;
