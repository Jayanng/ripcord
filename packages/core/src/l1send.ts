/**
 * L1 send: spend plain Bitcoin from the user's p2wpkh L1 wallet to a
 * native SegWit (P2WPKH) address.
 *
 * This is the other half of the Send screen. VTXO sends stay in payment.ts
 * and keep their daemon fee; this module never touches the daemon fee, the
 * Fund screen's deposit estimate, or the deposit's changeAddress override.
 *
 * Money path, following the deposit's proven pattern (deposit.ts):
 *   assessL1Send  - read-only except sync. Builds the p2wpkh wallet the
 *                   same way depositFromMnemonic does, syncs it inside
 *                   withScanBusyRetry, takes the live fee rate from the
 *                   node via estimateFeeRateTagged (6 blocks, fallback
 *                   2 sat/vB), and runs the SDK's own selectCoins over
 *                   the synced UTXO set. The fee it returns is the exact
 *                   fee the send will charge if the UTXO set does not
 *                   change in between; the screen still labels it
 *                   estimated.
 *   sendL1FromMnemonic - same wallet build and sync, then
 *                   userWallet.send, then the exact fee is derived from
 *                   the broadcast transaction (decoded with
 *                   getrawtransaction, inputs matched against the
 *                   pre-send UTXO snapshot, fee = sum(inputs) -
 *                   sum(outputs)). If derivation fails the assessed fee
 *                   is used instead and labelled estimated on the
 *                   success screen; a guessed fee is never presented
 *                   as exact.
 *
 * Limits (v1, per the design in ~/workspace/ripcord-l1-send-plan.md):
 * P2WPKH destinations only (the SDK's inferAddressType accepts nothing
 * else); amount floor 1000 sats; one fee rate, no tiers; no RBF bump UI;
 * no batching; no coin control; vault funding UTXOs are P2TR at the vault
 * address, outside the p2wpkh account set, so they can never be selected.
 * No receipt is stored for L1 sends and no vault is required.
 */
import * as agg from '@tachibtc/taurus-wallet-aggregator';
import type { Utxo } from '@tachibtc/taurus-wallet-aggregator';
import * as btc from 'bitcoinjs-lib';
import { DEFAULT_NETWORK, networkConfig, type TachiNetwork } from './networks.js';
import { RipcordError, RipcordCode } from './errors.js';
import { withScanBusyRetry } from './net.js';
import { useProxyAwareTaurusRpc } from './deposit.js';

/** The SDK's dust floor (SAFE_DUST_THRESHOLD_SATS): amounts below this are rejected. */
export const L1_SEND_MIN_SATS = 1000n;
/** Fee-rate target: the node estimate for confirmation within this many blocks. */
export const L1_SEND_FEE_TARGET_BLOCKS = 6;
/** Fallback fee rate when the node cannot answer: the repo's verified rate, the same value the deposit uses. */
export const L1_SEND_FALLBACK_FEE_RATE_SAT_VB = 2;
/**
 * Ceiling for a trusted node fee estimate. This wallet only runs on
 * signet and regtest, where real fees are ~1-2 sat/vB; anything above
 * 100 sat/vB is a broken estimator, not a real market (the signet node
 * returned 1999 sat/vB live on 2026-12-08). Limit: if a mainnet build
 * ever comes, this ceiling must be revisited.
 */
export const L1_SEND_MAX_FEE_RATE_SAT_VB = 100;

/**
 * Sanity-check a node fee rate before it can ever reach Wallet.send.
 * Returns the rate unchanged with its source when 1 <= rate <= 100;
 * anything else (absurd high, below 1, non-finite) returns the fallback
 * 2 sat/vB labelled 'fallback'. Fallback, not clamp: when the node's
 * estimate is untrustworthy, do not trust it at all; clamping to 100
 * would still charge up to ~14,100 sats on signet.
 */
