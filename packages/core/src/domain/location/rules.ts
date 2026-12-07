import { TextRules } from '../shared/rules/text.js';
import { LocationError } from './errors.js';

/** Reglas de la ubicacion fisica: la forma exacta y el codigo que se deriva de ella. */
export class LocationRules {
  private constructor() {}

  /**
   * Una ubicacion se nombra por niveles (deposito, estante, nivel, hueco): mas de cuatro deja de
   * ser una ubicacion y pasa a ser una ruta.
   */
  static readonly MAX_SEGMENTS = 4;

  /** El codigo se deriva uniendo los segmentos con este separador. */
  static readonly SEPARATOR = '-';

  /**
   * La forma exacta es la identidad de la ubicacion: la lista ordenada de segmentos, cada uno
   * recortado y no vacio. Un segmento con el separador haria ambiguo el codigo —`A-B-C` no dice si
   * son dos segmentos o tres—, asi que se rechaza en vez de escaparse en la representacion.
   */
  static segments(value: unknown): readonly string[] {
    if (!Array.isArray(value) || value.length === 0) {
      throw LocationError.emptySegments();
    }

    if (value.length > LocationRules.MAX_SEGMENTS) {
      throw LocationError.tooManySegments(LocationRules.MAX_SEGMENTS);
    }

    // Un `map` saltea los huecos de un arreglo disperso: el recorrido tiene que pasar por todos.
    const segments: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      segments.push(LocationRules.segment(value[index]));
    }

    return Object.freeze(segments);
  }

  private static segment(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw LocationError.emptySegments();
    }

    const segment = TextRules.normalizeText(value);

    if (segment.includes(LocationRules.SEPARATOR)) {
      throw LocationError.separatorInSegment(LocationRules.SEPARATOR);
    }

    return segment;
  }
}
