# Multiempresa del motor de inventario

Rama `feat/multiempresa`, base `master` (3ce5558). La empresa es el alcance del motor: se le pasa al
armarlo, no viaja en cada pedido.

## Specs

**S1 — La empresa es el alcance del motor, no un dato del hecho.** La empresa es una referencia externa
(«el motor debe de controlar el inventario solamente») y se entrega una sola vez, al construir la
instancia. Ni el DTO, ni el puerto, ni la entidad, ni la firma de un caso de uso llevan `companyId`:
quien llama no puede declarar una empresa distinta de la del motor que esta usando, porque no hay donde
declararla. `CompanyId` es un objeto de valor en `domain/shared/value-objects/company-id.ts` —recorta,
rechaza vacio, congela, igualdad por texto— y se valida en el unico lugar donde entra: el armado.

**S2 — Aislamiento por columna compartida y RLS.** Las seis tablas llevan `company_id text not null` y
`enable row level security` con una politica `using (company_id = current_company())`, donde
`current_company()` lee `current_setting('app.company_id', true)`. Sin el ajuste la politica no deja
pasar ninguna fila: falla cerrado. Decision del humano: «Esquema compartido + company_id + RLS».

**S3 — La empresa es parte de la identidad.** Claves primarias compuestas: `warehouse (company_id, id)`,
`location (company_id, id)`, `movement (company_id, id)`, `reservation (company_id, id)`. Unicos
compuestos con la empresa adelante: `location (company_id, warehouse_id, code)`,
`stock (company_id, article_id, warehouse_id, lot_id, location_id)` con `nulls not distinct`,
`stock_minimum (company_id, article_id, warehouse_id)`. Decision del humano:
«PK compuesta (company_id, id)». Consecuencia: `ALM-1` es un codigo de cada empresa, no del sistema, y
cada instancia del motor solo alcanza los suyos.

**S4 — Cruzar empresas es irrepresentable.** Toda clave foranea que nombre un almacen es compuesta y
comparte la misma columna `company_id` de la fila que la declara:
`foreign key (company_id, warehouse_id) references warehouse (company_id, id)`. `movement` la declara
dos veces —origen y destino— sobre esa unica columna, y por `MATCH SIMPLE` un nulo salta su control, que
es exactamente el caso de una entrada sin origen y de una salida sin destino. Ningun movimiento puede
nombrar almacenes de dos empresas. Decision del humano: «Prohibirlo con FK compuesta».

**S5 — La empresa se fija en la sesion.** `PgSession` lleva el alcance y, al abrir la transaccion,
ejecuta `set local app.company_id = '<empresa>'`: dura lo que la transaccion y no queda pegado a la
conexion cuando vuelve al pool. No es `set_config`: eso es un `SELECT`, y en `repeatable read` el primer
`SELECT` fija la foto, con lo que la ventana exclusiva esperaria a una escritura y despues no la veria
(medido, y es la razon por la que la ventana exclusiva se toma antes del `begin`). Una lectura suelta abre una transaccion corta por la misma razon —
leer por el pool sin la variable devolveria vacio en silencio—. Un alcance de sistema no escribe:
`requireCompany()` rechaza la escritura en vez de guardar una fila sin duena.

**S6 — La reconstruccion tiene dos operaciones.** Decision del humano: «Las dos operaciones».
(a) Por empresa: la del alcance normal, con la ventana exclusiva acotada a esa empresa mediante bloqueos
de asesoramiento —todos los que escriben el historial o la proyeccion toman el bloqueo compartido de su
empresa, la reconstruccion toma el exclusivo—, porque un `lock table` frenaria a las demas empresas.
(b) Global de sistema: enumera las empresas de `warehouse` y reconstruye cada una con su alcance. No hay
atomicidad entre empresas y no hace falta: ningun invariante cruza dos. La enumeracion la hace la
conexion de mantenimiento, que es la duena de las tablas y por eso RLS no la alcanza.

