-- Aislamiento por empresa.
--
-- Cada tabla devuelve y acepta solo las filas de la empresa de la sesion, leida de `app.company_id`.
-- El adaptador la fija con `set local` adentro de la transaccion, asi que el valor vive lo que vive
-- la transaccion y no queda pegado a una conexion del pool. Sin el ajuste, `current_setting` devuelve
-- nulo, la comparacion da nulo y no pasa ninguna fila: falla cerrado, que es lo unico aceptable para
-- un limite entre empresas.
--
-- Esto es la red, no el aislamiento: cada consulta del adaptador filtra por `company_id` por su
-- cuenta, y la politica existe para que una consulta que se olvide de hacerlo no devuelva de mas.
--
-- `enable` y no `force`: el dueno de las tablas no queda sujeto a las politicas. Es lo que permite
-- que la conexion de mantenimiento enumere las empresas para reconstruirlas todas, y por eso la
-- aplicacion se conecta con un rol que no es el dueno.
create or replace function current_company() returns text
  language sql
  stable
  as $$ select current_setting('app.company_id', true) $$;

alter table warehouse enable row level security;
alter table location enable row level security;
alter table movement enable row level security;
alter table stock enable row level security;
alter table stock_minimum enable row level security;
alter table reservation enable row level security;

create policy warehouse_company on warehouse using (company_id = current_company());
create policy location_company on location using (company_id = current_company());
create policy movement_company on movement using (company_id = current_company());
create policy stock_company on stock using (company_id = current_company());
create policy stock_minimum_company on stock_minimum using (company_id = current_company());
create policy reservation_company on reservation using (company_id = current_company());
