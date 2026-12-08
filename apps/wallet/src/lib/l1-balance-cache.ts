/**
 * Cached L1 balance for the Send screen (Bug 2 fix, 2026-12-08).
 *
 * The L1 balance probe syncs live against a shared node that does one
 * scan at a time, so opening the L1 rail sat on "Checking..." for a long
 * time. The last good probe is cached per wallet in localStorage, so the
 * screen can show it immediately while the fresh scan runs.
 *
 * Display-only, strictly: the cached figure never feeds amount
 * validation, Max, or the review; those always use the fresh probe or
 * assessment. The key is per L1 address, so switching wallets can never
 * show another wallet's balance. The home "On L1" figure is NOT used
 * here: it is a scantxoutset of the L1 address alone, while the sendable
 * balance is the synced p2wpkh account balance (receive plus change).
 *
 * Follows the recipients.ts localStorage pattern: all JSON and storage
 * access is guarded, and anything malformed returns null.
 */

export interface CachedL1Balance {
  availableSats: bigint;
  /** ms epoch of the successful probe that wrote this value. */
  checkedAt: number;
}

function cacheKey(l1Address: string): string {
  return `ripcord:l1-balance-cache:${l1Address.trim()}`;
}

export function loadCachedL1Balance(l1Address: string): CachedL1Balance | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(cacheKey(l1Address));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.availableSats !== 'string' || !/^\d+$/.test(record.availableSats)) return null;
    if (typeof record.checkedAt !== 'number' || !Number.isFinite(record.checkedAt)) return null;
    return { availableSats: BigInt(record.availableSats), checkedAt: record.checkedAt };
  } catch {
    return null;
  }
}

/** Store a successfully probed balance. Never called from an error path. */
export function saveCachedL1Balance(l1Address: string, availableSats: bigint): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!l1Address.trim()) return;
    localStorage.setItem(
      cacheKey(l1Address),
      JSON.stringify({ availableSats: availableSats.toString(), checkedAt: Date.now() }),
    );
  } catch {
    // Storage full or unavailable: the cache is best-effort, the live probe still runs.
  }
}