export function sanitizeL1FeeRate(
  satPerVb: number,
  source: L1FeeSource = 'node',
  fallbackSatVb: number = L1_SEND_FALLBACK_FEE_RATE_SAT_VB,
): { satPerVb: number; source: L1FeeSource } {
  // The fallback itself must be a sane rate (audit fix): a caller-supplied
  // fallback of 1999 (or 0, NaN, Infinity) must never become the rate we
  // send at, so an invalid fallback falls back to the constant 2 sat/vB.
  const safeFallback =
    Number.isFinite(fallbackSatVb) &&
    fallbackSatVb >= 1 &&
    fallbackSatVb <= L1_SEND_MAX_FEE_RATE_SAT_VB
      ? fallbackSatVb
      : L1_SEND_FALLBACK_FEE_RATE_SAT_VB;
  if (Number.isFinite(satPerVb) && satPerVb >= 1 && satPerVb <= L1_SEND_MAX_FEE_RATE_SAT_VB) {
    return { satPerVb, source };
  }
  return { satPerVb: safeFallback, source: 'fallback' };
}

/**
 * Pure fee-vs-amount guard for the review gate: 'refuse' when the fee is
 * at least the amount (never pay as much in fees as the recipient gets),
 * 'warn' when it is at least half the amount, 'ok' otherwise. The floor
 * case is respected: a 1,000-sat send at the 2 sat/vB fallback pays
 * ~282 sats (28%), which is 'ok', not a warning.
 */
export function checkL1FeeAgainstAmount(feeSats: bigint, amountSats: bigint): 'ok' | 'warn' | 'refuse' {
  if (feeSats >= amountSats) return 'refuse';
  if (feeSats * 2n >= amountSats) return 'warn';
  return 'ok';
}

export const L1_P2WPKH_ONLY_MESSAGE =
  'L1 send supports native SegWit (bc1q) addresses only for now';

export type L1FeeSource = 'node' | 'fallback';

/** Minimal wallet surface assess/send need: the real agg.Wallet satisfies it, and tests inject a fake. */
export interface L1WalletLike {
  readonly utxos: readonly Utxo[];
  readonly balance: { readonly confirmed: bigint; readonly unconfirmed: bigint; readonly total: bigint };
  sync(): Promise<void>;
  send(opts: { to: string; amount: bigint; feeRate: number }): Promise<{ txid: string }>;
}

/** Minimal RPC surface fee derivation needs: the real BitcoinCoreRpcClient satisfies it. */
export interface L1RpcLike {
  call<T>(method: string, params?: readonly unknown[]): Promise<T>;
}

export interface L1SendDeps {
  /**
   * Test seam (and only a test seam in production): build the synced
   * p2wpkh wallet and its RPC client. Defaults to the real deposit-style
   * build below. The injected wallet is still synced inside assess/send.
   */
  openWallet?: (params: {
    mnemonic: string;
    network: TachiNetwork;
    rpcBaseUrl: string;
    onScanBusy?: (attempt: number) => void;
  }) => Promise<{ wallet: L1WalletLike; rpc: L1RpcLike }>;
}

/**
 * True when the address is a native SegWit v0 P2WPKH address on the network:
 * script length 22, version 0, 20-byte program. This is the same test the
 * SDK's inferAddressType uses, so anything this accepts, Wallet.send
 * accepts, and anything it rejects, Wallet.send rejects.
 */
export function isP2wpkhAddress(address: string, network: TachiNetwork = DEFAULT_NETWORK): boolean {
  try {
    const script = btc.address.toOutputScript(address, networkConfig(network).bitcoinjsNetwork);
    return script.length === 22 && script[0] === 0 && script[1] === 20;
  } catch {
    return false;
  }
}

/**
 * Map the aggregator's send errors to RipcordError with friendly hints.
 * Verified against the shipped SDK (dist/index.d.ts + dist/index.js):
 * InsufficientFundsError carries bigint `available` + `required`;
 * InvalidAmountError / InvalidAddressError / FeeRateError are WalletError
 * subclasses with a string `code` and message. Matching is by class first
 * and by error `name` as a fallback (the same class can arrive through a
 * second copy of the package), walking the cause chain the way
 * readInsufficientFunds in deposit.ts does. Anything unmapped is rethrown
 * untouched: unknown failures must not be relabelled.
 */
