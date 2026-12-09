import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function discover(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? discover(file) : file.endsWith('.test.mjs') ? [file] : [];
  });
}

const files = discover('tests').sort();
if (files.length === 0) {
  console.error('PENDIENTE: no hay pruebas en tests/. Sin pruebas, el paquete no esta verificado.');
  process.exitCode = 1;
} else {
  // Una sola base para todo el paquete: cada archivo empieza sus casos con `truncate ... cascade`,
  // asi que dos archivos corriendo a la vez se borrarian las filas entre ellos. El orden serial es
  // parte del examen, no una preferencia de velocidad.
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
