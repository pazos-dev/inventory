-- Raiz del arbol: `location`, `movement`, `stock`, `stock_minimum` y `reservation` cuelgan de aca
-- con `on delete restrict`, y por eso se crea primero y se tira ultima.
create table warehouse (
  id   text primary key,
  name text not null
);
