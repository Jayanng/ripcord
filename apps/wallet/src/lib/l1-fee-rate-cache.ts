/**
 * Cached L1 fee rate for the Send screen (instant-fee fix, 2026-12-08).
 *
 * The fee assessment needs its own live sync plus estimatesmartfee, both
 * queuing behind the shared node's one-at-a-time scans, so opening the L1
 * rail with a fresh recipient and amount sat on "Checking the fee…" for
 * minutes. The last good rate is cached, so the screen can show an
 * approximate fee immediately while the fresh assessment runs.
 *
 * Display-only, strictly: the cached rate never feeds the review, the
 * send, or Max. The review gate already requires a fresh assessment,
 * and the send re-derives the fee from the broadcast tx. The key is per
 * network only: a fee rate belongs to no wallet, it is the network's
 * rate, so no address is in the key. Validation mirrors
 * l1-balance-cache.ts: the rate is an integer inside the sanitizer
 * ceiling (1..100 sat/vB), the source is node or fallback, and the
 * timestamp is an integer that is not nonsense or in the future, so
 * same-origin storage tampering can at worst show a plausible old rate
 * with its "last checked" label, never an absurd one.
 *
 * Follows the recipients.ts localStorage pattern: all JSON and storage
 * access is guarded, and anything malformed returns null.
 */

export interface CachedL1FeeRate {
  satPerVb: number;
  source: 'node' | 'fallback';
  /** ms epoch of the successful probe or assessment that wrote this value. */
  checkedAt: number;
}

/** The sanitizer ceiling: no cached rate may exceed it. */
const MAX_FEE_RATE_SAT_VB = 100;
/** Clock-skew allowance for a timestamp slightly ahead of this device. */
const FUTURE_SKEW_MS = 5 * 60 * 1000;

function cacheKey(network: string): string {
  return `ripcord:l1-fee-rate-cache:${network}`;
}

export function loadCachedL1FeeRate(network: string): CachedL1FeeRate | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    if (!network) return null;
    const raw = localStorage.getItem(cacheKey(network));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.satPerVb !== 'number' ||
      !Number.isInteger(record.satPerVb) ||
      record.satPerVb < 1 ||
      record.satPerVb > MAX_FEE_RATE_SAT_VB
    ) {
      return null;
    }
    if (record.source !== 'node' && record.source !== 'fallback') return null;
    if (
      typeof record.checkedAt !== 'number' ||
      !Number.isInteger(record.checkedAt) ||
      record.checkedAt <= 0 ||
      record.checkedAt > Date.now() + FUTURE_SKEW_MS
    ) {
      return null;
    }
    return { satPerVb: record.satPerVb, source: record.source, checkedAt: record.checkedAt };
  } catch {
    return null;
  }
}

/** Store a successfully probed or assessed rate. Never called from an error path. */
export function saveCachedL1FeeRate(
  network: string,
  satPerVb: number,
  source: 'node' | 'fallback',
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!network) return;
    if (!Number.isInteger(satPerVb) || satPerVb < 1 || satPerVb > MAX_FEE_RATE_SAT_VB) return;
    localStorage.setItem(
      cacheKey(network),
      JSON.stringify({ satPerVb, source, checkedAt: Date.now() }),
    );
  } catch {
    // Storage full or unavailable: the cache is best-effort, the live assessment still runs.
  }
}
