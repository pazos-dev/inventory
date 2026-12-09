import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';

import { readSchemaSql, schemaFiles } from '../../scripts/schema-sql.mjs';

const schemaDirectory = new URL('../../schema/', import.meta.url);

/** Los archivos de `schema/` en el orden en que se aplican, sin la entrada. */
function appliedFiles() {
  return schemaFiles()
    .map((file) => relative(schemaDirectory.pathname, file))
    .filter((file) => !file.startsWith('..'));
}

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);

    return entry.isDirectory() ? walk(path) : [path];
  });
}

/** Un esquema minimo en un directorio temporal: las inclusiones no dependen del repositorio. */
function withScratchSchema(files, work) {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-schema-'));

  try {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(directory, ...name.split('/').slice(0, -1)), { recursive: true });
      writeFileSync(join(directory, name), content);
    }

    return work(join(directory, 'schema.sql'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('the applied script keeps no psql meta-command', () => {
  assert.doesNotMatch(readSchemaSql(), /^\s*\\/m);
});

test('the tables are applied in dependency order', () => {
  const sql = readSchemaSql();
  const positions = [
    'warehouse',
    'location',
    'movement',
    'stock',
    'stock_minimum',
    'reservation',
  ].map((table) => sql.indexOf(`create table ${table} (`));

  assert.ok(positions.every((position) => position >= 0), `falta una tabla en ${positions}`);
  assert.deepEqual(
    [...positions].sort((left, right) => left - right),
    positions,
    'las tablas no se aplican en orden de dependencia',
  );
});

test('the teardown comes first and drops every table that is created', () => {
  const sql = readSchemaSql();
  const teardown = sql.indexOf('drop table if exists');

  assert.ok(teardown >= 0, 'la reconstruccion no empieza tirando las tablas');

  for (const [, table] of sql.matchAll(/create table (\w+) \(/g)) {
    const drop = sql.indexOf(`drop table if exists ${table} `);

    assert.ok(drop >= 0, `${table} no se tira antes de crearse: la reconstruccion deja de ser idempotente`);
    assert.ok(drop < sql.indexOf(`create table ${table} (`), `el drop de ${table} no va primero`);
  }
});

test('every file under schema/ is reached from the entry point', () => {
  const onDisk = walk(schemaDirectory.pathname)
    .map((file) => relative(schemaDirectory.pathname, file))
    .sort();

  assert.ok(onDisk.length > 0, 'schema/ no tiene archivos');
  assert.deepEqual(appliedFiles().sort(), onDisk, 'hay un archivo de schema/ que la entrada no incluye');
});

test('the entry point lists the tables before anything that could follow them', () => {
  const files = appliedFiles();

  assert.ok(files.every((file) => /^\d{2}-[a-z-]+\.sql$/.test(file)), `nombres: ${files}`);
  assert.deepEqual(files, [...files].sort(), 'las inclusiones no van en orden');
});

test('an include is resolved against the including file', () => {
  const sql = withScratchSchema(
    {
      'schema.sql': '-- entrada\n\\ir nested/child.sql\n',
      'nested/child.sql': 'select 2;\n',
    },
    (entry) => readSchemaSql(entry),
  );

  assert.match(sql, /select 2;/);
});

test('an unsupported meta-command fails naming the file and the line', () => {
  assert.throws(
    () =>
      withScratchSchema({ 'schema.sql': 'select 1;\n\\set quiet on\n' }, (entry) =>
        readSchemaSql(entry),
      ),
    /schema\.sql:2/,
  );
});

test('including the same file twice fails instead of running it twice', () => {
  assert.throws(
    () =>
      withScratchSchema(
        {
          'schema.sql': '\\ir child.sql\n\\ir child.sql\n',
          'child.sql': 'select 1;\n',
        },
        (entry) => readSchemaSql(entry),
      ),
    /child\.sql/,
  );
});
