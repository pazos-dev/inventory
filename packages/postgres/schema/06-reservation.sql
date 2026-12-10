create table reservation (
  company_id   text not null,
  id           text not null,
  article_id   text not null,
  warehouse_id text not null,
  lot_id       text,
  location_id  text,
  quantity     integer not null check (quantity > 0),
  status       text not null check (status in ('active', 'consumed', 'released', 'expired')),
  reference    text not null,
  expires_at   timestamptz,
  primary key (company_id, id),
  foreign key (company_id, warehouse_id) references warehouse (company_id, id) on delete restrict,
  foreign key (company_id, location_id) references location (company_id, id) on delete restrict
);

-- `findActiveFor` filtra por par y solo le importan las activas: el parcial es el indice de esa
-- consulta, y las filas cerradas no lo engordan.
create index reservation_active_pair on reservation (company_id, article_id, warehouse_id) where status = 'active';

-- `findByReference` filtra por referencia.
create index reservation_reference on reservation (company_id, reference);

-- Lado referenciante de las claves foraneas. El del par activo no sirve para el chequeo de
-- `warehouse_id`: el almacen va tercero y el chequeo no filtra por estado.
create index reservation_warehouse on reservation (company_id, warehouse_id);
create index reservation_location on reservation (company_id, location_id);
