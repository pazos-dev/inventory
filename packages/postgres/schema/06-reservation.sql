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

-- `findActiveFor` filtra por par y solo le importan las activas: el parcial es el indice de esa
-- consulta, y las filas cerradas no lo engordan.
create index reservation_active_pair on reservation (article_id, warehouse_id) where status = 'active';

-- `findByReference` filtra por referencia.
create index reservation_reference on reservation (reference);

-- Lado referenciante de las claves foraneas. El del par activo no sirve para el chequeo de
-- `warehouse_id`: el almacen va segundo y el chequeo no filtra por estado.
create index reservation_warehouse on reservation (warehouse_id);
create index reservation_location on reservation (location_id);
