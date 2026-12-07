/**
 * Outstanding VTXOs: what an exit does NOT settle (Fix 1, 2026-12-07).
 *
 * When a vault exits, the refund and the sovereign exit pay the vault's
 * funding to the depositor. Any VTXO value the depositor already sent
 * onward is NOT paid to its current holder by either exit path. This module
 * reports what is KNOWN about those outstanding VTXOs. It never settles
 * anything, never changes an amount, and never gates an exit: it is
 * reporting only.
 *
 * Why the set is always incomplete (live-probed against the signet daemon,
 * https://rpc-signet.tachibtc.com, 2026-12-07, read-only GETs only):
 *
 * - `GET /tachi_vtxoLocked?vault=<addr>` lists only VTXOs still locked to
 *   the vault. A transferred VTXO is unlocked with an empty vault address,
 *   so the locked list alone misses every holder created by a transfer.
 * - `GET /tachi_addressVtxos?address=<x-only>&include_spent=true` DOES
 *   return transferred VTXOs, but only per key: it lists what one known key
 *   holds, not every holder of one vault's value.
 * - No VTXO record carries a parent or transaction link: `GET /tachi_vtxo`
 *   returns id, owner, amount, spent, height, script, nothing else. The
 *   daemon indexes no tx history by address and exposes no VTXO->tx link
 *   (see also lifecycle.ts, `buildCreditedVtxoRows`), and the only
 *   `/tachi_query` path is `vtxo` by id. A spent VTXO therefore cannot be
 *   traced forward to the transfer that consumed it, so a recipient who
 *   re-transfers onwards disappears from anything the depositor can query.
 * - `GET /tachi_listVtxos` pages the whole ledger (9,485 VTXOs on signet at
 *   probe time) but its records carry no vault linkage at all, so a global
 *   scan cannot attribute VTXOs to one vault. Spot check: 0 of 1,100
 *   sampled records across the full height range were locked, and 0 locked
 *   VTXOs appeared in five owners' full histories (one holding 669 VTXOs),
 *   so no live locked VTXO existed on signet to prove the locked leg
 *   against; the endpoint itself answers with a valid empty shape.
 *
 * Consequence, and the reason the settlement half of Fix 1 was STOPPED
 * rather than forced: a complete holder set for one vault's value cannot be
 * enumerated from the daemon, so `assessRefund`/`executeRefund` cannot be
 * made to settle holders without risking silently dropping a share. The
 * cooperative refund and the sovereign exit therefore keep paying the
 * depositor exactly as before, and this module makes the outstanding state
 * visible instead: the locked VTXOs of the vault, plus the first-hop
 * transfers this wallet itself sent (from local receipts, keyed by the
 * depositor's x-only key). `complete` is always `false`, by design.
 *
 * The other two live items from the Fix 1 probe are likewise unproven, not
 * assumed: daemon acceptance of a refund whose `extraOutputs` pay
 * third-party P2TR addresses cannot be proven without a user-signed refund
 * for a real registered vault plus a quorum co-sign, which is not a
 * read-only dry run; and whether the daemon's co-sign gate has any VTXO
 * check beyond the SDK-documented structural gates cannot be determined
 * without co-signing a deliberately wrong split. The SDK states verbatim
 * that any output beyond output[0] is caller-supplied change and its
 * destination is NOT checked by its own verification.
 *
 * Read-only: one daemon GET plus local receipt filtering. No broadcast, no
 * signing, no funds moved.
 */
import { getLockedVtxos } from '@tachibtc/taurus-vault-core';
import { mapDaemonError, RipcordCode, RipcordError } from './errors.js';
import type { PaymentReceipt } from './types.js';
import type { OutstandingVtxosLine } from './exitCertificate.js';

export interface OutstandingVtxo {
  /** 32-byte VTXO id, hex. */
  readonly id: string;
  /** Current owner x-only pubkey, hex. */
  readonly ownerXOnly: string;
  readonly amountSats: bigint;
}

export interface KnownSentVtxo {
  /** Transfer transaction hash (display order, lower-case). */
  readonly txHash: string;
  /** Recipient x-only pubkey, hex. */
  readonly toXOnly: string;
  readonly amountSats: bigint;
  /** VTXO id from the HAT proof when the receipt carries one. */
  readonly vtxoId?: string;
}

export interface OutstandingVtxosAssessment {
  readonly vaultAddress: string;
  /** VTXOs still locked to this vault (the depositor's un-transferred share). */
  readonly locked: readonly OutstandingVtxo[];
  readonly lockedTotalSats: bigint;
  /**
   * First-hop transfers this wallet sent from the vault owner's key, from
   * local receipts. Keyed by owner key, not by vault: a receipt carries no
   * funding outpoint, so transfers from another vault under the same key
   * are included. Labelled as such in the UI; never treated as "this
   * vault's holders".
   */
  readonly knownSent: readonly KnownSentVtxo[];
  readonly knownSentTotalSats: bigint;
  /**
   * ALWAYS false. A complete holder set for one vault's value cannot be
   * enumerated: see the module header. Any caller that needs completeness
   * must fail closed on this field, never assume the lists are exhaustive.
   */
  readonly complete: false;
  readonly incompletenessReason: string;
  readonly checkedAt: number;
}

