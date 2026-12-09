import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// La entrada del esquema. Vive en la raiz del paquete porque la ruta es parte del contrato: `psql -f`
// y el subcamino exportado `./schema.sql` apuntan ahi.
const ENTRY = fileURLToPath(new URL('../schema.sql', import.meta.url));

// `\ir` resuelve contra el archivo que lo incluye, no contra el directorio desde donde se corre.
const INCLUDE = /^\s*\\ir\s+(\S+)\s*$/;
const META_COMMAND = /^\s*\\/;

/**
 * Los archivos que `psql -f schema.sql` aplicaria, en orden, empezando por la entrada.
 *
 * El cliente `pg` no entiende meta-comandos de psql, asi que las pruebas no pueden mandarle el
 * archivo tal cual: esta funcion hace la sustitucion que hace psql, con la misma regla de rutas.
 */
export function schemaFiles(entry = ENTRY) {
  return expand(entry).files;
}

/** El mismo texto que ejecutaria `psql -f schema.sql`, con las inclusiones ya resueltas. */
export function readSchemaSql(entry = ENTRY) {
  return expand(entry).sql;
}

function expand(entry) {
  const files = [];
  const lines = [];

  include(entry, files, lines);

  return { files, sql: lines.join('') };
}

function include(file, files, lines) {
  // Un archivo incluido dos veces correria dos veces: sus `create` fallarian en la segunda pasada y el
  // error apareceria lejos de la linea que lo causo.
  if (files.includes(file)) {
    throw new Error(`${file} se incluye dos veces`);
  }

  files.push(file);

  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      const included = INCLUDE.exec(line);

      if (included !== null) {
        // En el lugar de la linea, para que el orden de ejecucion sea el del archivo.
        include(resolve(dirname(file), included[1]), files, lines);
        return;
      }

      if (META_COMMAND.test(line)) {
        throw new Error(
          `${file}:${index + 1} usa '${line.trim()}': solo se resuelve '\\ir', el resto de los ` +
            'meta-comandos de psql no llega al cliente de las pruebas',
        );
      }

      lines.push(`${line}\n`);
    });
}
