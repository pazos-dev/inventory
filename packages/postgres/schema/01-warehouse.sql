-- Raiz del arbol: `location`, `movement`, `stock`, `stock_minimum` y `reservation` cuelgan de aca
-- con `on delete restrict`, y por eso se crea primero y se tira ultima.
--
-- `company_id` es la empresa a la que pertenece el almacen y forma parte de su clave: dos empresas
-- pueden usar el mismo codigo —`ALM-1` es de quien lo creo, no del inventario— y son dos almacenes
-- distintos. Todo lo que cuelga de aca hereda la empresa por clave foranea compuesta, asi que una
-- fila no puede apuntar al almacen de otra.
create table warehouse (
  company_id text not null,
  id         text not null,
  name       text not null,
  primary key (company_id, id)
);
