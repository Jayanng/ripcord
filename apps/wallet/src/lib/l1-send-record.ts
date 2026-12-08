/**
 * Durable local record of L1 sends (Activity fix, 2026-12-08).
 *
 * L1 sends store no VTXO receipt: a PaymentReceipt requires an epoch,
 * a code, and x-only parties, none of which an L1 send has, so an L1
 * send follows the L1 on-chain event pattern instead (the exitRecord.ts
 * precedent): a localStorage journal, read back by ActivityFeed and
 * rendered as its own Activity row. Written once, right after a
 * successful broadcast, when the exact fee is known. Never written on
 * failure, refusal, or a stale-assessment error.
 *
 * The record is a receipt in the plain sense (txid, amount, exact fee,
 * recipient, time, network). It is display-only: nothing in the wallet
 * spends, validates, or decides from it.
 *
 * Follows the recipients.ts localStorage pattern: all JSON and storage
 * access is guarded, and anything malformed is dropped, never thrown.
 * The key is per network and L1 address, so switching wallets or
 * networks can never show another wallet's sends. Validation mirrors
 * l1-balance-cache.ts: amounts are short decimal strings within the
 * 21M BTC supply and the timestamp is an integer that is not nonsense
 * or in the future, so same-origin storage tampering can at worst show
 * a plausible old row, never an absurd one.
 */

export interface L1SendRecord {
  /** The broadcast L1 transaction id. */
  txid: string;
  /** Sats sent to the recipient, as a decimal string. */
  amountSats: string;
  /** Network fee paid, as a decimal string. */
  feeSats: string;
  /** True when feeSats is the exact fee read back from the broadcast tx. */
  feeExact: boolean;
  /** Recipient P2WPKH address. */
  recipient: string;
  /** ms epoch of the broadcast. */
  createdAt: number;
  /** 'signet' | 'regtest'. */
  network: string;
}

/** 21,000,000 BTC in sats: no wallet amount can honestly exceed this. */
const MAX_SUPPLY_SATS = 2_100_000_000_000_000n;
/** Clock-skew allowance for a timestamp slightly ahead of this device. */
const FUTURE_SKEW_MS = 5 * 60 * 1000;
/** The journal keeps the latest sends; older rows age out. */
const MAX_RECORDS = 50;

function journalKey(l1Address: string, network: string): string {
  return `ripcord:l1-sends:${network}:${l1Address.trim()}`;
}

function isValidRecord(value: unknown): value is L1SendRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.txid !== 'string' || !/^[0-9a-f]{64}$/i.test(record.txid)) return false;
  if (typeof record.amountSats !== 'string' || !/^\d{1,16}$/.test(record.amountSats)) return false;
  if (typeof record.feeSats !== 'string' || !/^\d{1,16}$/.test(record.feeSats)) return false;
  if (BigInt(record.amountSats) > MAX_SUPPLY_SATS || BigInt(record.feeSats) > MAX_SUPPLY_SATS) return false;
  if (typeof record.feeExact !== 'boolean') return false;
  if (typeof record.recipient !== 'string' || !record.recipient.trim()) return false;
  if (
    typeof record.createdAt !== 'number' ||
    !Number.isInteger(record.createdAt) ||
    record.createdAt <= 0 ||
    record.createdAt > Date.now() + FUTURE_SKEW_MS
  ) {
    return false;
  }
  if (typeof record.network !== 'string' || !record.network) return false;
  return true;
}

export function readL1SendRecords(l1Address: string, network: string): L1SendRecord[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    if (!l1Address.trim() || !network) return [];
    const raw = localStorage.getItem(journalKey(l1Address, network));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidRecord);
  } catch {
    return [];
  }
}

/**
 * Append a send to the journal. Dedupes by txid (a retry must never
 * render twice) and keeps the latest 50. Best-effort: storage errors
 * never throw, so a failed write can never fail the send.
 */
export function appendL1SendRecord(
  l1Address: string,
  network: string,
  record: L1SendRecord,
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!l1Address.trim() || !network) return;
    if (!isValidRecord(record)) return;
    const existing = readL1SendRecords(l1Address, network).filter(
      entry => entry.txid.toLowerCase() !== record.txid.toLowerCase(),
    );
    const next = [record, ...existing].slice(0, MAX_RECORDS);
    localStorage.setItem(journalKey(l1Address, network), JSON.stringify(next));
  } catch {
    // Storage full or unavailable: the Activity row is a convenience,
    // never a safety property.
  }
}
