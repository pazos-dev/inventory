-- Esquema del adaptador Postgres del inventario.
--
-- No hay migraciones a proposito: la base no guarda nada que no se pueda reconstruir desde el
-- historial de movimientos, asi que el esquema se tira y se vuelve a crear entero.
--   psql "$DATABASE_URL" -f schema.sql
-- deja la base como nueva. Cada corrida de los contratos hace lo mismo.
--
-- Este archivo es el indice de inclusiones: cada tabla vive en `schema/`, con un prefijo numerico que
-- es el orden en que se puede crear. `\ir` resuelve la ruta contra este archivo y no contra el
-- directorio desde donde se corre, asi que la reconstruccion funciona igual desde cualquier lado.
-- Los triggers y las vistas entran despues de las tablas, cada uno en su carpeta
-- (`schema/triggers/`, `schema/views/`). El aislamiento va ultimo porque necesita las seis tablas
-- creadas: `schema/07-row-level-security.sql`.
--
-- Requiere Postgres 15 o superior: `UNIQUE NULLS NOT DISTINCT` de `stock` depende de eso.
--
-- `company_id` esta en las seis tablas y forma parte de la clave: la empresa es duena de sus datos y
-- dos empresas pueden usar el mismo codigo. El aislamiento tiene dos capas —cada consulta filtra por
-- `company_id` y cada tabla tiene su politica— y la aplicacion se conecta con un rol que no es el
-- dueno de estas tablas, porque el dueno no esta sujeto a las politicas; la conexion duena es la de
-- mantenimiento, la unica que enumera empresas para reconstruirlas todas.
--
-- `article_id` no lleva clave foranea: los articulos son de otro modulo. El lote tampoco: es un
-- identificador opaco que el inventario guarda, no un catalogo que el inventario mantenga. La
-- empresa tambien es de otro modulo, y por eso `company_id` no tiene a que apuntar aca.

-- El drop va primero y es total, en orden inverso al de creacion: `cascade` se lleva las claves
-- foraneas, los indices y las politicas, y es lo que hace que reconstruir sobre una base con el
-- esquema viejo no choque con una dependencia.
drop table if exists reservation cascade;
drop table if exists stock cascade;
drop table if exists stock_minimum cascade;
drop table if exists movement cascade;
drop table if exists location cascade;
drop table if exists warehouse cascade;

-- La funcion del aislamiento se tira despues de las tablas que la usan, y con `create or replace`
-- vuelve a quedar con la definicion de este archivo.
drop function if exists current_company();

\ir schema/01-warehouse.sql
\ir schema/02-location.sql
\ir schema/03-movement.sql
\ir schema/04-stock.sql
\ir schema/05-stock-minimum.sql
\ir schema/06-reservation.sql
\ir schema/07-row-level-security.sql
