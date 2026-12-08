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
 * assessment. The key is per network and L1 address, so switching wallets
 * or networks can never show another wallet's balance. (Signet and
 * regtest addresses already differ by prefix, tb1 vs bcrt1; the network
 * in the key is defence in depth. A regtest chain reset under the same
 * address is undetectable from the client: the cached figure is
 * timestamped, the fresh probe replaces it, and the review always
 * re-checks against fresh funds, so the worst case is a failed review,
 * never an overspend.) The home "On L1" figure is NOT used here: it is
 * a scantxoutset of the L1 address alone, while the sendable balance is
 * the synced p2wpkh account balance (receive plus change).
 *
 * Follows the recipients.ts localStorage pattern: all JSON and storage
 * access is guarded, and anything malformed returns null. Validation
 * (audit fix): a stored record is only trusted when the balance is a
 * short decimal string within the 21M BTC supply and the timestamp is
 * an integer that is not nonsense or in the future, so same-origin
 * storage tampering can at worst show a plausible old figure with its
 * "last checked" label, never an absurd one.
 */

export interface CachedL1Balance {
  availableSats: bigint;
  /** ms epoch of the successful probe that wrote this value. */
  checkedAt: number;
}

/** 21,000,000 BTC in sats: no wallet balance can honestly exceed this. */
const MAX_SUPPLY_SATS = 2_100_000_000_000_000n;
/** Clock-skew allowance for a timestamp slightly ahead of this device. */
const FUTURE_SKEW_MS = 5 * 60 * 1000;

function cacheKey(l1Address: string, network: string): string {
  return `ripcord:l1-balance-cache:${network}:${l1Address.trim()}`;
}

export function loadCachedL1Balance(l1Address: string, network: string): CachedL1Balance | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    if (!l1Address.trim() || !network) return null;
    const raw = localStorage.getItem(cacheKey(l1Address, network));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.availableSats !== 'string' || !/^\d{1,16}$/.test(record.availableSats)) return null;
    const availableSats = BigInt(record.availableSats);
    if (availableSats > MAX_SUPPLY_SATS) return null;
    if (
      typeof record.checkedAt !== 'number' ||
      !Number.isInteger(record.checkedAt) ||
      record.checkedAt <= 0 ||
      record.checkedAt > Date.now() + FUTURE_SKEW_MS
    ) {
      return null;
    }
    return { availableSats, checkedAt: record.checkedAt };
  } catch {
    return null;
  }
}

/** Store a successfully probed balance. Never called from an error path. */
export function saveCachedL1Balance(
  l1Address: string,
  network: string,
  availableSats: bigint,
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!l1Address.trim() || !network) return;
    if (availableSats < 0n || availableSats > MAX_SUPPLY_SATS) return;
    localStorage.setItem(
      cacheKey(l1Address, network),
      JSON.stringify({ availableSats: availableSats.toString(), checkedAt: Date.now() }),
    );
  } catch {
    // Storage full or unavailable: the cache is best-effort, the live probe still runs.
  }
}

/**
 * Drop the cached balance, e.g. after a successful send: the pre-send
 * figure is stale by exactly the amount sent, so the screen must show
 * "Checking..." until the fresh probe lands instead of the old figure.
 */
export function clearCachedL1Balance(l1Address: string, network: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!l1Address.trim() || !network) return;
    localStorage.removeItem(cacheKey(l1Address, network));
  } catch {
    // Best-effort: a stale cache entry is display-only and timestamped.
  }
}
