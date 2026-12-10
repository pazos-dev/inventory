create table stock_minimum (
  company_id   text not null,
  article_id   text not null,
  warehouse_id text not null,
  minimum      integer check (minimum > 0),
  primary key (company_id, article_id, warehouse_id),
  foreign key (company_id, warehouse_id) references warehouse (company_id, id) on delete restrict
);

-- La clave cubre `findMany` y `remove`. El almacen suelto no: va tercero en la clave, y es lo que
-- mira el `delete from warehouse` cuando comprueba la clave foranea.
create index stock_minimum_warehouse on stock_minimum (company_id, warehouse_id);
