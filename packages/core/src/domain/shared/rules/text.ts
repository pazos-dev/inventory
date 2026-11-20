/** Texto obligatorio: string y con algo ademas de espacios. */
export function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Recorta un texto ya validado; el contenido semantico lo decide la regla de cada entidad. */
export function normalizeText(value: string): string {
  return value.trim();
}