export function mapL1SendError(err: unknown): unknown {
  if (err instanceof RipcordError) return err;
  let node: unknown = err;
  for (let depth = 0; node && depth < 4; depth += 1) {
    if (node instanceof Error) {
      const name = node.name;
      const fields = node as Error & { available?: unknown; required?: unknown };
      const numeric = (v: unknown): bigint | null =>
        typeof v === 'bigint' ? v : typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v) ? BigInt(v) : null;
      if (node instanceof agg.InsufficientFundsError || name === 'InsufficientFundsError') {
        const available = numeric(fields.available);
        const required = numeric(fields.required);
        return new RipcordError(
          RipcordCode.INSUFFICIENT_FUNDS,
          available !== null && required !== null
            ? `Insufficient L1 funds: ${available.toString()} sats available, ${required.toString()} sats needed (amount plus fee)`
            : 'Insufficient L1 funds for this send',
          { cause: err, hint: 'Receive more sats on L1, or send a smaller amount.' },
        );
      }
      if (node instanceof agg.InvalidAmountError || name === 'InvalidAmountError') {
        return new RipcordError(
          RipcordCode.AMOUNT_MISMATCH,
          'Amount must be at least 1,000 sats',
          { cause: err, hint: 'L1 sends have a 1,000-sat floor: smaller amounts are dust the network will not relay.' },
        );
      }
      if (node instanceof agg.InvalidAddressError || name === 'InvalidAddressError') {
        const p2wpkhOnly = /only p2wpkh/i.test(node.message);
        return new RipcordError(
          RipcordCode.INVALID_FORMAT,
          p2wpkhOnly ? L1_P2WPKH_ONLY_MESSAGE : `Invalid recipient address: ${node.message}`,
          {
            cause: err,
            hint: p2wpkhOnly
              ? 'Send to a native SegWit (bc1q) address, such as another Ripcord wallet\u2019s L1 address.'
              : 'Check the recipient address character by character.',
          },
        );
      }
      if (node instanceof agg.FeeRateError || name === 'FeeRateError') {
        return new RipcordError(
          RipcordCode.FEE_TOO_LOW,
          'Fee rate too low for an L1 send',
          { cause: err, hint: 'The fee rate must be at least 1 sat/vB. Try again: the rate is re-read from the node.' },
        );
      }
    }
    node = (node as { cause?: unknown; originalError?: unknown }).cause
      ?? (node as { originalError?: unknown }).originalError;
  }
  return err;
}

function validateL1SendRequest(params: {
  to: string;
  amountSats: bigint;
  network: TachiNetwork;
  ownAddresses?: readonly string[];
}): void {
  const to = params.to.trim();
  if (params.amountSats < L1_SEND_MIN_SATS) {
    throw new RipcordError(
      RipcordCode.AMOUNT_MISMATCH,
      'Amount must be at least 1,000 sats',
      { hint: 'L1 sends have a 1,000-sat floor: smaller amounts are dust the network will not relay.' },
    );
  }
  if ((params.ownAddresses ?? []).some(a => a.trim().toLowerCase() === to.toLowerCase())) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      'This is one of your own addresses. Sending to yourself burns a fee for nothing.',
      { hint: 'Pick the recipient wallet\u2019s L1 address instead.' },
    );
  }
  if (!isP2wpkhAddress(to, params.network)) {
    throw new RipcordError(
      RipcordCode.INVALID_FORMAT,
      L1_P2WPKH_ONLY_MESSAGE,
      { hint: 'Send to a native SegWit (bc1q) address, such as another Ripcord wallet\u2019s L1 address.' },
    );
  }
}

/**
 * Live fee rate from the node, never the daemon: estimateFeeRateTagged
 * calls estimatesmartfee on the Bitcoin RPC client. The SDK's own
 * implementation rethrows transport errors (RpcTransportError) instead of
 * falling back, and returns the fallback only for other failures or a
 * missing feerate, so this wrapper catches everything and returns the
 * fallback rate labelled as such. The node's estimate itself is then
 * sanitized: the signet node returned 1999 sat/vB live on 2026-12-08,
 * so any rate outside 1..100 sat/vB falls back to 2 sat/vB instead of
 * being trusted (see sanitizeL1FeeRate).
 */
