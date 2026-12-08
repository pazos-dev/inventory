-- Esquema del adaptador Postgres del inventario.
--
-- No hay migraciones a proposito: la base no guarda nada que no se pueda reconstruir desde el
-- historial de movimientos, asi que el esquema se tira y se vuelve a crear entero.
--   psql "$DATABASE_URL" -f schema.sql
-- deja la base como nueva. Cada corrida de los contratos hace lo mismo.
--
-- Requiere Postgres 15 o superior: `UNIQUE NULLS NOT DISTINCT` de `stock` depende de eso.
--
-- `article_id` no lleva clave foranea: los articulos son de otro modulo. El lote tampoco: es un
-- identificador opaco que el inventario guarda, no un catalogo que el inventario mantenga.

drop table if exists reservation cascade;
drop table if exists stock cascade;
drop table if exists stock_minimum cascade;
drop table if exists movement cascade;
drop table if exists location cascade;
drop table if exists warehouse cascade;

create table warehouse (
  id   text primary key,
  name text not null
);

create table location (
  id           text primary key,
  warehouse_id text not null references warehouse (id) on delete restrict,
  segments     text[] not null,
  code         text not null,
  unique (warehouse_id, code)
);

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

create table stock_minimum (
  article_id   text not null,
  warehouse_id text not null references warehouse (id) on delete restrict,
  minimum      integer check (minimum > 0),
  primary key (article_id, warehouse_id)
);

create table reservation (
  id           text primary key,
  article_id   text not null,
  warehouse_id text not null references warehouse (id) on delete restrict,
  lot_id       text,
  location_id  text references location (id) on delete restrict,
  quantity     integer not null check (quantity > 0),
  status       text not null check (status in ('active', 'consumed', 'released', 'expired')),
  reference    text not null,
  expires_at   timestamptz
);

create index stock_location on stock (location_id) where location_id is not null;
create index reservation_active_pair on reservation (article_id, warehouse_id) where status = 'active';
create index reservation_reference on reservation (reference);
create index movement_reference on movement (reference);
create index movement_article on movement (article_id, recorded_seq);
