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

-- Las dos lecturas del listado filtran por empresa y almacen y ordenan por id, y el unico
-- (company_id, warehouse_id, code) no sirve para eso: ordena por codigo. Este resuelve el filtro y el
-- orden para las dos, pero solo la de cursor lo recorre como un rango —`id > (...)`— y se ahorra el
-- recorrido de lo ya leido; la de `offset` comparte el orden y paga el salto.
create index location_warehouse_id on location (company_id, warehouse_id, id);

-- No hace falta un indice por `warehouse_id` solo: el de arriba empieza por la empresa y el almacen,
-- que es exactamente lo que pregunta el chequeo de la clave foranea en un `delete from warehouse`.
