export interface FormatByteSizeOptions {
  /** Text returned when `bytes` is not finite or `<= 0`. Defaults to `''`. */
  zeroLabel?: string;
  /** Keep one decimal place for KB values `>= 10 KB`. */
  alwaysOneDecimalKb?: boolean;
  /** Format values `>= 1 GiB` using `GB` with two decimal places. */
  includeGb?: boolean;
}

/**
 * Shared human-readable byte formatter across mail UI views.
 */
export function formatByteSize(bytes: unknown, options: FormatByteSizeOptions = {}): string {
  const { zeroLabel = '', alwaysOneDecimalKb = false, includeGb = false } = options;
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return zeroLabel;
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) {
    const decimals = alwaysOneDecimalKb || n < 10 * 1024 ? 1 : 0;
    return `${(n / 1024).toFixed(decimals)} KB`;
  }
  if (includeGb && n >= 1024 * 1024 * 1024) {
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
