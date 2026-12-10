create table location (
  company_id   text not null,
  id           text not null,
  warehouse_id text not null,
  segments     text[] not null,
  code         text not null,
  primary key (company_id, id),
  foreign key (company_id, warehouse_id) references warehouse (company_id, id) on delete restrict,
  unique (company_id, warehouse_id, code)
);

-- No hace falta un indice por `warehouse_id`: el unico de (company_id, warehouse_id, code) ya empieza
-- por la empresa y el almacen, y es el que sirve a `listByWarehouse` y al chequeo de la clave foranea
-- en un `delete from warehouse`.