export async function estimateL1FeeRate(
  rpc: L1RpcLike,
  targetBlocks: number = L1_SEND_FEE_TARGET_BLOCKS,
  fallbackSatVb: number = L1_SEND_FALLBACK_FEE_RATE_SAT_VB,
): Promise<{ satPerVb: number; source: L1FeeSource }> {
  // The catch branch returns this fallback directly, so it is validated
  // here too (audit fix): an invalid caller-supplied fallback can never
  // become the rate, on the error path any more than on the sanitize path.
  const safeFallback =
    Number.isFinite(fallbackSatVb) &&
    fallbackSatVb >= 1 &&
    fallbackSatVb <= L1_SEND_MAX_FEE_RATE_SAT_VB
      ? fallbackSatVb
      : L1_SEND_FALLBACK_FEE_RATE_SAT_VB;
  try {
    const estimate = await agg.estimateFeeRateTagged(
      rpc as unknown as Parameters<typeof agg.estimateFeeRateTagged>[0],
      targetBlocks,
      safeFallback,
    );
    return sanitizeL1FeeRate(estimate.satPerVb, estimate.source, safeFallback);
  } catch {
    return { satPerVb: safeFallback, source: 'fallback' };
  }
}

async function openRealL1Wallet(params: {
  mnemonic: string;
  network: TachiNetwork;
  rpcBaseUrl: string;
  onScanBusy?: (attempt: number) => void;
}): Promise<{ wallet: L1WalletLike; rpc: L1RpcLike }> {
  // Same wallet-build pattern as depositFromMnemonic: proxy-aware RPC,
  // fromMnemonic, p2wpkh account, sync inside the scan-busy retry. The
  // deposit's changeAddress override is EXPLICITLY NOT applied here:
  // change goes to the wallet's own change address by default.
  useProxyAwareTaurusRpc(params.rpcBaseUrl, params.network);
  const boundFetch = globalThis.fetch.bind(globalThis);
  const rpcClient = new agg.BitcoinCoreRpcClient({ url: params.rpcBaseUrl, fetchImpl: boundFetch });
  const aggregator = await agg.WalletAggregator.fromMnemonic(params.mnemonic, {
    network: params.network,
    rpc: rpcClient,
  });
  const userWallet = aggregator.addAccount({ addressType: 'p2wpkh' });
  await withScanBusyRetry(() => userWallet.sync(), { onBusyRetry: params.onScanBusy });
  return { wallet: userWallet, rpc: rpcClient };
}

export interface L1BalanceProbe {
  /** Synced p2wpkh account balance (receive + change addresses), not the home L1 figure. */
  availableSats: bigint;
  feeRateSatVb: number;
  feeSource: L1FeeSource;
  /** Largest amount a Max tap can send without overspending, or null when nothing above the floor fits. */
  maxSats: bigint | null;
}

/**
 * Lightweight balance probe for the L1 rail: sync the p2wpkh wallet and
 * report the sendable balance plus the Max amount, without assessing any
 * particular send. The UI calls this on entry so "Available on L1" is
 * shown before the user types an amount.
 */
export async function probeL1Balance(
  params: {
    mnemonic: string;
    network: TachiNetwork;
    rpcBaseUrl: string;
    onScanBusy?: (attempt: number) => void;
  },
  deps: L1SendDeps = {},
): Promise<L1BalanceProbe> {
  const open = deps.openWallet ?? openRealL1Wallet;
  let wallet: L1WalletLike;
  let rpc: L1RpcLike;
  try {
    ({ wallet, rpc } = await open({
      mnemonic: params.mnemonic,
      network: params.network,
      rpcBaseUrl: params.rpcBaseUrl,
      onScanBusy: params.onScanBusy,
    }));
  } catch (err) {
    throw mapL1SendError(err);
  }
  const fee = await estimateL1FeeRate(rpc);
  return {
    availableSats: wallet.balance.total,
    feeRateSatVb: fee.satPerVb,
    feeSource: fee.source,
    maxSats: maxL1SendAmount(wallet.utxos, fee.satPerVb),
  };
}

