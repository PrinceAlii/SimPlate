/** Meters to at most one decimal, in the reader's locale. */
export function formatMeters(value: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
}
