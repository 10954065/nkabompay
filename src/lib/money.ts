/** All amounts in the system are whole pesewas. GH₵ 1.00 = 100 pesewas. */

const grouped = new Intl.NumberFormat('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat('en-GH', { maximumFractionDigits: 0 });

/** Formats pesewas as "GH₵ 1,234.50". */
export function cedis(pesewas: number): string {
  const sign = pesewas < 0 ? '-' : '';
  return `${sign}GH₵ ${grouped.format(Math.abs(pesewas) / 100)}`;
}

/** Formats pesewas without decimals, for headline figures: "GH₵ 214,380". */
export function cedisWhole(pesewas: number): string {
  return `GH₵ ${whole.format(Math.round(pesewas / 100))}`;
}

/** Formats a plain number with thousands separators. */
export function count(n: number): string {
  return whole.format(n);
}

/** Short axis label: 20000 cedis becomes "20k". */
export function cedisShort(pesewas: number): string {
  const value = pesewas / 100;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`;
  if (value >= 1000) return `${Math.round(value / 1000)}k`;
  return `${Math.round(value)}`;
}

/**
 * Parses what a person typed ("1,250.5", "GH₵ 40") into pesewas.
 * Returns null for anything that is not a positive amount with at most 2 decimals.
 */
export function parseCedis(input: string): number | null {
  const cleaned = input.replace(/GH₵|GHS|,|\s/gi, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const pesewas = Math.round(Number(cleaned) * 100);
  return pesewas > 0 ? pesewas : null;
}

/** Processing fee in pesewas: basis points of the amount, rounded half up, optionally capped. */
export function feeFor(amount: number, feeBps: number, cap: number | null): number {
  const fee = Math.floor((amount * feeBps + 5000) / 10000);
  return cap !== null && cap !== undefined ? Math.min(fee, cap) : fee;
}

/** Percentage with one decimal: 0.9621 becomes "96.2%". */
export function percent(ratio: number, digits = 1): string {
  if (!Number.isFinite(ratio)) return '0%';
  return `${(ratio * 100).toFixed(digits)}%`;
}
