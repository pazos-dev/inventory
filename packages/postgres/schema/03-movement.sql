create table movement (
  id                       text primary key,
  article_id               text not null,
  reason                   text not null check (reason in ('purchase', 'return', 'sale', 'repair', 'writeOff', 'adjustment')),
  reference                text,
  origin_warehouse_id      text references warehouse (id) on delete restrict,
  origin_lot_id            text,
  origin_location_id       text references location (id) on delete restrict,
  destination_warehouse_id text references warehouse (id) on delete restrict,
  destination_lot_id       text,
  destination_location_id  text references location (id) on delete restrict,
  quantity                 integer not null check (quantity > 0),
  occurred_at              timestamptz not null,
  check (origin_warehouse_id is not null or destination_warehouse_id is not null),
  -- Orden en que los hechos se aceptaron. `MovementReader.list` promete ese orden, no `occurred_at`,
  -- y la reconstruccion de existencias depende de el.
  recorded_seq             bigserial not null unique
);

-- `findByArticle` filtra por articulo y pagina en orden de registro: la secuencia adentro del indice
-- deja el `order by` resuelto por el mismo recorrido.
create index movement_article on movement (article_id, recorded_seq);

-- `findByReference` filtra por referencia. Se probo `(reference, recorded_seq)` para que el `order by
-- recorded_seq` saliera del mismo recorrido del indice y el planner lo ignoro igual: sobre miles de
-- movimientos por referencia prefiere el bitmap scan y ordenar despues, asi que la segunda columna
-- solo engordaba el indice.
create index movement_reference on movement (reference);

-- Lado referenciante de las claves foraneas: sin estos, un `delete from warehouse` o
-- `from location` recorre el historial entero para saber si todavia puede.
create index movement_origin_warehouse on movement (origin_warehouse_id);
create index movement_destination_warehouse on movement (destination_warehouse_id);
create index movement_origin_location on movement (origin_location_id);
create index movement_destination_location on movement (destination_location_id);