export interface L1SendAssessment {
  /** Synced p2wpkh account balance (receive + change addresses), not the home L1 figure. */
  availableSats: bigint;
  feeSats: bigint;
  feeRateSatVb: number;
  feeSource: L1FeeSource;
  vsize: number;
  inputs: readonly Utxo[];
  changeSats: bigint;
  /** Amount plus fee: the total taken from L1. */
  totalSats: bigint;
  /** Largest amount a Max tap can send without overspending, or null when nothing above the floor fits. */
  maxSats: bigint | null;
}

export interface AssessL1SendParams {
  mnemonic: string;
  network: TachiNetwork;
  rpcBaseUrl: string;
  to: string;
  amountSats: bigint;
  /** The user's own addresses (L1, user-key, vaults): sending to one of them is blocked. */
  ownAddresses?: readonly string[];
  /** Fires on every scan-busy retry (1-based attempt), so a UI can show a waiting state. */
  onScanBusy?: (attempt: number) => void;
}

/**
 * Read-only except sync (never broadcasts). Runs the SDK's own selectCoins
 * over the synced UTXO set, so the fee is the exact fee the send will
 * charge if the set does not change in between.
 */
export async function assessL1Send(
  params: AssessL1SendParams,
  deps: L1SendDeps = {},
): Promise<L1SendAssessment> {
  validateL1SendRequest(params);
  const open = deps.openWallet ?? openRealL1Wallet;
  let wallet: L1WalletLike;
  let rpc: L1RpcLike;
  try {
    ({ wallet, rpc } = await open({
      mnemonic: params.mnemonic,
      network: params.network,
      rpcBaseUrl: params.rpcBaseUrl,
      onScanBusy: params.onScanBusy,
    }));
  } catch (err) {
    throw mapL1SendError(err);
  }
  const fee = await estimateL1FeeRate(rpc);
  let selection: agg.CoinSelectionResult;
  try {
    selection = agg.selectCoins({
      utxos: wallet.utxos,
      amountSats: params.amountSats,
      feeRate: fee.satPerVb,
      inputAddressType: 'p2wpkh',
      outputAddressType: 'p2wpkh',
    });
  } catch (err) {
    throw mapL1SendError(err);
  }
  const availableSats = wallet.balance.total;
  return {
    availableSats,
    feeSats: selection.feeSats,
    feeRateSatVb: fee.satPerVb,
    feeSource: fee.source,
    vsize: selection.vsize,
    inputs: selection.inputs,
    changeSats: selection.changeSats,
    totalSats: params.amountSats + selection.feeSats,
    maxSats: maxL1SendAmount(wallet.utxos, fee.satPerVb),
  };
}

/**
 * Max = total balance minus the all-inputs fee estimate (vsize with every
 * UTXO as an input, 2 outputs first, then 1 output for the no-change case),
 * validated by running the SDK's own selection on the result. The candidate
 * is conservative: selection for it uses no more inputs than the all-inputs
 * estimate, so the real fee can only come in lower. Returns null when the
 * result is below the 1,000-sat floor.
 */
export function maxL1SendAmount(utxos: readonly Utxo[], feeRateSatVb: number): bigint | null {
  const total = utxos.reduce((sum, u) => sum + u.valueSats, 0n);
  if (total <= 0n || utxos.length === 0) return null;
  const candidates: bigint[] = [];
  for (const outputCount of [2, 1]) {
    const vsize = agg.estimateVsize(
      'p2wpkh',
      outputCount === 2 ? ['p2wpkh', 'p2wpkh'] : ['p2wpkh'],
      utxos.length,
    );
    candidates.push(total - BigInt(Math.ceil(vsize * feeRateSatVb)));
  }
  // Both shapes are valid candidates and the no-change shape is the
  // larger amount: evaluate both and return the largest that selects,
  // instead of returning the first (smaller) one that happens to pass.
  const valid: bigint[] = [];
  for (const candidate of candidates) {
    if (candidate < L1_SEND_MIN_SATS) continue;
    try {
      agg.selectCoins({
        utxos,
        amountSats: candidate,
        feeRate: feeRateSatVb,
        inputAddressType: 'p2wpkh',
        outputAddressType: 'p2wpkh',
      });
      valid.push(candidate);
    } catch {
      // Selection failed for this candidate (not enough to cover it plus
      // its fee): try the other output shape, then give up.
    }
  }
  return valid.length > 0 ? valid.reduce((a, b) => (a > b ? a : b)) : null;
}

