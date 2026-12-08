/**
 * Recipient verification for a received VTXO (fix 2, warn-only).
 *
 * Before a user trusts a VTXO someone sent them, this runs four checks and
 * shows each result on its own, pass or fail:
 *
 *   1. unspent  - the daemon lists this VTXO as unspent (`GET /tachi_vtxo`).
 *   2. receipt  - a receipt stored on this device matches sender, amount
 *                 and epoch for this VTXO.
 *   3. hat      - the transfer's HAT proof fetches from the daemon
 *                 (`fetchHat`, proofs.ts) and belongs to this VTXO.
 *   4. rip      - the HAT value appears in the RIP epoch chain
 *                 (`fetchRip` + `verifyHatInRip`, proofs.ts).
 *
 * What this does NOT do, stated plainly wherever the results are shown:
 * the L1 funding output behind a received VTXO cannot be traced from
 * anything in this system. A VTXO record carries no parent or transaction
 * link and no vault linkage (the same wall that stopped fix 1 settlement),
 * so there is no traced L1 funding output to display. The honest claim is
 * the four checks above. The proof machinery does not recompute the HAT
 * commitment and does not verify the IPA proof, so the screen says what
 * was checked, not more.
 *
 * Statuses: a check is 'pass', 'fail', or 'unavailable' ("could not
 * check"). A daemon failure is never a pass. A failed check shows as
 * failed, never silent and never "verified". The overall outcome is
 * 'verified' only when every check passes, 'failed' when any check fails,
 * and 'incomplete' when some check could not run and none failed.
 *
 * Warn-only: nothing here gates spending. An unverified received VTXO
 * stays spendable; whether Johnson wants a gate is an open decision in
 * the improvement plan.
 */

import { RipcordCode, RipcordError } from './errors.js';
import { fetchHat, fetchRip, verifyHatInRip } from './proofs.js';
import type { PaymentReceipt } from './types.js';

export type VerificationCheckId = 'unspent' | 'receipt' | 'hat' | 'rip';

export type VerificationCheckStatus = 'pass' | 'fail' | 'unavailable';

export interface VerificationCheckResult {
  readonly id: VerificationCheckId;
  readonly label: string;
  readonly status: VerificationCheckStatus;
  readonly detail: string;
}

export type VerificationOutcome = 'verified' | 'failed' | 'incomplete';

export interface ReceivedVtxoVerification {
  /** Lowercase VTXO id. */
  readonly vtxoId: string;
  /** Lowercase transfer tx hash the proof checks used, when a receipt matched. */
  readonly txHash?: string;
  /** Wall-clock ms when the checks ran. */
  readonly checkedAt: number;
  readonly checks: readonly VerificationCheckResult[];
  readonly outcome: VerificationOutcome;
}

export const VERIFICATION_CHECK_LABELS: Record<VerificationCheckId, string> = {
  unspent: 'VTXO unspent on the daemon ledger',
  receipt: 'Receipt matches sender, amount and epoch',
  hat: 'HAT proof fetched for this VTXO',
  rip: 'HAT present in the RIP epoch chain',
};

/** Overall outcome from per-check results. All pass is the only verified. */
export function deriveVerificationOutcome(
  checks: readonly VerificationCheckResult[],
): VerificationOutcome {
  if (checks.length === 0) return 'incomplete';
  if (checks.some(check => check.status === 'fail')) return 'failed';
  if (checks.every(check => check.status === 'pass')) return 'verified';
  return 'incomplete';
}

const EXPECTED_CHECK_IDS: readonly VerificationCheckId[] = ['unspent', 'receipt', 'hat', 'rip'];

/**
 * Outcome derived from a stored record's own checks, not from its stored
 * `outcome` field. A record that claims 'verified' while one of its checks
 * failed, or while a check is missing, must never render as verified:
 * persisted data can be malformed or written by another caller, so the
 * invariant is enforced at the display boundary, not assumed from the
 * runner that wrote it.
 */
export function verificationOutcomeOf(
  record: ReceivedVtxoVerification,
): VerificationOutcome {
  // Malformed stored checks (a null entry, a non-array) must never throw
  // at the display boundary; they simply cannot support a verified read.
  const checks = (Array.isArray(record.checks) ? record.checks : []).filter(
    (check): check is VerificationCheckResult =>
      Boolean(check) && typeof check === 'object',
  );
  if (checks.some(check => check.status === 'fail')) return 'failed';
  const ids = new Set(checks.map(check => check.id));
  const hasAll = EXPECTED_CHECK_IDS.every(id => ids.has(id));
  if (hasAll && checks.length > 0 && checks.every(check => check.status === 'pass')) {
    return 'verified';
  }
  return 'incomplete';
}

/** Badge state for a list row: no record, or an incomplete one, reads Unverified. */
export function verificationBadgeFor(
  record: ReceivedVtxoVerification | undefined,
): 'verified' | 'failed' | 'unverified' {
  if (!record) return 'unverified';
  const outcome = verificationOutcomeOf(record);
  if (outcome === 'verified') return 'verified';
  if (outcome === 'failed') return 'failed';
  return 'unverified';
}