**S7 — Los contratos prueban el aislamiento.** Los adaptadores se arman con una empresa, asi que las
suites existentes no cambian de firma. Una suite nueva arma dos motores sobre el mismo pool, con dos
empresas, y prueba que B no lee ni escribe una fila de A —incluido el mismo `id` de almacen en las
dos—; y prueba que sin alcance no se escribe.

**S8 — Documentacion al dia.** `schema.sql` explica el aislamiento y el rol de mantenimiento;
`packages/core/README.md` documenta la empresa como alcance; `bench/README.md` agrega el eje de empresa
y avisa que la reconstruccion global necesita la conexion de mantenimiento.

**S10 — El catalogo de articulos responde por una empresa.** El catalogo es de otro motor y multiempresa:
`ART-1` es un codigo de cada empresa. El inventario no le pasa la empresa —es del alcance, no del
pedido—, asi que el catalogo inyectado declara por cual responde (`ArticleCatalog.company`) y la
fachada comprueba que sea la misma del motor al armar las dependencias del movimiento. Un catalogo
ajeno se rechaza al armar, no en el primer articulo desconocido: sin eso, un movimiento de una empresa
se validaria contra el articulo homonimo de otra, que ningun control de acceso detecta porque no es un
problema de permiso sino de referencia fuera de alcance. Decision del humano: el catalogo es
multiempresa.

## Tasks

| ID | Tarea | Specs | Ruta | Estado |
| --- | --- | --- | --- | --- |
| T1 | `CompanyId` y `CompanyIdError` en `domain/shared` | S1 | inline | hecho |
| T2 | `schema/` con la empresa, las claves compuestas y RLS | S2, S3, S4 | inline | hecho |
| T3 | `PgSession` con alcance, `SET LOCAL` y transaccion corta de lectura | S5 | inline | hecho |
| T4 | Adaptador: `company_id` en las consultas, la fachada armada con empresa | S1, S5 | worker | hecho |
| T5 | Reconstruccion por empresa y global, con la ventana por bloqueo de asesoramiento | S6 | worker | hecho |
| T6 | Suite de aislamiento, docs y bench | S7, S8 | inline | hecho |
| T7 | Catalogo de articulos acotado a la empresa del motor | S10 | inline | hecho |

## Log

**L1** — «puedes subir la pr ahora vamos a añadir una complegidad mas. y es lamultiempresa dime
comomlonhatiamos»

**L2** — «ra gusrd alas preguntas aun estamos en planeacion el motor debe decontrolarbel inventario
solamente mi duda es si haynque añadir el campo en la bd para saber la empresa y donde»

**L3** — «ahora si vamos con las preguntas»

**L4** — Respuestas al cuestionario de diseno: aislamiento «Esquema compartido + company_id + RLS»;
identidad «PK compuesta (company_id, id)»; reconstruccion «Las dos operaciones»; traslados «Prohibirlo
con FK compuesta».

**L5** — «una propuesta que te voy hacer y es tener que a la instancia del motor se le pasa company y ya
se sabe cual es la compañia nonhay que modificar dto ni nada». Reemplaza el threading por parametro: la
empresa es alcance de la instancia. El documento se reescribio sobre esa base (S1, S5) y el trabajo ya
hecho por threading se revirtio.

**L6** — Cierre. `pnpm check` verde con 154 pruebas en postgres y 368 en core. Tres cortes de
implementacion mas uno de correccion: el schema y el vocabulario (7f16f42), el alcance del motor y el
aislamiento (bf13504), el bench y la documentacion (879d593), y los tres hallazgos de la verificacion
independiente. La rama son ~2.300 lineas de autoria en cuatro commits, por encima del corte de ~400:
el corte natural es por capa —schema y vocabulario, motor y aislamiento, herramienta y documentacion— y
la forma de entrega queda a decision del humano. Los cortes no son verdes de a uno porque el schema se
reconstruye entero; la rama lo esta.