interface DecodedL1Tx {
  txid?: unknown;
  vin?: ReadonlyArray<{ txid?: unknown; vout?: unknown }>;
  vout?: ReadonlyArray<{ value?: unknown; scriptPubKey?: { hex?: unknown } }>;
}

function btcToSats(value: unknown): bigint | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const sats = Math.round(value * 100_000_000);
  return Number.isSafeInteger(sats) ? BigInt(sats) : null;
}

/**
 * Exact fee from the broadcast transaction: fee = sum(inputs) -
 * sum(outputs), with each input's value taken from the pre-send UTXO
 * snapshot (never trusted from the node). Returns null when the decoded
 * tx cannot be verified: a missing input in the snapshot, a malformed
 * output value, a txid mismatch, a non-positive fee, or (when the node
 * supplies script hexes) no output paying the destination. A null here
 * means "fall back to the assessed fee", never "guess".
 */
export function deriveL1SendFee(
  decoded: DecodedL1Tx,
  snapshot: ReadonlyMap<string, Utxo>,
  amountSats: bigint,
  to: string,
  network: TachiNetwork = DEFAULT_NETWORK,
  expectedTxid: string,
): { feeSats: bigint; changeSats: bigint; inputs: readonly Utxo[] } | null {
  // The decoded tx must identify itself as the broadcast tx: a missing
  // or mismatched txid is unverifiable, never an exact fee.
  if (
    typeof decoded.txid !== 'string' ||
    !/^[0-9a-fA-F]{64}$/.test(decoded.txid) ||
    decoded.txid.toLowerCase() !== expectedTxid.toLowerCase()
  ) {
    return null;
  }
  const vins = decoded.vin;
  const vouts = decoded.vout;
  if (!Array.isArray(vins) || vins.length === 0 || !Array.isArray(vouts) || vouts.length === 0) return null;
  // Wallet.send builds exactly one destination output plus an optional
  // change output. Anything else is not our transaction shape.
  if (vouts.length > 2) return null;
  const inputs: Utxo[] = [];
  let sumInputs = 0n;
  // A valid Bitcoin transaction cannot contain the same outpoint twice;
  // the decoded data is untrusted RPC output, so enforce that here
  // instead of counting a duplicated UTXO twice into the fee.
  const seenInputs = new Set<string>();
  for (const vin of vins) {
    if (typeof vin.txid !== 'string' || typeof vin.vout !== 'number' || !Number.isInteger(vin.vout) || vin.vout < 0) return null;
    const key = `${vin.txid}:${vin.vout}`;
    if (seenInputs.has(key)) return null;
    seenInputs.add(key);
    const utxo = snapshot.get(key);
    if (!utxo) return null;
    inputs.push(utxo);
    sumInputs += utxo.valueSats;
  }
  let sumOutputs = 0n;
  let sawScriptHex = false;
  let destinationOutputCount = 0;
  let destinationValueSats: bigint | null = null;
  let destinationScriptHex: string | null = null;
  try {
    destinationScriptHex = Buffer.from(
      btc.address.toOutputScript(to, networkConfig(network).bitcoinjsNetwork),
    ).toString('hex');
  } catch {
    destinationScriptHex = null;
  }
  if (destinationScriptHex === null) return null;
  for (const vout of vouts) {
    const valueSats = btcToSats(vout.value);
    if (valueSats === null) return null;
    sumOutputs += valueSats;
    const hex = vout.scriptPubKey?.hex;
    if (typeof hex === 'string' && hex.length > 0) {
      sawScriptHex = true;
      if (hex.toLowerCase() === destinationScriptHex.toLowerCase()) {
        destinationOutputCount += 1;
        destinationValueSats = valueSats;
      }
    }
  }
  // The fee is only exact when the decoded tx pays the requested amount
  // to the destination exactly once. A destination output paying less
  // (with the shortfall hiding in another output) must not be reported
  // as an exact fee: that is a malformed or tampered response.
  if (sawScriptHex) {
    if (destinationOutputCount !== 1 || destinationValueSats !== amountSats) return null;
  }
  const feeSats = sumInputs - sumOutputs;
  if (feeSats <= 0n) return null;
  const changeSats = sumInputs - amountSats - feeSats;
  if (changeSats < 0n) return null;
  return { feeSats, changeSats, inputs };
}

