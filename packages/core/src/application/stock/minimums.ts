import { ArticleId } from '../../domain/shared/index.js';
import { StockMinimum, type StockMinimumDto } from '../../domain/stock/index.js';
import { WarehouseId } from '../../domain/warehouse/index.js';
import type { StockMinimumKey, StockMinimumReader, StockMinimumWriter } from './ports.js';

/** El par llega como texto porque viene del borde; la identidad se valida antes de tocar el puerto. */
export interface StockMinimumKeyInput {
  readonly articleId: string;
  readonly warehouseId: string;
}

function key(input: StockMinimumKeyInput): StockMinimumKey {
  return {
    articleId: new ArticleId(input.articleId),
    warehouseId: new WarehouseId(input.warehouseId),
  };
}

export class StockMinimumCommands {
  private constructor() {}

  /**
   * Poner un minimo es un upsert: la clave es el par y no hay un alta separada de una edicion.
   *
   * La entidad se construye antes de escribir, asi un minimo invalido o una identidad invalida
   * falla como error de dominio sin llegar al adaptador.
   */
  static async set(writer: StockMinimumWriter, dto: StockMinimumDto): Promise<StockMinimum> {
    const minimum = new StockMinimum(dto);

    await writer.save(minimum);

    return minimum;
  }

  static async remove(writer: StockMinimumWriter, input: StockMinimumKeyInput): Promise<void> {
    await writer.remove(key(input));
  }
}

export class StockMinimumQueries {
  private constructor() {}

  /** La ausencia es una respuesta; una identidad invalida falla como error de dominio. */
  static async get(
    reader: StockMinimumReader,
    input: StockMinimumKeyInput,
  ): Promise<StockMinimum | null> {
    const found = await reader.findMany([key(input)]);

    return found[0] ?? null;
  }

  /** Una sola lectura para todo el conjunto; los pares sin minimo no aparecen en la respuesta. */
  static async list(
    reader: StockMinimumReader,
    inputs: readonly StockMinimumKeyInput[],
  ): Promise<readonly StockMinimum[]> {
    return reader.findMany(inputs.map(key));
  }
}