**L7** — Hallazgos de la verificacion independiente, y como se cerraron: (a) una sesion acotada podia
abrir una transaccion para otra empresa por el desvio interno, la misma puerta que usa `rebuildAll`
—ahora solo una sesion de sistema puede acotar—; (b) `requireCompany` y el guardia de mantenimiento
lanzaban `Error` plano, contra una clase por concepto —ahora son `ApplicationError`—; (c) el recorrido
por keyset del historial paseaba por los movimientos de las demas empresas (84 ms y 3.020 buffers por
pagina contra 0,2 ms y 2) —hay indice por empresa—; (d) la suite de aislamiento corria cinco de siete
casos como el dueno, que no esta sujeto a las politicas —se sumo `isolation-app-role.test.mjs`, que mide
la politica con el rol de la aplicacion—.

**L8** — Review nativo. El candidato completo (2.623 lineas, 66 archivos) excede el presupuesto de
contexto del revisor (`lens_context_budget_exceeded`, terminal), asi que se reviso por commit.
`7f16f42` (schema y vocabulario) aprobado con tres avisos informativos: RLS queda en `enable` y no en
`force`, de modo que el dueno de las tablas no esta sujeto a las politicas y el despliegue tiene que
conectar con otro rol —documentado, no provisionado—; y `CompanyId` no tenia prueba propia, que se
sumo despues. `ea9c40c` (correcciones de la verificacion) tenia dos CRITICAL: los mensajes de error de
alcance habian cambiado sin pedido y uno perdia el diagnostico; se corrigio dentro del mismo commit y
el validador lo aprobo. Queda sin review nativo `bf13504` (el alcance del motor, 1.739 lineas): el
proveedor pide partirlo en candidatos mas chicos, y eso implica reescribir la historia de la rama. La
cobertura de ese commit es la suite de aislamiento (154 pruebas, con la politica medida bajo un rol
no dueno) y la verificacion independiente de los cuatro items de riesgo.

**L9** — El review del tramo del adaptador, ya partido. El candidato de 851 lineas entra en el
presupuesto; encontro tres defectos reales del codigo final: `replaceAll` habia perdido su exclusion
(una llamada directa se cruzaba con escrituras) y el bloqueo compartido se tomaba con un `SELECT`
adentro de la transaccion, que en `repeatable read` fija el snapshot antes de esperar a una
reconstruccion —el mismo error que ya estaba corregido del lado exclusivo y que del lado compartido
nadie habia mirado—. La ventana compartida pasa a tomarse antes del `begin`, como la exclusiva, y todo
comando de una empresa la lleva; `replaceAll` conserva el bloqueo de tabla de siempre cuando no esta
dentro de la ventana exclusiva, que es lo que su contrato esperaba. Aprobado y quemado, con un test de
contrato que estaba en rojo y ahora pasa como evidencia de la ultima correccion.

**L10** — «a ya si es milti empresa»: el catalogo de articulos es multiempresa. Cierra S10: el puerto
`ArticleCatalog` declara su empresa, la fachada rechaza el catalogo de otra (`CatalogScopeMismatchError`)
al armar las dependencias, la suite de contrato lo exige y `isolation.test.mjs` prueba el rechazo.

**L11** — Entrega: rama `feat/multiempresa` pusheada y PR #4 abierta contra `master`
(https://github.com/pazos-dev/inventory/pull/4). Corte de entrega elegido: una PR con los diez commits
por capa —schema y vocabulario, indice del historial, alcance del motor, suites de contrato, suites de
aislamiento, bench, documentacion, correccion de `replaceAll`, catalogo acotado— avisando el tamano en
el cuerpo. Queda sin firma del validador dirigido el delta de `replaceAll` (L9) y sin provisionar el rol
de aplicacion que hace efectiva la politica de RLS.
