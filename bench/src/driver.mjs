/**
 * El driver de carga: `concurrency` trabajadores en vuelo, cada uno esperando su llamada antes de
 * pedir la siguiente —nunca dos por trabajador—, rotando por una lista de operaciones armada con los
 * pesos. Corre hasta que se cumple la primera de las dos cotas: la duracion o el total de llamadas.
 *
 * Con `concurrency=1` queda la linea de base secuencial: una llamada, despues la siguiente.
 */
export async function runLoad({ operations, concurrency, durationSeconds, iterations }) {
  const schedule = [];

  for (const operation of operations) {
    for (let slot = 0; slot < operation.weight; slot += 1) {
      schedule.push(operation);
    }
  }

  const stats = new Map(
    operations.map((operation) => [
      operation.name,
      {
        name: operation.name,
        weight: operation.weight,
        total: 0,
        errors: 0,
        firstError: null,
        latencies: [],
      },
    ]),
  );

  await warmup(operations);

  const started = process.hrtime.bigint();
  const limit = BigInt(Math.round(durationSeconds * 1_000_000_000));
  let issued = 0;

  const worker = async () => {
    for (;;) {
      if (iterations > 0 && issued >= iterations) {
        return;
      }

      if (durationSeconds > 0 && process.hrtime.bigint() - started >= limit) {
        return;
      }

      // Entre la condicion y el incremento no hay `await`, asi que dos trabajadores no pueden
      // quedarse con el mismo numero de llamada.
      const index = issued;
      issued += 1;

      const operation = schedule[index % schedule.length];
      const stat = stats.get(operation.name);
      const entry = process.hrtime.bigint();

      stat.total += 1;

      try {
        await operation.run(index);
      } catch (error) {
        stat.errors += 1;

        if (stat.firstError === null) {
          stat.firstError = error instanceof Error ? error.message : String(error);
        }
      } finally {
        stat.latencies.push(Number(process.hrtime.bigint() - entry) / 1e6);
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  return {
    elapsedMs: Number(process.hrtime.bigint() - started) / 1e6,
    stats: [...stats.values()],
  };
}

/** Una llamada por operacion antes de medir: el primer viaje paga la conexion y el plan, no la carga. */
async function warmup(operations) {
  for (const operation of operations) {
    try {
      await operation.run(0);
    } catch (error) {
      throw new Error(`el calentamiento de ${operation.name} fallo: ${error.message}`, {
        cause: error,
      });
    }
  }
}
