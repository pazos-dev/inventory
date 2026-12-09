create table stock_minimum (
  article_id   text not null,
  warehouse_id text not null references warehouse (id) on delete restrict,
  minimum      integer check (minimum > 0),
  primary key (article_id, warehouse_id)
);

-- La clave cubre `findMany` y `remove`. El almacen suelto no: va segundo en la clave, y es lo que
-- mira el `delete from warehouse` cuando comprueba la clave foranea.
create index stock_minimum_warehouse on stock_minimum (warehouse_id);
