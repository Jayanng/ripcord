/**
 * Unit formatting for the sats ⇄ BTC display toggle (Bounty #1, Phase 4).
 * Pure; the wallet decides when to swap the unit.
 */

/** BTC string for a sat value (1 BTC = 100,000,000 sats). Trailing zeros
 * are trimmed, never rounded: 0 sats reads "0", 500,000 sats reads
 * "0.005", 39,998 sats reads "0.00039998". The value is exact, only
 * the padding is gone. */
export function satsToBtcString(valueSats: bigint): string {
  const negative = valueSats < 0n;
  const abs = negative ? -valueSats : valueSats;
  const whole = abs / 100_000_000n;
  const frac = (abs % 100_000_000n).toString().padStart(8, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole.toString()}${frac === '' ? '' : `.${frac}`}`;
}

export type DisplayUnit = 'sats' | 'btc';

/** Format a sat value in the requested display unit. */
export function formatUnit(valueSats: bigint, unit: DisplayUnit): string {
  return unit === 'btc' ? `${satsToBtcString(valueSats)} BTC` : `${valueSats.toString()} sats`;
}
