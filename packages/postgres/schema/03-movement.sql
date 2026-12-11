create table movement (
  company_id               text not null,
  id                       text not null,
  article_id               text not null,
  reason                   text not null check (reason in ('purchase', 'return', 'sale', 'repair', 'writeOff', 'adjustment')),
  reference                text,
  origin_warehouse_id      text,
  origin_lot_id            text,
  origin_location_id       text,
  destination_warehouse_id text,
  destination_lot_id       text,
  destination_location_id  text,
  quantity                 integer not null check (quantity > 0),
  occurred_at              timestamptz not null,
  -- Orden en que los hechos se aceptaron. `MovementReader.list` promete ese orden, no `occurred_at`,
  -- y la reconstruccion de existencias depende de el. La secuencia es de la base entera y no de una
  -- empresa: ordenar entre empresas no hace falta, pero un numero unico tampoco estorba.
  recorded_seq             bigserial not null unique,
  primary key (company_id, id),
  check (origin_warehouse_id is not null or destination_warehouse_id is not null),
  -- Las dos claves foraneas del almacen comparten la misma columna `company_id`. Con `MATCH SIMPLE`
  -- un nulo salta su control, que es exactamente una entrada sin origen o una salida sin destino.
  -- Y como las dos apuntan a esa unica columna, un hecho cuyo origen sea de una empresa y su destino
  -- de otra no puede existir: una de las dos no encuentra su fila. Cruzar empresas deja de ser una
  -- regla de la aplicacion para ser una forma que la tabla no admite.
  foreign key (company_id, origin_warehouse_id) references warehouse (company_id, id) on delete restrict,
  foreign key (company_id, destination_warehouse_id) references warehouse (company_id, id) on delete restrict,
  foreign key (company_id, origin_location_id) references location (company_id, id) on delete restrict,
  foreign key (company_id, destination_location_id) references location (company_id, id) on delete restrict
);

-- `findByArticle` filtra por articulo y pagina en orden de registro: la secuencia adentro del indice
-- deja el `order by` resuelto por el mismo recorrido, y la empresa adelante lo deja acotado a una.
create index movement_article on movement (company_id, article_id, recorded_seq);

-- El historial de una empresa en orden de registro, que es como lo recorren `list` y `listAfter`: la
-- secuencia sola es un unico global, asi que sin este indice cada pagina se pasea por los movimientos
-- de todas las empresas y descarta los ajenos. Medido con 200.000 de una y 2.000 de otra: 84 ms y 3.020
-- buffers por pagina contra 0,2 ms y 2 buffers.
create index movement_company_recorded on movement (company_id, recorded_seq);

-- `findByReference` filtra por referencia, que es opaca y de la empresa que la emitio.
create index movement_reference on movement (company_id, reference);

-- `PgLotArrivalReader.firstEntryOrder` pregunta el primer ingreso de una identidad: el
-- `min(recorded_seq)` de un articulo en un almacen para un lote. Este indice lleva las igualdades de
-- esa busqueda —empresa, articulo, almacen y lote— y deja `recorded_seq` al final, asi el primer
-- ingreso de cada identidad es la primera entrada de su tramo y el agregado no necesita ordenar. El
-- lote nulo, que es la existencia sin lote, es un valor mas del indice.
create index movement_lot_arrival on movement (
  company_id,
  article_id,
  destination_warehouse_id,
  destination_lot_id,
  recorded_seq
);

-- Lado referenciante de las claves foraneas: sin estos, un `delete from warehouse` o
-- `from location` recorre el historial entero para saber si todavia puede.
create index movement_origin_warehouse on movement (company_id, origin_warehouse_id);
create index movement_destination_warehouse on movement (company_id, destination_warehouse_id);
create index movement_origin_location on movement (company_id, origin_location_id);
create index movement_destination_location on movement (company_id, destination_location_id);