export interface L1SendResult {
  txid: string;
  feeSats: bigint;
  /** True when the fee was derived from the broadcast tx; false when it fell back to the assessed fee. */
  feeExact: boolean;
  feeRateSatVb: number;
  feeSource: L1FeeSource;
  changeSats: bigint;
  inputs: readonly Utxo[];
}

export interface SendL1FromMnemonicParams {
  mnemonic: string;
  network: TachiNetwork;
  rpcBaseUrl: string;
  to: string;
  amountSats: bigint;
  /** Fee rate from a prior assess (the reviewed rate). Estimated live when omitted. */
  feeRateSatVb?: number;
  /** Where feeRateSatVb came from, when the caller assessed it. Defaults to 'node'. */
  feeSource?: L1FeeSource;
  /**
   * The selection the user reviewed (from assessL1Send). When given, the
   * send re-runs selection over the freshly synced set inside the queue
   * and refuses to broadcast unless the fee and inputs still match: a
   * changed wallet means the reviewed fee and remaining balance are
   * stale, so the user reviews again instead of paying a different fee.
   */
  expectedSelection?: { feeSats: bigint; inputs: readonly Utxo[] };
  ownAddresses?: readonly string[];
  onScanBusy?: (attempt: number) => void;
}

/**
 * Broadcast an L1 send and report the exact fee. The caller (the UI)
 * runs this whole step inside wallet.txQueue.enqueue, so two sends can
 * never select the same UTXOs.
 */