export const OUTSTANDING_VTXOS_INCOMPLETE_REASON =
  'The daemon exposes no VTXO-to-transaction link and no vault linkage on VTXO records, so a recipient who sends their VTXO onward cannot be traced from here. Locked VTXOs and transfers this wallet sent are what is known; the full holder set may be larger.';

export interface AssessOutstandingVtxosParams {
  readonly vaultAddress: string;
  /** Depositor's x-only pubkey, hex. */
  readonly ownerXOnly: string;
  readonly baseUrl: string;
  /** Local payment receipts (the wallet store's receipts). */
  readonly receipts?: readonly PaymentReceipt[];
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly now?: number;
}

/**
 * Read-only outstanding-VTXO assessment for one vault. Throws (never a
 * silent empty result) when the daemon cannot be reached or rejects the
 * query: an exit screen must say the check could not run, not pretend
 * nothing is outstanding.
 */
export async function assessOutstandingVtxos(
  params: AssessOutstandingVtxosParams,
): Promise<OutstandingVtxosAssessment> {
  const vaultAddress = (params.vaultAddress ?? '').trim();
  if (!vaultAddress) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      'assessOutstandingVtxos needs a vault address',
    );
  }
  const ownerXOnly = (params.ownerXOnly ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(ownerXOnly)) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      'assessOutstandingVtxos needs the owner x-only pubkey (64 hex chars)',
    );
  }

  let allowInsecureHttp = false;
  try {
    const url = new URL(params.baseUrl);
    allowInsecureHttp =
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1');
  } catch {
    // An unparseable base URL surfaces as a daemon error below, not here.
  }

  let locked: readonly OutstandingVtxo[];
  try {
    const result = await getLockedVtxos(vaultAddress, {
      baseUrl: params.baseUrl,
      allowInsecureHttp,
      fetchImpl: params.fetchImpl ?? globalThis.fetch.bind(globalThis),
      ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
    });
    locked = result.vtxos.map(item => ({
      id: item.id,
      ownerXOnly: item.owner.toLowerCase(),
      amountSats: item.amountSats,
    }));
  } catch (err) {
    if (err instanceof RipcordError) throw err;
    throw mapDaemonError(err);
  }

  const knownSent: KnownSentVtxo[] = (params.receipts ?? [])
    .filter(receipt => receipt.fromXOnly.toLowerCase() === ownerXOnly)
    .map(receipt => ({
      txHash: receipt.txHash.toLowerCase(),
      toXOnly: receipt.toXOnly.toLowerCase(),
      amountSats: receipt.amountSats,
      ...(receipt.hat?.vtxoId ? { vtxoId: receipt.hat.vtxoId } : {}),
    }));

  return {
    vaultAddress,
    locked,
    lockedTotalSats: locked.reduce((sum, v) => sum + v.amountSats, 0n),
    knownSent,
    knownSentTotalSats: knownSent.reduce((sum, v) => sum + v.amountSats, 0n),
    complete: false,
    incompletenessReason: OUTSTANDING_VTXOS_INCOMPLETE_REASON,
    checkedAt: params.now ?? Date.now(),
  };
}

export function hasKnownOutstanding(assessment: OutstandingVtxosAssessment): boolean {
  return assessment.locked.length > 0 || assessment.knownSent.length > 0;
}

/** JSON-safe line for the Exit Readiness Certificate (sats as numbers). */
export function toCertificateLine(
  assessment: OutstandingVtxosAssessment,
): OutstandingVtxosLine {
  return {
    lockedCount: assessment.locked.length,
    lockedTotalSats: Number(assessment.lockedTotalSats),
    knownSentCount: assessment.knownSent.length,
    knownSentTotalSats: Number(assessment.knownSentTotalSats),
    complete: false,
    note: assessment.incompletenessReason,
  };
}

/** One plain-English line for the exit screen and the refund panel. */
export function describeOutstandingVtxos(assessment: OutstandingVtxosAssessment): string {
  const lockedPart =
    assessment.locked.length === 0
      ? 'no VTXOs still locked to this vault'
      : `${assessment.lockedTotalSats.toString()} sats in ${assessment.locked.length} locked VTXO${assessment.locked.length === 1 ? '' : 's'}`;
  const sentPart =
    assessment.knownSent.length === 0
      ? 'no transfers sent from this key'
      : `${assessment.knownSentTotalSats.toString()} sats sent onward in ${assessment.knownSent.length} transfer${assessment.knownSent.length === 1 ? '' : 's'}`;
  return (
    `Outstanding VTXOs: ${lockedPart}; ${sentPart}. ` +
    `An exit pays the vault owner, not VTXO holders, and the full holder set cannot be listed from the daemon, so treat these as what is known, not everything outstanding.`
  );
}