/**
 * The receipt that delivered this VTXO, if one is stored on this device:
 * paid to the user, from a peer (not a self-transfer), same amount, and
 * same epoch when the VTXO's epoch is known. A restored wallet has no
 * receipts, so no match is normal there, not evidence against the VTXO.
 */
export function findMatchingReceipt(
  vtxo: { amountSats: bigint; height?: number },
  receipts: readonly PaymentReceipt[],
  userXOnly: string,
): PaymentReceipt | undefined {
  const user = userXOnly.toLowerCase();
  // Without a wallet identity the sender/recipient checks cannot run, so
  // no receipt may match: matching on amount alone could accept a receipt
  // for someone else or a self-payment (audit fix 2).
  if (!user) return undefined;
  const epoch = vtxo.height ?? 0;
  return receipts.find(receipt => {
    if (receipt.toXOnly.toLowerCase() !== user) return false;
    if (receipt.fromXOnly.toLowerCase() === user) return false;
    if (receipt.amountSats !== vtxo.amountSats) return false;
    // Epoch 0 means the credit is not committed yet; an amount-only match
    // is the best this device can say, and the runner records the receipt
    // check as could-not-check rather than a pass in that case.
    if (epoch > 0 && receipt.epoch !== epoch) return false;
    return true;
  });
}

export interface VerifyReceivedVtxoParams {
  readonly vtxoId: string;
  readonly amountSats: bigint;
  /** VTXO creation epoch/height; 0 when unconfirmed. */
  readonly epoch: number;
  readonly userXOnly: string;
  readonly receipts: readonly PaymentReceipt[];
  readonly baseUrl: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

const TX_HASH_RE = /^[0-9a-fA-F]{64}$/;

/**
 * Map a proof-fetch failure to a check status. The daemon positively
 * answering that the tx or proof does not exist is a fail; a transport
 * failure, or anything else the wallet cannot classify, is "could not
 * check", never a pass and never a fail.
 */
function proofFailureToStatus(err: unknown): { status: VerificationCheckStatus; detail: string } {
  if (err instanceof RipcordError) {
    if (err.code === RipcordCode.TX_NOT_FOUND) {
      return { status: 'fail', detail: 'The daemon has no transaction for this hash.' };
    }
    if (err.code === RipcordCode.CHAIN_GAP) {
      return { status: 'fail', detail: 'The daemon reports a gap in the RIP epoch chain.' };
    }
    if (err.code === RipcordCode.INVALID_FORMAT) {
      return { status: 'fail', detail: 'The daemon returned a proof this wallet cannot read.' };
    }
    return { status: 'unavailable', detail: `Could not check: ${err.message}` };
  }
  return { status: 'unavailable', detail: `Could not check: ${err instanceof Error ? err.message : String(err)}` };
}

interface VtxoLedgerRow {
  readonly id?: unknown;
  readonly spent?: unknown;
}

type VtxoSpentResult =
  | { readonly kind: 'ok'; readonly spent: boolean }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'unavailable'; readonly detail: string };