export async function sendL1FromMnemonic(
  params: SendL1FromMnemonicParams,
  deps: L1SendDeps = {},
): Promise<L1SendResult> {
  validateL1SendRequest(params);
  const open = deps.openWallet ?? openRealL1Wallet;
  let wallet: L1WalletLike;
  let rpc: L1RpcLike;
  try {
    ({ wallet, rpc } = await open({
      mnemonic: params.mnemonic,
      network: params.network,
      rpcBaseUrl: params.rpcBaseUrl,
      onScanBusy: params.onScanBusy,
    }));
  } catch (err) {
    throw mapL1SendError(err);
  }
  // Snapshot the UTXO set after sync, before broadcast: fee derivation
  // matches the broadcast tx's inputs against exactly this set.
  const snapshot = new Map<string, Utxo>(
    wallet.utxos.map(u => [`${u.txid}:${u.vout}`, u] as const),
  );
  // A caller-provided rate is sanitized as defence in depth, so no code
  // path can ever hand Wallet.send an absurd rate: in practice the
  // reviewed rate came from assess (already capped), so this is a no-op
  // guard. sanitizeL1FeeRate guarantees a finite rate >= 1 sat/vB, so
  // Wallet.send can never throw FeeRateError from the rate itself.
  const fee =
    params.feeRateSatVb !== undefined
      ? sanitizeL1FeeRate(params.feeRateSatVb, params.feeSource ?? 'node')
      : await estimateL1FeeRate(rpc);
  // Fee-vs-amount guard, enforced in core before broadcast (audit fix):
  // the review gate refuses fee >= amount, and no caller may reach
  // Wallet.send without the same check. A 1,000-sat send at the permitted
  // 100 sat/vB rate costs ~14,100 sats of fee, so the rate cap alone does
  // not bound the fee against the amount. The selection fee is the fee
  // Wallet.send will charge: it runs the same SDK selectCoins over the
  // same set at the same rate, and selectCoins already folds dust change
  // into feeSats, so the checked fee is the exact fee, not an underestimate.
  // With a reviewed selection this reuses the stale guard's fresh
  // selection; without one, selection runs here purely for the check.
  // The rate and amount are already validated above, so selection here
  // can only fail the way Wallet.send would have failed next
  // (insufficient funds), mapped the same way.
  let selectionFeeSats: bigint;
  if (params.expectedSelection) {
    const expected = params.expectedSelection;
    let current: agg.CoinSelectionResult;
    try {
      current = agg.selectCoins({
        utxos: wallet.utxos,
        amountSats: params.amountSats,
        feeRate: fee.satPerVb,
        inputAddressType: 'p2wpkh',
        outputAddressType: 'p2wpkh',
      });
    } catch (err) {
      throw mapL1SendError(err);
    }
    // Stale-assessment guard (audit fix): the review locked a fee and an
    // input set. Re-run the SDK's selection over the freshly synced set
    // and refuse to broadcast unless they still match. A set that shrank
    // below cover surfaces as insufficient funds instead.
    // Compare input SETS, not positions: the requirement is the same
    // outpoints and fee, and selection order is the SDK's business.
    // (The SDK sorts largest-first with txid/vout tie-breaks, so order
    // is stable in practice; set comparison stays correct even if that
    // ever changes, and can never refuse an unchanged set spuriously.)
    const expectedOutpoints = new Set(
      expected.inputs.map(u => `${u.txid.toLowerCase()}:${u.vout}`),
    );
    const sameInputs =
      expectedOutpoints.size === expected.inputs.length &&
      current.inputs.length === expected.inputs.length &&
      current.inputs.every(u => expectedOutpoints.has(`${u.txid.toLowerCase()}:${u.vout}`));
    if (current.feeSats !== expected.feeSats || !sameInputs) {
      throw new RipcordError(
        RipcordCode.STALE_ASSESSMENT,
        'The wallet changed since review. Review the send again.',
        { hint: 'Your L1 balance changed after the fee was checked, so the fee may have changed too. Nothing was broadcast.' },
      );
    }
    selectionFeeSats = current.feeSats;
  } else {
    try {
      selectionFeeSats = agg.selectCoins({
        utxos: wallet.utxos,
        amountSats: params.amountSats,
        feeRate: fee.satPerVb,
        inputAddressType: 'p2wpkh',
        outputAddressType: 'p2wpkh',
      }).feeSats;
    } catch (err) {
      throw mapL1SendError(err);
    }
  }
  if (checkL1FeeAgainstAmount(selectionFeeSats, params.amountSats) === 'refuse') {
    throw new RipcordError(
      RipcordCode.FEE_TOO_HIGH,
      `Fee too high to send: the network fee (${selectionFeeSats.toString()} sats) is as much as the amount (${params.amountSats.toString()} sats)`,
      { hint: 'Send a larger amount, or wait for the fee rate to fall, and review again. Nothing was sent.' },
    );
  }
  let txid: string;
  try {
    ({ txid } = await wallet.send({ to: params.to.trim(), amount: params.amountSats, feeRate: fee.satPerVb }));
  } catch (err) {
    throw mapL1SendError(err);
  }
  // Exact fee from the broadcast tx. Any failure here falls back to the
  // assessed fee (re-running the SDK's selection over the pre-send
  // snapshot); the success screen labels it estimated.
  try {
    const decoded = await rpc.call<DecodedL1Tx>('getrawtransaction', [txid, true]);
    const derived = deriveL1SendFee(decoded, snapshot, params.amountSats, params.to.trim(), params.network, txid);
    if (derived) {
      return {
        txid,
        feeSats: derived.feeSats,
        feeExact: true,
        feeRateSatVb: fee.satPerVb,
        feeSource: fee.source,
        changeSats: derived.changeSats,
        inputs: derived.inputs,
      };
    }
  } catch {
    // Derivation failed: fall through to the assessed-fee fallback below.
  }
  let assessed: agg.CoinSelectionResult;
  try {
    assessed = agg.selectCoins({
      utxos: [...snapshot.values()],
      amountSats: params.amountSats,
      feeRate: fee.satPerVb,
      inputAddressType: 'p2wpkh',
      outputAddressType: 'p2wpkh',
    });
  } catch (err) {
    throw mapL1SendError(err);
  }
  return {
    txid,
    feeSats: assessed.feeSats,
    feeExact: false,
    feeRateSatVb: fee.satPerVb,
    feeSource: fee.source,
    changeSats: assessed.changeSats,
    inputs: assessed.inputs,
  };
}
