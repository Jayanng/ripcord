/**
 * Native Tachi payment requests (fix 5).
 *
 * Built on the daemon's own payment-request protocol (vault-core 0.4.1,
 * TachiTx types 48/49/50), not on a homegrown format:
 *
 *   - create: `buildTachiTxPaymentRequest`, a fee-only ledger spend. The
 *     request ID is the hash of the final signed create tx
 *     (`tachiTxHash`), exactly as the daemon names it.
 *   - pay: `buildTachiTxPaymentRequestPay`, pays `amountSats` to the payee
 *     and settles the request ID.
 *   - cancel: `buildTachiTxPaymentRequestCancel`, fee-only, payee only,
 *     only while the request is open.
 *
 * Reads go to the daemon's own endpoints (`GET /tachi_paymentRequest?id=`
 * and `GET /tachi_listPaymentRequests?payee=`), which vault-core 0.4.1 does
 * NOT wrap, so this module calls them with plain fetch, following the
 * `daemonGetJson` pattern in `health.ts` (string-concat URL join, so a
 * path-prefixed base survives; see `net.ts`).
 *
 * Trust rules, from the Tachi docs:
 * - Take payee and amount from the daemon record, never from whoever sent
 *   you the request ID. The QR amount is a display hint only; `pay`
 *   re-reads the record and refuses when it disagrees.
 * - Anyone can pay an open request. The protocol records the payer but
 *   does not restrict it, so a payee that needs a specific payer must
 *   check `payer` after payment; this module reports it, it cannot
 *   enforce it.
 * - The memo is chosen by the payee and untrusted. It is carried through
 *   as text and must be escaped before rendering.
 * - Status is `open`, `paid`, `cancelled` or `expired` as of the next
 *   block. The daemon is the authority; a local height comparison is
 *   display only and never gates a payment on its own (a rejected pay
 *   costs nothing: the fee is only paid when the tx commits).
 *
 * Money paths mirror `sendTransfer` (payment.ts): coin selection from
 * `getAddressVtxos`, build, `signTachiTx`, `getAccountNonce`, broadcast,
 * `waitForTachiTxCommit`, `mapDaemonError`. Create and cancel are
 * fee-only spends, so they use their own small selector below instead of
 * `selectCoins`, which requires a positive target.
 */

import {
  buildTachiTxPaymentRequest,
  buildTachiTxPaymentRequestPay,
  buildTachiTxPaymentRequestCancel,
  signTachiTx,
  broadcastTachiTx,
  waitForTachiTxCommit,
  getAddressVtxos,
  getAccountNonce,
  tachiTxHash,
  summarizeTachiTxValue,
  type TaprootSigner,
  type TachiTx,
} from '@tachibtc/taurus-vault-core';
import { selectCoins, type SpendableVtxo } from './coinselect.js';
import { RipcordError, RipcordCode, mapDaemonError } from './errors.js';
import { joinDaemonUrl } from './net.js';
import type { TxQueue } from './queue.js';

const READ_TIMEOUT_MS = 10_000;
const LIST_PAGE_LIMIT = 50;
const LIST_MAX_TOTAL = 1000;
const HEX_64_RE = /^[0-9a-fA-F]{64}$/;

export type PaymentRequestStatus = 'open' | 'paid' | 'cancelled' | 'expired';

const REQUEST_STATUSES: readonly string[] = ['open', 'paid', 'cancelled', 'expired'];

export interface PaymentRequestRecord {
  /** Lowercase hex: the hash of the signed create tx. */
  readonly requestId: string;
  /** Lowercase hex x-only key of the payee (the request creator). */
  readonly payee: string;
  readonly amountSats: bigint;
  /** Last Tachi height the request can be paid at; 0 = never expires. */
  readonly expiryHeight: bigint;
  /** Untrusted payee-chosen note. Escape before rendering. */
  readonly memo: string;
  readonly createdHeight: number;
  readonly status: PaymentRequestStatus;
  readonly closedHeight: number | null;
  /** Lowercase hex pay tx hash, once paid. */
  readonly paidTx: string | null;
  /** Lowercase hex x-only key of the payer, once paid. */
  readonly payer: string | null;
  readonly paidAmount: bigint | null;
}

