/** Una pagina pedida por quien lista. */
export interface PageQuery {
  readonly limit: number;
  readonly offset: number;
}

/**
 * Una pagina devuelta: los elementos y si queda algo despues.
 *
 * `hasMore` evita que el llamador tenga que comparar el largo con el limite pedido, y evita que el
 * core exija un `COUNT` al adaptador para saber si hay mas.
 */
export interface Page<T> {
  readonly items: readonly T[];
  readonly hasMore: boolean;
}
