/**
 * Cached home balances for instant display on unlock (2026-12-08).
 *
 * The home figures are derived live after unlock (vault and VTXO
 * figures from the daemon ledger sync, On L1 from the node scan), so
 * the hero showed 0.000 until the first live sync completed, about
 * 5 to 6 minutes when the node is busy. The last known figures are
 * cached per wallet in localStorage, so the hero can show them
 * immediately on unlock, labelled with when they were last checked,
 * while the fresh sync runs in the background and replaces them when
 * it lands.
 *
 * Display-only, strictly: the cached figures never feed sending,
 * funding, or exit decisions; those already use fresh assessments.
 * The snapshot is stored and shown as a whole, never mixed leg by
 * leg: a live backing plus a cached spendable would combine figures
 * from different times. The total is reconstructed with the same
 * formula the hero uses live: exited ? l1Sats : onChainSats +
 * receivedSats + l1Sats.
 *
 * Follows the l1-balance-cache.ts pattern: the key is per network and
 * L1 address, so switching wallets or networks can never show another
 * wallet's balances; all JSON and storage access is guarded, and
 * anything malformed returns null. Validation mirrors the L1 cache:
 * amounts are short decimal strings within the 21M BTC supply and the
 * timestamp is an integer that is not nonsense or in the future, so
 * same-origin storage tampering can at worst show a plausible old
 * figure with its "last checked" label, never an absurd one.
 */

export interface CachedHomeBalance {
  /** Backing in vault. */
  onChainSats: bigint;
  /** Notes received from other wallets. */
  receivedSats: bigint;
  /** Spendable notes. */
  offChainSats: bigint;
  /** Balance at the L1 settlement address (0 when exited is handled by the caller). */
  l1Sats: bigint;
  /** True when the vault has exited to L1. */
  exited: boolean;
  /** ms epoch of the live sync that wrote this snapshot. */
  checkedAt: number;
}

/** 21,000,000 BTC in sats: no wallet balance can honestly exceed this. */
const MAX_SUPPLY_SATS = 2_100_000_000_000_000n;
/** Clock-skew allowance for a timestamp slightly ahead of this device. */
const FUTURE_SKEW_MS = 5 * 60 * 1000;

function cacheKey(l1Address: string, network: string): string {
  return `ripcord:home-balance-cache:${network}:${l1Address.trim()}`;
}

export function loadCachedHomeBalance(l1Address: string, network: string): CachedHomeBalance | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    if (!l1Address.trim() || !network) return null;
    const raw = localStorage.getItem(cacheKey(l1Address, network));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    const readAmount = (field: string): bigint | null => {
      if (typeof record[field] !== 'string' || !/^\d{1,16}$/.test(record[field] as string)) return null;
      const value = BigInt(record[field] as string);
      return value <= MAX_SUPPLY_SATS ? value : null;
    };
    const onChainSats = readAmount('onChainSats');
    const receivedSats = readAmount('receivedSats');
    const offChainSats = readAmount('offChainSats');
    const l1Sats = readAmount('l1Sats');
    if (onChainSats === null || receivedSats === null || offChainSats === null || l1Sats === null) return null;
    if (typeof record.exited !== 'boolean') return null;
    if (
      typeof record.checkedAt !== 'number' ||
      !Number.isInteger(record.checkedAt) ||
      record.checkedAt <= 0 ||
      record.checkedAt > Date.now() + FUTURE_SKEW_MS
    ) {
      return null;
    }
    return { onChainSats, receivedSats, offChainSats, l1Sats, exited: record.exited, checkedAt: record.checkedAt };
  } catch {
    return null;
  }
}

/** Store a live snapshot. Never called from an error path or with partial figures. */
export function saveCachedHomeBalance(
  l1Address: string,
  network: string,
  snapshot: Omit<CachedHomeBalance, 'checkedAt'>,
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!l1Address.trim() || !network) return;
    for (const value of [snapshot.onChainSats, snapshot.receivedSats, snapshot.offChainSats, snapshot.l1Sats]) {
      if (value < 0n || value > MAX_SUPPLY_SATS) return;
    }
    localStorage.setItem(
      cacheKey(l1Address, network),
      JSON.stringify({
        onChainSats: snapshot.onChainSats.toString(),
        receivedSats: snapshot.receivedSats.toString(),
        offChainSats: snapshot.offChainSats.toString(),
        l1Sats: snapshot.l1Sats.toString(),
        exited: snapshot.exited,
        checkedAt: Date.now(),
      }),
    );
  } catch {
    // Storage full or unavailable: the cache is best-effort, the live sync still runs.
  }
}

/**
 * "last checked HH:MM" for a cached snapshot, with the date when the day
 * differs and the year when the year differs, so a stale time never
 * reads as fresh. Mirrors the formatter in L1SendForm; that file's own
 * copy is left alone.
 */
export function formatLastChecked(checkedAt: number): string {
  const date = new Date(checkedAt);
  const now = new Date();
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return time;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
  }
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })} ${time}`;
}