export interface PaymentRequestList {
  readonly requests: readonly PaymentRequestRecord[];
  readonly total: number;
  readonly totalCapped: boolean;
}

/* ------------------------------------------------------------------ */
/* Daemon reads                                                        */
/* ------------------------------------------------------------------ */

async function daemonGet(
  baseUrl: string,
  pathAndQuery: string,
): Promise<{ status: number; text: string; json: unknown }> {
  const url = joinDaemonUrl(baseUrl, pathAndQuery);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
  } catch (err) {
    throw new RipcordError(
      RipcordCode.DAEMON_UNREACHABLE,
      `Payment request read failed: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err, hint: 'Check the daemon URL and network path.' },
    );
  }
  const text = await response.text();
  if (!response.ok) {
    return { status: response.status, text, json: null };
  }
  try {
    return { status: response.status, text, json: JSON.parse(text) as unknown };
  } catch (err) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      'Daemon returned HTTP 200 with a non-JSON payment request body',
      { cause: err },
    );
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `${label} is missing or not an object`);
  }
  return value as Record<string, unknown>;
}

function asHex64(value: unknown, label: string): string {
  if (typeof value !== 'string' || !HEX_64_RE.test(value)) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `${label} must be a 64-character hex string`);
  }
  return value.toLowerCase();
}

function asOptionalHex64(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  return asHex64(value, label);
}

function asSafeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `${label} must be a safe integer`);
  }
  return value;
}

function asNonNegativeSafeInt(value: unknown, label: string): number {
  const n = asSafeInt(value, label);
  if (n < 0) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `${label} must not be negative`);
  }
  return n;
}

function asOptionalSafeInt(value: unknown, label: string): number | null {
  if (value === null || value === undefined) return null;
  return asNonNegativeSafeInt(value, label);
}

function asSats(value: unknown, label: string): bigint {
  const n = asSafeInt(value, label);
  if (n < 0) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `${label} must not be negative`);
  }
  return BigInt(n);
}

function asOptionalSats(value: unknown, label: string): bigint | null {
  if (value === null || value === undefined) return null;
  return asSats(value, label);
}

function asString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `${label} must be a string`);
  }
  return value;
}

/** Strict parse of one daemon payment-request body. Unknown status fails closed. */
export function parsePaymentRequestRecord(json: unknown): PaymentRequestRecord {
  const body = asRecord(json, 'Payment request response');
  const statusRaw = asString(body.status, 'payment request status');
  if (!REQUEST_STATUSES.includes(statusRaw)) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      `Unknown payment request status: ${statusRaw}`,
      { hint: 'The daemon returned a status this wallet does not recognise; it is not treated as open.' },
    );
  }
  return {
    requestId: asHex64(body.request_id, 'payment request request_id'),
    payee: asHex64(body.payee, 'payment request payee'),
    amountSats: asSats(body.amount, 'payment request amount'),
    expiryHeight: asSats(body.expiry_height, 'payment request expiry_height'),
    memo: asString(body.memo, 'payment request memo'),
    createdHeight: asNonNegativeSafeInt(body.created_height, 'payment request created_height'),
    status: statusRaw as PaymentRequestStatus,
    closedHeight: asOptionalSafeInt(body.closed_height, 'payment request closed_height'),
    paidTx: asOptionalHex64(body.paid_tx, 'payment request paid_tx'),
    payer: asOptionalHex64(body.payer, 'payment request payer'),
    paidAmount: asOptionalSats(body.paid_amount, 'payment request paid_amount'),
  };
}

/**
 * One request by ID (the hash of its create tx). Returns null when the
 * daemon has no such request (HTTP 404), never a fabricated record.
 */
export async function fetchPaymentRequest(
  baseUrl: string,
  requestId: string,
): Promise<PaymentRequestRecord | null> {
  if (!HEX_64_RE.test(requestId)) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      'requestId must be a 64-character hex string',
    );
  }
  const { status, text, json } = await daemonGet(baseUrl, `tachi_paymentRequest?id=${requestId.toLowerCase()}`);
  if (status === 404) return null;
  if (status !== 200) {
    throw new RipcordError(
      RipcordCode.UNKNOWN,
      text ? `Payment request read failed (HTTP ${status}): ${text}` : `Payment request read failed (HTTP ${status})`,
    );
  }
  return parsePaymentRequestRecord(json);
}

/**
 * A payee's requests, oldest first. The payee is the x-only key: that is
 * the form the wallet always passes (identity.xOnly) and the form the
 * daemon keys the list by. A taproot address is NOT accepted here: the
 * previous prefix-only check accepted malformed addresses, and an
 * address needs a network to validate, which this read does not have.
 * Pages by limit/offset until the page ends or the daemon total is
 * reached; bounded at the daemon's 1,000 cap so a runaway total cannot
 * loop forever.
 */
export async function listPaymentRequests(
  baseUrl: string,
  payee: string,
): Promise<PaymentRequestList> {
  if (!HEX_64_RE.test(payee)) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      'payee must be a 64-character x-only pubkey hex',
    );
  }
  const requests: PaymentRequestRecord[] = [];
  let total = 0;
  let totalCapped = false;
  let offset = 0;
  for (;;) {
    const { status, text, json } = await daemonGet(
      baseUrl,
      `tachi_listPaymentRequests?payee=${encodeURIComponent(payee)}&limit=${LIST_PAGE_LIMIT}&offset=${offset}`,
    );
    if (status !== 200) {
      throw new RipcordError(
        RipcordCode.UNKNOWN,
        text ? `Payment request list failed (HTTP ${status}): ${text}` : `Payment request list failed (HTTP ${status})`,
      );
    }
    const body = asRecord(json, 'Payment request list response');
    const page = body.payment_requests;
    if (!Array.isArray(page)) {
      throw new RipcordError(RipcordCode.INVALID_FORMAT, 'Payment request list payment_requests must be an array');
    }
    for (const row of page) {
      requests.push(parsePaymentRequestRecord(row));
    }
    total = asNonNegativeSafeInt(body.total, 'payment request list total');
    totalCapped = body.total_capped === true;
    offset += page.length;
    if (page.length < LIST_PAGE_LIMIT) break;
    if (offset >= total && !totalCapped) break;
    if (requests.length >= LIST_MAX_TOTAL) break;
  }
  return { requests, total, totalCapped };
}

/** Current Tachi height (`latest_block_height` from nodeInfo), for expiry display. */
export async function fetchTachiHeight(baseUrl: string): Promise<number> {
  const { status, text, json } = await daemonGet(baseUrl, 'tachi_nodeInfo');
  if (status !== 200) {
    throw new RipcordError(
      RipcordCode.UNKNOWN,
      text ? `Node info read failed (HTTP ${status}): ${text}` : `Node info read failed (HTTP ${status})`,
    );
  }
  const body = asRecord(json, 'Node info response');
  return asNonNegativeSafeInt(body.latest_block_height, 'node info latest_block_height');
}

/* ------------------------------------------------------------------ */
/* QR transport (not a payment protocol)                               */
/* ------------------------------------------------------------------ */

/**
 * The QR carries the native request ID plus the amount as a display hint.
 * `ripcord:request?id=<64-hex>&amount=<sats>`. The amount is a claim, not
 * truth: whoever pays takes payee and amount from the daemon record
 * before signing, and `payPaymentRequest` refuses on a mismatch.
 */
export function buildPaymentRequestUri(args: {
  requestId: string;
  amountSats: bigint;
}): string {
  if (!HEX_64_RE.test(args.requestId)) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, 'requestId must be a 64-character hex string');
  }
  if (args.amountSats <= 0n) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `amountSats must be positive, got ${args.amountSats}`);
  }
  return `ripcord:request?id=${args.requestId.toLowerCase()}&amount=${args.amountSats.toString()}`;
}

/**
 * Parse a pasted request code: the `ripcord:request` URI above, or a bare
 * 64-hex request ID (amount unknown until the daemon record is read).
 * Anything else is rejected, with a hint, rather than guessed at.
 */
export function parsePaymentRequestUri(value: string): {
  requestId: string;
  amountSats: bigint | null;
} {
  const trimmed = value.trim();
  if (HEX_64_RE.test(trimmed)) {
    return { requestId: trimmed.toLowerCase(), amountSats: null };
  }
  const prefix = 'ripcord:request?';
  // The scheme is case-insensitive (RFC 3986 section 3.1) but the path
  // component is case-sensitive (section 6.2.2.1), so only the scheme
  // is lowercased: RIPCORD:request? is accepted, ripcord:REQUEST? is
  // not. The earlier version lowercased the whole prefix.
  const scheme = trimmed.slice(0, 'ripcord:'.length).toLowerCase();
  if (scheme !== 'ripcord:' || !trimmed.slice('ripcord:'.length).startsWith('request?')) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      'Not a payment request code: expected a ripcord:request link or a 64-character request ID',
      { hint: 'Copy the request link or ID from the request screen.' },
    );
  }
  const params = new URLSearchParams(trimmed.slice(prefix.length));
  // A duplicated id or amount is ambiguous: which one is the claim?
  // Refuse rather than silently taking the first. Unknown parameters
  // are ignored for forward compatibility: a future field must not
  // break links minted today, and nothing but id/amount is ever read.
  if (params.getAll('id').length > 1 || params.getAll('amount').length > 1) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      'Payment request link has a duplicated id or amount parameter',
    );
  }
  const id = params.get('id');
  if (!id || !HEX_64_RE.test(id)) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, 'Payment request link is missing a valid id parameter');
  }
  const amountRaw = params.get('amount');
  let amountSats: bigint | null = null;
  if (amountRaw !== null && amountRaw !== '') {
    if (!/^\d+$/.test(amountRaw)) {
      throw new RipcordError(RipcordCode.INVALID_FORMAT, `Payment request link has a non-numeric amount: ${amountRaw}`);
    }
    amountSats = BigInt(amountRaw);
    if (amountSats <= 0n) {
      throw new RipcordError(RipcordCode.INVALID_FORMAT, 'Payment request link amount must be positive');
    }
  }
  return { requestId: id.toLowerCase(), amountSats };
}

/* ------------------------------------------------------------------ */
/* Coin selection                                                      */
/* ------------------------------------------------------------------ */

function daemonOptions(baseUrl: string): {
  baseUrl: string;
  allowInsecureHttp: boolean;
  fetchImpl: typeof fetch;
} {
  const daemonUrl = new URL(baseUrl);
  const allowInsecureHttp =
    daemonUrl.protocol === 'http:' &&
    (daemonUrl.hostname === '127.0.0.1' ||
      daemonUrl.hostname === 'localhost' ||
      daemonUrl.hostname === '::1' ||
      daemonUrl.hostname === '[::1]');
  return { baseUrl, allowInsecureHttp, fetchImpl: globalThis.fetch.bind(globalThis) };
}

async function loadSpendable(
  senderXOnly: string,
  baseUrl: string,
  queue?: TxQueue,
): Promise<SpendableVtxo[]> {
  let vtxoResult;
  try {
    vtxoResult = await getAddressVtxos(senderXOnly, daemonOptions(baseUrl));
  } catch (err) {
    throw mapDaemonError(err);
  }
  return vtxoResult.vtxos.map(v => ({
    id: v.id,
    amountSats: v.amountSats,
    spent: v.spent,
    locked: v.locked,
    localSpentAt: queue?.isReserved(v.id) ? Date.now() : undefined,
    script: v.script,
    owner: v.owner,
  }));
}

/**
 * Fee-only coin selection for create and cancel. `selectCoins` cannot
 * express a zero target, and the ledger-spend builder throws when the
 * inputs exactly cover the fee (no outputs), so the selected total must
 * EXCEED the fee. Smallest-first, so a fee spend does not burn a large
 * note's change into a new VTXO when dust will do.
 */
export function selectFeeInputs(
  vtxos: ReadonlyArray<SpendableVtxo>,
  feeSats: bigint,
  queue?: TxQueue,
): { inputs: readonly SpendableVtxo[]; totalInputSats: bigint } {
  if (feeSats < 1n) {
    throw new Error(`feeSats must be >= 1, got ${feeSats}`);
  }
  const eligible = vtxos
    .filter(v => !v.spent && !v.locked && v.localSpentAt === undefined && !(queue?.isReserved(v.id) ?? false))
    .slice()
    .sort((a, b) => {
      if (a.amountSats < b.amountSats) return -1;
      if (a.amountSats > b.amountSats) return 1;
      return a.id.localeCompare(b.id);
    });
  const inputs: SpendableVtxo[] = [];
  let total = 0n;
  for (const v of eligible) {
    inputs.push(v);
    total += v.amountSats;
    if (total > feeSats) break;
  }
  if (total <= feeSats) {
    throw new Error(
      `Insufficient funds for the fee: have ${total} sats in spendable notes, need more than the ${feeSats}-sat fee`,
    );
  }
  return { inputs, totalInputSats: total };
}

/**
 * Pre-sign balance check on a built ledger spend: the outputs plus the fee
 * must exactly consume the inputs, and the payments must be exactly the
 * expected ones. A signer must check the decoded tx against amounts it
 * fetched itself, never against whoever built the tx.
 */
function assertLedgerSpendBalanced(
  tx: TachiTx,
  inputTotalSats: bigint,
  expectedPayments: ReadonlyArray<{ owner: string; amount: bigint }>,
): void {
  const summary = summarizeTachiTxValue(tx, inputTotalSats);
  if (summary.burnedSats !== 0n) {
    throw new RipcordError(
      RipcordCode.AMOUNT_MISMATCH,
      `Ledger spend burns ${summary.burnedSats?.toString() ?? '?'} sats; refusing to sign`,
    );
  }
  if (summary.payments.length !== expectedPayments.length) {
    throw new RipcordError(
      RipcordCode.AMOUNT_MISMATCH,
      `Ledger spend has ${summary.payments.length} payments, expected ${expectedPayments.length}; refusing to sign`,
    );
  }
  for (let i = 0; i < expectedPayments.length; i += 1) {
    const got = summary.payments[i]!;
    const want = expectedPayments[i]!;
    if (got.owner.toString('hex') !== want.owner.toLowerCase() || got.amount !== want.amount) {
      throw new RipcordError(
        RipcordCode.AMOUNT_MISMATCH,
        'Ledger spend payment does not match the expected payee and amount; refusing to sign',
      );
    }
  }
}

function assertXOnlyHex(value: string, label: string): void {
  if (!HEX_64_RE.test(value)) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `${label} must be a 64-character hex string`);
  }
}

/** UTF-8 byte length of a memo, for the 256-byte daemon limit. */
export function memoUtf8Bytes(memo: string): number {
  return new TextEncoder().encode(memo).length;
}

interface LedgerSpendBase {
  readonly baseUrl: string;
  readonly userSigner: TaprootSigner;
  readonly feeSats?: bigint;
  readonly queue?: TxQueue;
  readonly onInputsSelected?: (vtxoIds: readonly string[]) => void;
}

async function broadcastAndWait(
  signedTx: TachiTx,
  baseUrl: string,
): Promise<{ txHash: string; epoch: number; code: number }> {
  const options = daemonOptions(baseUrl);
  let broadcastResult;
  try {
    broadcastResult = await broadcastTachiTx(signedTx, {
      // Same join as every daemon read: a path-prefixed base (the
      // /signet proxy mount) must survive, and a trailing slash must
      // not double up. String concat here used to bypass it.
      url: joinDaemonUrl(baseUrl, 'tachi_txBroadcastSync'),
      allowInsecureHttp: options.allowInsecureHttp,
      fetchImpl: globalThis.fetch.bind(globalThis),
    });
  } catch (err) {
    throw mapDaemonError(err);
  }
  try {
    const status = await waitForTachiTxCommit(broadcastResult.tendermintTxHash, {
      baseUrl,
      overallTimeoutMs: 120_000,
      allowInsecureHttp: options.allowInsecureHttp,
      fetchImpl: globalThis.fetch.bind(globalThis),
    });
    if (status.code !== 0) {
      throw mapDaemonError(status);
    }
    return { txHash: status.hash, epoch: status.epoch, code: status.code };
  } catch (err) {
    if (err instanceof RipcordError) throw err;
    throw mapDaemonError(err);
  }
}

/* ------------------------------------------------------------------ */
/* Create / pay / cancel                                               */
/* ------------------------------------------------------------------ */

export interface CreatePaymentRequestParams extends LedgerSpendBase {
  /** Payee's x-only pubkey (hex). The payee opens the request. */
  readonly senderXOnly: string;
  readonly amountSats: bigint;
  /** Last Tachi height the request can be paid at; 0 = never expires. */
  readonly expiryHeight?: bigint;
  readonly memo?: string;
}

export interface CreatePaymentRequestResult {
  /** The request ID: hash of the signed create tx. */
  readonly requestId: string;
  readonly txHash: string;
  readonly epoch: number;
  readonly code: number;
}

export async function createPaymentRequest(
  params: CreatePaymentRequestParams,
): Promise<CreatePaymentRequestResult> {
  assertXOnlyHex(params.senderXOnly, 'senderXOnly');
  if (params.amountSats <= 0n) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `amountSats must be positive, got ${params.amountSats}`);
  }
  const expiryHeight = params.expiryHeight ?? 0n;
  if (expiryHeight < 0n) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `expiryHeight must be >= 0, got ${expiryHeight}`);
  }
  const memo = params.memo ?? '';
  if (memoUtf8Bytes(memo) > 256) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      `Memo is ${memoUtf8Bytes(memo)} UTF-8 bytes, over the 256-byte limit`,
    );
  }
  const feeSats = params.feeSats ?? 1n;
  if (feeSats < 1n) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `feeSats must be >= 1, got ${feeSats}`);
  }

  const spendable = await loadSpendable(params.senderXOnly, params.baseUrl, params.queue);
  const selection = selectFeeInputs(spendable, feeSats, params.queue);
  // Reserve the selected notes for the whole sign-and-broadcast window
  // (audit fix): the queue serialises queued tasks, but nothing else
  // stops a concurrent selector from picking these same notes mid-flight.
  // Reserved BEFORE the callback, so a callback cannot observe the ids
  // while they are still unreserved; the callback runs INSIDE the try,
  // so a throwing callback cannot leak the reservation.
  const selectedIds = selection.inputs.map(v => v.id);
  params.queue?.reserve(selectedIds);
  try {
    params.onInputsSelected?.(selectedIds);
    const nonce = await getAccountNonce(
      Buffer.from(params.senderXOnly, 'hex'),
      daemonOptions(params.baseUrl),
    );

    const draft = buildTachiTxPaymentRequest({
      senderXOnly: Buffer.from(params.senderXOnly, 'hex'),
      inputs: selection.inputs.map(v => ({ vtxoId: Buffer.from(v.id, 'hex'), valueSats: v.amountSats })),
      feeSats,
      nonce,
      amountSats: params.amountSats,
      expiryHeight,
      memo,
    });
    assertLedgerSpendBalanced(draft, selection.totalInputSats, []);

    const signedTx = await signTachiTx(draft, params.userSigner);
    const requestId = tachiTxHash(signedTx).toString('hex');
    const committed = await broadcastAndWait(signedTx, params.baseUrl);
    if (committed.txHash.toLowerCase() !== requestId) {
      throw new RipcordError(
        RipcordCode.UNKNOWN,
        'The daemon named the create tx by a different hash than the request ID; refusing to report it as created',
        { hint: 'The request may still exist under the daemon hash; check the daemon before retrying.' },
      );
    }
    return { requestId, txHash: committed.txHash, epoch: committed.epoch, code: committed.code };
  } finally {
    params.queue?.release(selectedIds);
  }
}

export interface PayPaymentRequestParams extends LedgerSpendBase {
  readonly requestId: string;
  /** Payer's x-only pubkey (hex). Must not be the payee. */
  readonly payerXOnly: string;
  /**
   * Expected amount from the QR claim, when the payer has one. When given
   * it must equal the daemon amount exactly, or the pay is refused.
   */
  readonly expectedAmountSats?: bigint;
}

export interface PayPaymentRequestResult {
  readonly txHash: string;
  readonly epoch: number;
  readonly code: number;
  readonly paidAmountSats: bigint;
  /** Lowercase hex x-only key of the payee that was paid. */
  readonly payee: string;
}

export async function payPaymentRequest(
  params: PayPaymentRequestParams,
): Promise<PayPaymentRequestResult> {
  assertXOnlyHex(params.requestId, 'requestId');
  assertXOnlyHex(params.payerXOnly, 'payerXOnly');
  const feeSats = params.feeSats ?? 1n;
  if (feeSats < 1n) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `feeSats must be >= 1, got ${feeSats}`);
  }

  // The daemon record is the truth: payee, amount, and status all come
  // from it, never from whoever sent the request ID.
  const record = await fetchPaymentRequest(params.baseUrl, params.requestId);
  if (!record) {
    throw new RipcordError(
      RipcordCode.TX_NOT_FOUND,
      'No payment request with this ID exists on the daemon',
      { hint: 'Check the request ID: it may be mistyped, or the request was never created.' },
    );
  }
  if (record.status === 'expired') {
    throw new RipcordError(
      RipcordCode.PAYMENT_REQUEST_EXPIRED,
      `Payment request expired at Tachi height ${record.expiryHeight.toString()}`,
      { hint: 'An expired request cannot be paid. Ask the payee for a new one.' },
    );
  }
  if (record.status !== 'open') {
    throw new RipcordError(
      RipcordCode.PAYMENT_REQUEST_NOT_OPEN,
      `Payment request is ${record.status} and cannot be paid`,
      { hint: 'Only an open request can be paid.' },
    );
  }
  if (record.payee === params.payerXOnly.toLowerCase()) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      'You are the payee of this request: you cannot pay your own request',
    );
  }
  if (params.expectedAmountSats !== undefined && params.expectedAmountSats !== record.amountSats) {
    throw new RipcordError(
      RipcordCode.AMOUNT_MISMATCH,
      `The request asks for ${record.amountSats.toString()} sats, not the ${params.expectedAmountSats.toString()} sats in the link; refusing to pay`,
      { hint: 'The link disagrees with the daemon record. Pay only the daemon amount, or do not pay.' },
    );
  }

  const spendable = await loadSpendable(params.payerXOnly, params.baseUrl, params.queue);
  const selection = selectCoins(spendable, record.amountSats, feeSats);
  // Reserve the selected notes for the whole sign-and-broadcast window
  // (audit fix): see createPaymentRequest. Reserved before the callback,
  // and the callback runs inside the try so it cannot leak the reservation.
  const selectedIds = selection.inputs.map(v => v.id);
  params.queue?.reserve(selectedIds);
  try {
    params.onInputsSelected?.(selectedIds);
    const nonce = await getAccountNonce(
      Buffer.from(params.payerXOnly, 'hex'),
      daemonOptions(params.baseUrl),
    );

    const draft = buildTachiTxPaymentRequestPay({
      senderXOnly: Buffer.from(params.payerXOnly, 'hex'),
      inputs: selection.inputs.map(v => ({ vtxoId: Buffer.from(v.id, 'hex'), valueSats: v.amountSats })),
      to: Buffer.from(record.payee, 'hex'),
      amountSats: record.amountSats,
      requestId: Buffer.from(record.requestId, 'hex'),
      feeSats,
      nonce,
    });
    assertLedgerSpendBalanced(draft, selection.totalInputSats, [
      { owner: record.payee, amount: record.amountSats },
    ]);

    const signedTx = await signTachiTx(draft, params.userSigner);
    const committed = await broadcastAndWait(signedTx, params.baseUrl);
    return {
      txHash: committed.txHash,
      epoch: committed.epoch,
      code: committed.code,
      paidAmountSats: record.amountSats,
      payee: record.payee,
    };
  } finally {
    params.queue?.release(selectedIds);
  }
}

export interface CancelPaymentRequestParams extends LedgerSpendBase {
  readonly requestId: string;
  /** Payee's x-only pubkey (hex). Only the payee can cancel. */
  readonly senderXOnly: string;
}

export interface CancelPaymentRequestResult {
  readonly txHash: string;
  readonly epoch: number;
  readonly code: number;
}

export async function cancelPaymentRequest(
  params: CancelPaymentRequestParams,
): Promise<CancelPaymentRequestResult> {
  assertXOnlyHex(params.requestId, 'requestId');
  assertXOnlyHex(params.senderXOnly, 'senderXOnly');
  const feeSats = params.feeSats ?? 1n;
  if (feeSats < 1n) {
    throw new RipcordError(RipcordCode.INVALID_FORMAT, `feeSats must be >= 1, got ${feeSats}`);
  }

  const record = await fetchPaymentRequest(params.baseUrl, params.requestId);
  if (!record) {
    throw new RipcordError(
      RipcordCode.TX_NOT_FOUND,
      'No payment request with this ID exists on the daemon',
    );
  }
  if (record.payee !== params.senderXOnly.toLowerCase()) {
    throw new RipcordError(
      RipcordCode.NOT_OWNER,
      'Only the payee can cancel a payment request',
      { hint: 'This request belongs to a different key.' },
    );
  }
  if (record.status !== 'open') {
    throw new RipcordError(
      RipcordCode.PAYMENT_REQUEST_NOT_OPEN,
      `Payment request is ${record.status} and cannot be cancelled`,
      { hint: 'Only an open request can be cancelled.' },
    );
  }

  const spendable = await loadSpendable(params.senderXOnly, params.baseUrl, params.queue);
  const selection = selectFeeInputs(spendable, feeSats, params.queue);
  // Reserve the selected notes for the whole sign-and-broadcast window
  // (audit fix): see createPaymentRequest. Reserved before the callback,
  // and the callback runs inside the try so it cannot leak the reservation.
  const selectedIds = selection.inputs.map(v => v.id);
  params.queue?.reserve(selectedIds);
  try {
    params.onInputsSelected?.(selectedIds);
    const nonce = await getAccountNonce(
      Buffer.from(params.senderXOnly, 'hex'),
      daemonOptions(params.baseUrl),
    );

    const draft = buildTachiTxPaymentRequestCancel({
      senderXOnly: Buffer.from(params.senderXOnly, 'hex'),
      inputs: selection.inputs.map(v => ({ vtxoId: Buffer.from(v.id, 'hex'), valueSats: v.amountSats })),
      requestId: Buffer.from(record.requestId, 'hex'),
      feeSats,
      nonce,
    });
    assertLedgerSpendBalanced(draft, selection.totalInputSats, []);

    const signedTx = await signTachiTx(draft, params.userSigner);
    return broadcastAndWait(signedTx, params.baseUrl);
  } finally {
    params.queue?.release(selectedIds);
  }
}
