create table location (
  id           text primary key,
  warehouse_id text not null references warehouse (id) on delete restrict,
  segments     text[] not null,
  code         text not null,
  unique (warehouse_id, code)
);

-- No hace falta un indice por `warehouse_id`: el unico de (warehouse_id, code) ya empieza por el
-- almacen, y es el que sirve a `listByWarehouse` y al chequeo de la clave foranea en un
-- `delete from warehouse`.