async function fetchVtxoSpent(
  vtxoId: string,
  baseUrl: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<VtxoSpentResult> {
  const url = `${baseUrl.replace(/\/+$/, '')}/tachi_vtxo?id=${encodeURIComponent(vtxoId)}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      signal: timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch (err) {
    return { kind: 'unavailable', detail: `Could not check: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (response.status === 404) {
    return { kind: 'not-found' };
  }
  if (!response.ok) {
    return { kind: 'unavailable', detail: `Could not check: daemon answered HTTP ${response.status}.` };
  }
  let body: unknown;
  try {
    body = (await response.json()) as unknown;
  } catch {
    return { kind: 'unavailable', detail: 'Could not check: daemon returned a body this wallet cannot read.' };
  }
  const row = (body ?? {}) as VtxoLedgerRow;
  if (typeof row.spent !== 'boolean') {
    return { kind: 'unavailable', detail: 'Could not check: daemon did not report a spent flag for this VTXO.' };
  }
  return { kind: 'ok', spent: row.spent };
}

/**
 * Run the four recipient-verification checks for one received VTXO.
 * Never throws for a check outcome: every failure mode lands in a
 * per-check result. Only a programming error (bad vtxoId shape) throws.
 */
export async function verifyReceivedVtxo(
  params: VerifyReceivedVtxoParams,
): Promise<ReceivedVtxoVerification> {
  const vtxoId = params.vtxoId.toLowerCase();
  if (!TX_HASH_RE.test(vtxoId)) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      `vtxoId must be a 64-character hex string, got length ${params.vtxoId.length}`,
    );
  }
  const timeoutMs = params.timeoutMs ?? 30_000;
  const fetchImpl = params.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checks: VerificationCheckResult[] = [];

  // 1. VTXO unspent on the daemon ledger.
  const ledger = await fetchVtxoSpent(vtxoId, params.baseUrl, timeoutMs, fetchImpl);
  if (ledger.kind === 'ok') {
    checks.push({
      id: 'unspent',
      label: VERIFICATION_CHECK_LABELS.unspent,
      status: ledger.spent ? 'fail' : 'pass',
      detail: ledger.spent
        ? 'The daemon lists this VTXO as spent.'
        : 'The daemon lists this VTXO as unspent.',
    });
  } else if (ledger.kind === 'not-found') {
    // 404 on /tachi_vtxo: the daemon has no such VTXO at all.
    checks.push({
      id: 'unspent',
      label: VERIFICATION_CHECK_LABELS.unspent,
      status: 'fail',
      detail: 'The daemon has no VTXO with this id.',
    });
  } else {
    checks.push({
      id: 'unspent',
      label: VERIFICATION_CHECK_LABELS.unspent,
      status: 'unavailable',
      detail: ledger.detail,
    });
  }

  // 2. Receipt matches sender, amount and epoch. The matched receipt also
  // supplies the transfer tx hash for the HAT/RIP checks below, so the
  // candidate is still found on an amount-only match while the epoch is
  // unconfirmed; but the check itself never passes without the epoch
  // comparison, and never matches at all without a wallet identity.
  const receipt = findMatchingReceipt(
    { amountSats: params.amountSats, height: params.epoch },
    params.receipts,
    params.userXOnly,
  );
  if (!params.userXOnly) {
    checks.push({
      id: 'receipt',
      label: VERIFICATION_CHECK_LABELS.receipt,
      status: 'unavailable',
      detail: 'Wallet identity is not available, so the receipt cannot be matched.',
    });
  } else if (params.epoch <= 0) {
    checks.push({
      id: 'receipt',
      label: VERIFICATION_CHECK_LABELS.receipt,
      status: 'unavailable',
      detail: 'Transfer epoch unconfirmed; the receipt cannot be matched on epoch yet.',
    });
  } else if (receipt) {
    checks.push({
      id: 'receipt',
      label: VERIFICATION_CHECK_LABELS.receipt,
      status: 'pass',
      detail: `A receipt on this device matches the sender, amount and epoch ${params.epoch}.`,
    });
  } else {
    checks.push({
      id: 'receipt',
      label: VERIFICATION_CHECK_LABELS.receipt,
      status: 'unavailable',
      detail: 'No receipt stored on this device matches this VTXO.',
    });
  }

  // 3. HAT proof fetched for this VTXO. Needs the transfer tx hash, which
  // only the receipt carries: the daemon exposes no VTXO -> tx link.
  const txHash = receipt?.txHash.toLowerCase();
  let hat: Awaited<ReturnType<typeof fetchHat>> | undefined;
  if (!txHash) {
    checks.push({
      id: 'hat',
      label: VERIFICATION_CHECK_LABELS.hat,
      status: 'unavailable',
      detail: 'Needs the transfer tx hash from its receipt.',
    });
  } else {
    try {
      hat = await fetchHat(txHash, { baseUrl: params.baseUrl, timeoutMs });
      if (hat.vtxoId.toLowerCase() !== vtxoId) {
        checks.push({
          id: 'hat',
          label: VERIFICATION_CHECK_LABELS.hat,
          status: 'fail',
          detail: 'The HAT proof fetched belongs to a different VTXO.',
        });
        hat = undefined;
      } else {
        checks.push({
          id: 'hat',
          label: VERIFICATION_CHECK_LABELS.hat,
          status: 'pass',
          detail: 'HAT proof fetched from the daemon for this VTXO.',
        });
      }
    } catch (err) {
      const mapped = proofFailureToStatus(err);
      checks.push({ id: 'hat', label: VERIFICATION_CHECK_LABELS.hat, ...mapped });
    }
  }

  // 4. HAT present in the RIP epoch chain. Needs the HAT and a committed
  // epoch; a self-proof (window 0) at the transfer's own epoch.
  if (!txHash || !hat) {
    checks.push({
      id: 'rip',
      label: VERIFICATION_CHECK_LABELS.rip,
      status: 'unavailable',
      detail: !txHash
        ? 'Needs the transfer tx hash from its receipt.'
        : 'Needs the HAT proof first.',
    });
  } else if (params.epoch <= 0) {
    checks.push({
      id: 'rip',
      label: VERIFICATION_CHECK_LABELS.rip,
      status: 'unavailable',
      detail: 'Transfer epoch not committed yet.',
    });
  } else {
    try {
      const rip = await fetchRip(txHash, params.epoch, {
        baseUrl: params.baseUrl,
        timeoutMs,
        window: 0,
        clamp: true,
      });
      const link = verifyHatInRip(hat, rip);
      checks.push({
        id: 'rip',
        label: VERIFICATION_CHECK_LABELS.rip,
        status: link.verified ? 'pass' : 'fail',
        detail: link.verified
          ? 'The daemon HAT value appears in the RIP epoch chain.'
          : (link.reason ?? 'HAT proof is not present in the RIP chain.'),
      });
    } catch (err) {
      const mapped = proofFailureToStatus(err);
      checks.push({ id: 'rip', label: VERIFICATION_CHECK_LABELS.rip, ...mapped });
    }
  }

  return {
    vtxoId,
    ...(txHash ? { txHash } : {}),
    checkedAt: Date.now(),
    checks,
    outcome: deriveVerificationOutcome(checks),
  };
}
