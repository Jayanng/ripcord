/**
 * L1 send (packages/core/src/l1send.ts): pure-logic + mocked-wallet tests.
 * No daemon, no node: the wallet and RPC are fakes, but coin selection
 * runs the SDK's real selectCoins, so determinism, dust, folding and Max
 * are proven against the same code the send path uses.
 */
import { describe, expect, it } from 'vitest';
import * as agg from '@tachibtc/taurus-wallet-aggregator';
import type { Utxo } from '@tachibtc/taurus-wallet-aggregator';
import * as btc from 'bitcoinjs-lib';
import {
  assessL1Send,
  checkL1FeeAgainstAmount,
  deriveL1SendFee,
  estimateL1FeeRate,
  isP2wpkhAddress,
  mapL1SendError,
  maxL1SendAmount,
  probeL1Balance,
  sanitizeL1FeeRate,
  sendL1FromMnemonic,
  L1_P2WPKH_ONLY_MESSAGE,
  type L1RpcLike,
  type L1WalletLike,
} from '../src/l1send.js';
import { RipcordError, RipcordCode } from '../src/errors.js';

const NETWORK = 'regtest' as const;
const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const RPC_URL = 'http://127.0.0.1:9/rpc';

function p2wpkhAddress(seedByte: number): string {
  const pubkey = Buffer.concat([Buffer.from([0x02]), Buffer.alloc(32, seedByte)]);
  return btc.payments.p2wpkh({ pubkey, network: btc.networks.regtest }).address!;
}

function p2trAddress(seedByte: number): string {
  const internalPubkey = Buffer.alloc(32, seedByte);
  return btc.payments.p2tr({ internalPubkey, network: btc.networks.regtest }).address!;
}

const DEST = p2wpkhAddress(0x11);
const CHANGE_ADDR = p2wpkhAddress(0x22);
const OTHER_P2WPKH = p2wpkhAddress(0x33);

function scriptHex(address: string): string {
  return Buffer.from(btc.address.toOutputScript(address, btc.networks.regtest)).toString('hex');
}

function makeUtxo(txidByte: number, vout: number, valueSats: bigint, address: string): Utxo {
  return {
    txid: Buffer.alloc(32, txidByte).toString('hex'),
    vout,
    valueSats,
    address,
    scriptPubKey: scriptHex(address),
    height: 100,
    confirmations: 6,
    coinbase: false,
    derivationPath: `m/84'/1'/0'/0/${vout}`,
    change: false,
    addressIndex: vout,
  };
}

const satsToBtc = (sats: bigint): number => Number(sats) / 100_000_000;

/** Fake wallet that selects with the SDK's real selectCoins and builds a fake broadcast tx. */
class FakeL1Wallet implements L1WalletLike {
  utxos: Utxo[];
  synced = false;
  sendCount = 0;
  lastFeeRate: number | null = null;
  lastDecoded: {
    txid: string;
    vin: Array<{ txid: string; vout: number }>;
    vout: Array<{ value: number; scriptPubKey: { hex: string } }>;
  } | null = null;

  constructor(utxos: Utxo[]) {
    this.utxos = [...utxos];
  }

  /**
   * The wallet's OWN change address, derived from its own key material
   * (the 0x22 seed), the way the real SDK wallet derives change
   * addresses from its keystore. Change outputs must pay this address,
   * never a vault user-key address: the fake records it so the test can
   * assert where change actually went.
   */
  get changeAddress(): string {
    return CHANGE_ADDR;
  }

  get balance() {
    const total = this.utxos.reduce((sum, u) => sum + u.valueSats, 0n);
    return { confirmed: total, unconfirmed: 0n, total };
  }

  async sync(): Promise<void> {
    this.synced = true;
  }

  async send(opts: { to: string; amount: bigint; feeRate: number }): Promise<{ txid: string }> {
    this.lastFeeRate = opts.feeRate;
    const selection = agg.selectCoins({
      utxos: this.utxos,
      amountSats: opts.amount,
      feeRate: opts.feeRate,
      inputAddressType: 'p2wpkh',
      outputAddressType: 'p2wpkh',
    });
    this.sendCount += 1;
    const txid = `${this.sendCount.toString(16).padStart(2, '0')}${'f'.repeat(62)}`;
    const vout: Array<{ value: number; scriptPubKey: { hex: string } }> = [
      { value: satsToBtc(opts.amount), scriptPubKey: { hex: scriptHex(opts.to) } },
    ];
    if (selection.changeSats > 0n) {
      vout.push({ value: satsToBtc(selection.changeSats), scriptPubKey: { hex: scriptHex(this.changeAddress) } });
    }
    this.lastDecoded = {
      txid,
      vin: selection.inputs.map(u => ({ txid: u.txid, vout: u.vout })),
      vout,
    };
    const spent = new Set(selection.inputs.map(u => `${u.txid}:${u.vout}`));
    this.utxos = this.utxos.filter(u => !spent.has(`${u.txid}:${u.vout}`));
    if (selection.changeSats > 0n) {
      this.utxos.push(makeUtxo(0xee, 0, selection.changeSats, CHANGE_ADDR));
    }
    return { txid };
  }
}

class FakeRpc implements L1RpcLike {
  failGetRaw = false;
  throwTransportError = false;
  feeRateBtcPerKvB: number | null = 0.00002; // 2 sat/vB
  constructor(private readonly wallet: FakeL1Wallet) {}

  async call<T>(method: string, params?: readonly unknown[]): Promise<T> {
    if (method === 'estimatesmartfee') {
      if (this.throwTransportError) throw new agg.RpcTransportError('fetch failed', 502);
      if (this.feeRateBtcPerKvB === null) throw new Error('estimatesmartfee unavailable');
      return { feerate: this.feeRateBtcPerKvB } as T;
    }
    if (method === 'getrawtransaction') {
      if (this.failGetRaw) throw new Error('getrawtransaction failed');
      const txid = params?.[0];
      if (!this.wallet.lastDecoded || this.wallet.lastDecoded.txid !== txid) {
        throw new Error(`no such transaction ${String(txid)}`);
      }
      return this.wallet.lastDecoded as T;
    }
    throw new Error(`unexpected RPC method ${method}`);
  }
}

function harness(utxos: Utxo[]) {
  const wallet = new FakeL1Wallet(utxos);
  const rpc = new FakeRpc(wallet);
  const deps = {
    openWallet: async () => {
      await wallet.sync();
      return { wallet, rpc };
    },
  };
  return { wallet, rpc, deps };
}

const BASE = { mnemonic: MNEMONIC, network: NETWORK, rpcBaseUrl: RPC_URL };

describe('probeL1Balance', () => {
  it('reports the synced account balance and the Max amount', async () => {
    const utxos = [makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH), makeUtxo(0x02, 0, 20_000n, OTHER_P2WPKH)];
    const { deps } = harness(utxos);
    const probe = await probeL1Balance(BASE, deps);
    expect(probe.availableSats).toBe(50_000n);
    expect(probe.feeRateSatVb).toBe(2);
    expect(probe.feeSource).toBe('node');
    expect(probe.maxSats).toBe(maxL1SendAmount(utxos, 2));
    expect(probe.maxSats).not.toBeNull();
  });
});

describe('sanitizeL1FeeRate / estimateL1FeeRate', () => {
  it('falls back to 2 sat/vB, labelled fallback, for the live-proven node value (feerate 0.01999091 = 1999 sat/vB)', async () => {
    const { rpc } = harness([makeUtxo(0x01, 0, 50_000n, OTHER_P2WPKH)]);
    rpc.feeRateBtcPerKvB = 0.01999091;
    const fee = await estimateL1FeeRate(rpc);
    expect(fee).toEqual({ satPerVb: 2, source: 'fallback' });
  });

  it('passes sane node estimates through as node, and falls back above the 100 sat/vB ceiling', async () => {
    const { rpc } = harness([makeUtxo(0x01, 0, 50_000n, OTHER_P2WPKH)]);
    rpc.feeRateBtcPerKvB = 0.0005; // 50 sat/vB
    expect(await estimateL1FeeRate(rpc)).toEqual({ satPerVb: 50, source: 'node' });
    rpc.feeRateBtcPerKvB = 0.001; // 100 sat/vB, the ceiling itself
    expect(await estimateL1FeeRate(rpc)).toEqual({ satPerVb: 100, source: 'node' });
    rpc.feeRateBtcPerKvB = 0.00101; // 101 sat/vB, just over the ceiling
    expect(await estimateL1FeeRate(rpc)).toEqual({ satPerVb: 2, source: 'fallback' });
  });

  it('falls back for rates below 1 and for non-finite rates', () => {
    expect(sanitizeL1FeeRate(0.5)).toEqual({ satPerVb: 2, source: 'fallback' });
    expect(sanitizeL1FeeRate(0)).toEqual({ satPerVb: 2, source: 'fallback' });
    expect(sanitizeL1FeeRate(Number.NaN)).toEqual({ satPerVb: 2, source: 'fallback' });
    expect(sanitizeL1FeeRate(Number.POSITIVE_INFINITY)).toEqual({ satPerVb: 2, source: 'fallback' });
    expect(sanitizeL1FeeRate(1)).toEqual({ satPerVb: 1, source: 'node' });
    expect(sanitizeL1FeeRate(100)).toEqual({ satPerVb: 100, source: 'node' });
    expect(sanitizeL1FeeRate(101)).toEqual({ satPerVb: 2, source: 'fallback' });
  });

  it('validates the fallback itself: an absurd, zero, or non-finite fallback never becomes the rate', () => {
    // Audit fix: sanitizeL1FeeRate(1999, 'node', 1999) used to return 1999.
    expect(sanitizeL1FeeRate(1999, 'node', 1999)).toEqual({ satPerVb: 2, source: 'fallback' });
    expect(sanitizeL1FeeRate(Number.NaN, 'node', Number.POSITIVE_INFINITY)).toEqual({ satPerVb: 2, source: 'fallback' });
    expect(sanitizeL1FeeRate(101, 'node', 0)).toEqual({ satPerVb: 2, source: 'fallback' });
    expect(sanitizeL1FeeRate(101, 'node', 0.5)).toEqual({ satPerVb: 2, source: 'fallback' });
    // A sane custom fallback is honoured.
    expect(sanitizeL1FeeRate(101, 'node', 3)).toEqual({ satPerVb: 3, source: 'fallback' });
    // Fractional rates inside the ceiling pass through unchanged.
    expect(sanitizeL1FeeRate(1.5)).toEqual({ satPerVb: 1.5, source: 'node' });
  });

  it('estimateL1FeeRate never returns an invalid caller-supplied fallback, on the error path either', async () => {
    const { rpc } = harness([makeUtxo(0x01, 0, 50_000n, OTHER_P2WPKH)]);
    // Node estimate absurd + absurd fallback: the constant 2 wins.
    rpc.feeRateBtcPerKvB = 0.01999091; // 1999 sat/vB
    expect(await estimateL1FeeRate(rpc, 6, 1999)).toEqual({ satPerVb: 2, source: 'fallback' });
    // Node unreachable (estimate throws) + absurd fallback: still the constant 2.
    rpc.feeRateBtcPerKvB = null;
    expect(await estimateL1FeeRate(rpc, 6, 1999)).toEqual({ satPerVb: 2, source: 'fallback' });
    expect(await estimateL1FeeRate(rpc, 6, 0)).toEqual({ satPerVb: 2, source: 'fallback' });
  });

  it('catches a transport error the SDK rethrows (RpcTransportError) and falls back instead of throwing', async () => {
    // The SDK's estimateFeeRateTagged rethrows RpcTransportError (a dead
    // proxy or fetch failure) instead of falling back, so estimateL1FeeRate
    // must catch it: otherwise every fee read throws on a transport blip
    // and the probe, assess, and send all fail with it.
    const { rpc, deps } = harness([makeUtxo(0x01, 0, 50_000n, OTHER_P2WPKH)]);
    rpc.throwTransportError = true;
    await expect(estimateL1FeeRate(rpc)).resolves.toEqual({ satPerVb: 2, source: 'fallback' });
    // The assess path rides on the same wrapper, so it still assesses at the fallback rate.
    const assessed = await assessL1Send({ ...BASE, to: DEST, amountSats: 10_000n }, deps);
    expect(assessed.feeRateSatVb).toBe(2);
    expect(assessed.feeSource).toBe('fallback');
  });
});

describe('checkL1FeeAgainstAmount', () => {
  it('ok below half, warn at half and above, refuse at the amount and above', () => {
    expect(checkL1FeeAgainstAmount(282n, 1_000n)).toBe('ok');
    expect(checkL1FeeAgainstAmount(499n, 1_000n)).toBe('ok');
    expect(checkL1FeeAgainstAmount(500n, 1_000n)).toBe('warn');
    expect(checkL1FeeAgainstAmount(600n, 1_000n)).toBe('warn');
    expect(checkL1FeeAgainstAmount(999n, 1_000n)).toBe('warn');
    expect(checkL1FeeAgainstAmount(1_000n, 1_000n)).toBe('refuse');
    expect(checkL1FeeAgainstAmount(281_859n, 100_000n)).toBe('refuse');
  });
});

describe('isP2wpkhAddress', () => {
  it('accepts a native SegWit address and rejects P2TR, legacy and garbage', () => {
    expect(isP2wpkhAddress(DEST, NETWORK)).toBe(true);
    expect(isP2wpkhAddress(p2trAddress(0x44), NETWORK)).toBe(false);
    expect(isP2wpkhAddress('not an address', NETWORK)).toBe(false);
    expect(isP2wpkhAddress('', NETWORK)).toBe(false);
  });
});

describe('assessL1Send', () => {
  it('is deterministic over a fixed UTXO set, and the send charges exactly the assessed fee', async () => {
    const utxos = [makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH), makeUtxo(0x02, 0, 20_000n, OTHER_P2WPKH)];
    const { deps } = harness(utxos);
    const first = await assessL1Send({ ...BASE, to: DEST, amountSats: 25_000n }, deps);
    const second = await assessL1Send({ ...BASE, to: DEST, amountSats: 25_000n }, deps);
    expect(first.feeSats).toBe(second.feeSats);
    expect(first.inputs.map(u => `${u.txid}:${u.vout}`)).toEqual(
      second.inputs.map(u => `${u.txid}:${u.vout}`),
    );
    expect(first.feeSource).toBe('node');
    expect(first.feeRateSatVb).toBe(2);
    expect(first.availableSats).toBe(50_000n);
    expect(first.totalSats).toBe(25_000n + first.feeSats);

    const sent = await sendL1FromMnemonic(
      { ...BASE, to: DEST, amountSats: 25_000n, feeRateSatVb: first.feeRateSatVb, feeSource: first.feeSource },
      deps,
    );
    expect(sent.feeExact).toBe(true);
    expect(sent.feeSats).toBe(first.feeSats);
    expect(sent.changeSats).toBe(first.changeSats);
  });

  it('enforces the 1,000-sat dust floor', async () => {
    const { deps } = harness([makeUtxo(0x01, 0, 50_000n, OTHER_P2WPKH)]);
    await expect(assessL1Send({ ...BASE, to: DEST, amountSats: 999n }, deps)).rejects.toMatchObject({
      code: RipcordCode.AMOUNT_MISMATCH,
    });
    const ok = await assessL1Send({ ...BASE, to: DEST, amountSats: 1_000n }, deps);
    expect(ok.feeSats).toBeGreaterThan(0n);
  });

  it('folds dust change into the fee instead of creating a dust output', async () => {
    // 5,000 in, 4,500 out at 2 sat/vB: change would be 218 sats, below dust.
    const { deps } = harness([makeUtxo(0x01, 0, 5_000n, OTHER_P2WPKH)]);
    const result = await assessL1Send({ ...BASE, to: DEST, amountSats: 4_500n }, deps);
    expect(result.changeSats).toBe(0n);
    expect(result.feeSats).toBe(500n); // whole input minus amount, no dust output
    expect(result.totalSats).toBe(5_000n);
  });

  it('surfaces insufficient funds with available and required', async () => {
    const { deps } = harness([makeUtxo(0x01, 0, 5_000n, OTHER_P2WPKH)]);
    const err = await assessL1Send({ ...BASE, to: DEST, amountSats: 5_000n }, deps).catch(e => e);
    expect(err).toBeInstanceOf(RipcordError);
    expect(err.code).toBe(RipcordCode.INSUFFICIENT_FUNDS);
    expect(err.message).toMatch(/5,?000 sats available/);
    expect(err.message).toMatch(/needed/);
  });

  it('rejects a P2TR destination with the P2WPKH-only message', async () => {
    const { deps } = harness([makeUtxo(0x01, 0, 50_000n, OTHER_P2WPKH)]);
    const err = await assessL1Send({ ...BASE, to: p2trAddress(0x44), amountSats: 10_000n }, deps).catch(e => e);
    expect(err).toBeInstanceOf(RipcordError);
    expect(err.code).toBe(RipcordCode.INVALID_FORMAT);
    expect(err.message).toBe(L1_P2WPKH_ONLY_MESSAGE);
  });

  it('never selects the vault funding outpoint', async () => {
    // The funding outpoint is P2TR at the vault address: it lives on-chain
    // but never inside the p2wpkh account's UTXO set, so selection over
    // the synced set cannot pick it.
    const fundingTxid = Buffer.alloc(32, 0x99).toString('hex');
    const utxos = [makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH), makeUtxo(0x02, 0, 20_000n, OTHER_P2WPKH)];
    const { deps } = harness(utxos);
    const result = await assessL1Send({ ...BASE, to: DEST, amountSats: 25_000n }, deps);
    expect(result.inputs.some(u => u.txid === fundingTxid)).toBe(false);
    // Every selected input is a 22-byte P2WPKH script from the wallet set.
    for (const input of result.inputs) {
      expect(utxos.some(u => u.txid === input.txid && u.vout === input.vout)).toBe(true);
      const script = Buffer.from(input.scriptPubKey, 'hex');
      expect(script.length).toBe(22);
      expect(script[0]).toBe(0);
      expect(script[1]).toBe(20);
    }
  });

  it('blocks sending to one of the user\u2019s own addresses', async () => {
    const { deps } = harness([makeUtxo(0x01, 0, 50_000n, OTHER_P2WPKH)]);
    const err = await assessL1Send(
      { ...BASE, to: DEST, amountSats: 10_000n, ownAddresses: [DEST] },
      deps,
    ).catch(e => e);
    expect(err).toBeInstanceOf(RipcordError);
    expect(err.code).toBe(RipcordCode.INVALID_FORMAT);
  });

  it('falls back to 2 sat/vB, labelled fallback, when the node cannot answer', async () => {
    const { rpc, deps } = harness([makeUtxo(0x01, 0, 50_000n, OTHER_P2WPKH)]);
    rpc.feeRateBtcPerKvB = null;
    const result = await assessL1Send({ ...BASE, to: DEST, amountSats: 10_000n }, deps);
    expect(result.feeRateSatVb).toBe(2);
    expect(result.feeSource).toBe('fallback');
  });
});

describe('maxL1SendAmount', () => {
  it('never overspends: max plus its assessed fee fits the total', async () => {
    const utxos = [
      makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH),
      makeUtxo(0x02, 0, 20_000n, OTHER_P2WPKH),
      makeUtxo(0x03, 0, 10_000n, OTHER_P2WPKH),
    ];
    const max = maxL1SendAmount(utxos, 2);
    expect(max).not.toBeNull();
    expect(max!).toBeGreaterThanOrEqual(1_000n);
    const { deps } = harness(utxos);
    const assessed = await assessL1Send({ ...BASE, to: DEST, amountSats: max! }, deps);
    expect(assessed.totalSats).toBeLessThanOrEqual(60_000n);
    expect(assessed.maxSats).toBe(max);
  });

  it('returns the largest valid candidate, not the smaller two-output one', () => {
    // One dominating UTXO (59,950 of 60,000 total) at 2 sat/vB over 2
    // inputs: the two-output candidate is 59,582 (fee 418) while the
    // no-change candidate is 59,644 (fee 356), and the SDK's selection
    // accepts both (each folds its dust change into the fee). Max must
    // be the larger one. (With evenly split UTXOs both shapes collapse
    // to the same bound, so the fixture needs the dominating UTXO.)
    const utxos = [
      makeUtxo(0x01, 0, 59_950n, OTHER_P2WPKH),
      makeUtxo(0x02, 0, 50n, OTHER_P2WPKH),
    ];
    expect(maxL1SendAmount(utxos, 2)).toBe(59_644n);
  });

  it('returns null when nothing above the floor fits', () => {
    expect(maxL1SendAmount([makeUtxo(0x01, 0, 1_200n, OTHER_P2WPKH)], 2)).toBeNull();
    expect(maxL1SendAmount([], 2)).toBeNull();
  });
});

describe('deriveL1SendFee', () => {
  it('derives fee as inputs minus outputs, and returns null for an unknown input', () => {
    const utxo = makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH);
    const snapshot = new Map([[`${utxo.txid}:0`, utxo]]);
    const txid = Buffer.alloc(32, 0xab).toString('hex');
    const decoded = {
      txid,
      vin: [{ txid: utxo.txid, vout: 0 }],
      vout: [
        { value: 0.00025, scriptPubKey: { hex: scriptHex(DEST) } },
        { value: 0.00004718, scriptPubKey: { hex: scriptHex(CHANGE_ADDR) } },
      ],
    };
    const derived = deriveL1SendFee(decoded, snapshot, 25_000n, DEST, NETWORK, txid);
    expect(derived).not.toBeNull();
    expect(derived!.feeSats).toBe(30_000n - 25_000n - 4_718n);
    expect(derived!.changeSats).toBe(4_718n);
    expect(deriveL1SendFee({ ...decoded, vin: [{ txid: Buffer.alloc(32, 0x77).toString('hex'), vout: 0 }] }, snapshot, 25_000n, DEST, NETWORK, txid)).toBeNull();
  });

  it('returns null when the destination is underpaid, even if the totals add up', () => {
    // Destination gets 1,000 sats, another output carries 24,000: the
    // totals still cover the requested 25,000, but the recipient was
    // short-paid, so this must never be reported as an exact fee.
    const utxo = makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH);
    const snapshot = new Map([[`${utxo.txid}:0`, utxo]]);
    const txid = Buffer.alloc(32, 0xab).toString('hex');
    const decoded = {
      txid,
      vin: [{ txid: utxo.txid, vout: 0 }],
      vout: [
        { value: 0.00001, scriptPubKey: { hex: scriptHex(DEST) } },
        { value: 0.00024, scriptPubKey: { hex: scriptHex(CHANGE_ADDR) } },
      ],
    };
    expect(deriveL1SendFee(decoded, snapshot, 25_000n, DEST, NETWORK, txid)).toBeNull();
  });

  it('returns null for a duplicated input outpoint, a third output, or a missing or wrong txid', () => {
    const utxo = makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH);
    const snapshot = new Map([[`${utxo.txid}:0`, utxo]]);
    const txid = Buffer.alloc(32, 0xab).toString('hex');
    const base = {
      txid,
      vin: [{ txid: utxo.txid, vout: 0 }],
      vout: [
        { value: 0.00025, scriptPubKey: { hex: scriptHex(DEST) } },
        { value: 0.00004718, scriptPubKey: { hex: scriptHex(CHANGE_ADDR) } },
      ],
    };
    expect(deriveL1SendFee({ ...base, vin: [base.vin[0], base.vin[0]] }, snapshot, 25_000n, DEST, NETWORK, txid)).toBeNull();
    expect(deriveL1SendFee({
      ...base,
      vout: [...base.vout, { value: 0.00001, scriptPubKey: { hex: scriptHex(OTHER_P2WPKH) } }],
    }, snapshot, 25_000n, DEST, NETWORK, txid)).toBeNull();
    const { txid: _dropped, ...noTxid } = base;
    expect(deriveL1SendFee(noTxid as never, snapshot, 25_000n, DEST, NETWORK, txid)).toBeNull();
    expect(deriveL1SendFee(base, snapshot, 25_000n, DEST, NETWORK, Buffer.alloc(32, 0xcd).toString('hex'))).toBeNull();
  });
});

describe('sendL1FromMnemonic', () => {
  it('derives the exact fee from the broadcast tx', async () => {
    const utxos = [makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH), makeUtxo(0x02, 0, 20_000n, OTHER_P2WPKH)];
    const { wallet, deps } = harness(utxos);
    const sent = await sendL1FromMnemonic({ ...BASE, to: DEST, amountSats: 25_000n }, deps);
    expect(sent.feeExact).toBe(true);
    const decoded = wallet.lastDecoded!;
    const byOutpoint = new Map(utxos.map(u => [`${u.txid}:${u.vout}`, u.valueSats]));
    const sumIn = decoded.vin.reduce((s, vin) => s + (byOutpoint.get(`${vin.txid}:${vin.vout}`) ?? 0n), 0n);
    const sumOut = decoded.vout.reduce((s, o) => s + BigInt(Math.round(o.value * 100_000_000)), 0n);
    expect(sent.feeSats).toBe(sumIn - sumOut);
    expect(sent.txid).toBe(decoded.txid);
  });

  it('sanitizes a caller-provided absurd fee rate: 1999 sat/vB reaches the wallet as 2', async () => {
    const utxos = [makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH), makeUtxo(0x02, 0, 20_000n, OTHER_P2WPKH)];
    const { wallet, deps } = harness(utxos);
    const sent = await sendL1FromMnemonic({ ...BASE, to: DEST, amountSats: 25_000n, feeRateSatVb: 1999 }, deps);
    expect(wallet.lastFeeRate).toBe(2);
    expect(sent.feeRateSatVb).toBe(2);
    expect(sent.feeSource).toBe('fallback');
    expect(sent.feeExact).toBe(true);
    // The fee actually charged is the 2 sat/vB fee, not the 1999 sat/vB one.
    expect(sent.feeSats).toBeLessThan(1_000n);
  });

  it('core refuses a send whose fee eats the amount, and never calls the wallet send (FEE_TOO_HIGH)', async () => {
    // Audit fix: the review gate refused this, the core did not. A 1,000-sat
    // send at the permitted 100 sat/vB rate costs 14,100 sats of fee on the
    // 1-input 2-output shape, so the rate cap alone does not protect it.
    // Reviewed path: the expected selection is the one review locked.
    const utxos = [makeUtxo(0x01, 0, 20_000n, OTHER_P2WPKH)];
    const reviewed = agg.selectCoins({
      utxos,
      amountSats: 1_000n,
      feeRate: 100,
      inputAddressType: 'p2wpkh',
      outputAddressType: 'p2wpkh',
    });
    expect(reviewed.feeSats).toBe(14_100n);
    const { wallet, deps } = harness(utxos);
    await expect(
      sendL1FromMnemonic(
        {
          ...BASE,
          to: DEST,
          amountSats: 1_000n,
          feeRateSatVb: 100,
          expectedSelection: { feeSats: reviewed.feeSats, inputs: reviewed.inputs },
        },
        deps,
      ),
    ).rejects.toMatchObject({ code: RipcordCode.FEE_TOO_HIGH });
    expect(wallet.sendCount).toBe(0);
  });

  it('core refuses the same fee-eats-amount send even without a reviewed selection', async () => {
    // Same refusal with no expectedSelection: the check runs on a fresh
    // selection, not only on the reviewed path.
    const { wallet, deps } = harness([makeUtxo(0x01, 0, 20_000n, OTHER_P2WPKH)]);
    await expect(
      sendL1FromMnemonic(
        { ...BASE, to: DEST, amountSats: 1_000n, feeRateSatVb: 100, expectedSelection: undefined },
        deps,
      ),
    ).rejects.toMatchObject({ code: RipcordCode.FEE_TOO_HIGH });
    expect(wallet.sendCount).toBe(0);
  });

  it('refuses a folded fee that eats the amount, and never broadcasts (FEE_TOO_HIGH)', async () => {
    // Single 2,500-sat UTXO, 1,000-sat send at 10 sat/vB: the two-output
    // fee is 1,410, leaving 90 sats of change, below dust, so selectCoins
    // folds it and reports fee 1,500. The folded fee is the fee the send
    // would charge, and it is as much as the amount, so core must refuse
    // before broadcast, on the reviewed path as well as the fresh one.
    const utxos = [makeUtxo(0x01, 0, 2_500n, OTHER_P2WPKH)];
    const reviewed = agg.selectCoins({
      utxos,
      amountSats: 1_000n,
      feeRate: 10,
      inputAddressType: 'p2wpkh',
      outputAddressType: 'p2wpkh',
    });
    expect(reviewed.feeSats).toBe(1_500n);
    expect(reviewed.changeSats).toBe(0n);
    const { wallet, deps } = harness(utxos);
    await expect(
      sendL1FromMnemonic(
        {
          ...BASE,
          to: DEST,
          amountSats: 1_000n,
          feeRateSatVb: 10,
          expectedSelection: { feeSats: reviewed.feeSats, inputs: reviewed.inputs },
        },
        deps,
      ),
    ).rejects.toMatchObject({ code: RipcordCode.FEE_TOO_HIGH });
    expect(wallet.sendCount).toBe(0);
    // Same refusal without a reviewed selection: the check runs on the
    // fresh selection, which carries the same folded fee.
    const { wallet: wallet2, deps: deps2 } = harness(utxos);
    await expect(
      sendL1FromMnemonic({ ...BASE, to: DEST, amountSats: 1_000n, feeRateSatVb: 10 }, deps2),
    ).rejects.toMatchObject({ code: RipcordCode.FEE_TOO_HIGH });
    expect(wallet2.sendCount).toBe(0);
  });

  it('core still sends a warn-level fee: dust folding is already inside the assessed fee', async () => {
    // Single 1,600-sat UTXO, 1,000-sat send at 3 sat/vB: the change (177)
    // is dust, so selectCoins folds it and reports fee 600, not 423.
    // That folded fee is what the guard checks and what the send charges,
    // so a warn-level send goes through with the exact fee 600.
    const { wallet, deps } = harness([makeUtxo(0x01, 0, 1_600n, OTHER_P2WPKH)]);
    const sent = await sendL1FromMnemonic({ ...BASE, to: DEST, amountSats: 1_000n, feeRateSatVb: 3 }, deps);
    expect(wallet.sendCount).toBe(1);
    expect(sent.feeSats).toBe(600n);
    expect(sent.feeExact).toBe(true);
  });

  it('sends change to the wallet\u2019s own change address, never a vault user-key address', async () => {
    const vaultUserKeyAddress = p2wpkhAddress(0x55);
    const utxos = [makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH)];
    const { wallet, deps } = harness(utxos);
    const sent = await sendL1FromMnemonic({ ...BASE, to: DEST, amountSats: 25_000n }, deps);
    expect(sent.changeSats).toBeGreaterThan(0n);
    const decoded = wallet.lastDecoded!;
    const changeOutputs = decoded.vout.filter(o => o.scriptPubKey.hex === scriptHex(wallet.changeAddress));
    expect(changeOutputs).toHaveLength(1);
    expect(BigInt(Math.round(changeOutputs[0].value * 100_000_000))).toBe(sent.changeSats);
    expect(decoded.vout.some(o => o.scriptPubKey.hex === scriptHex(vaultUserKeyAddress))).toBe(false);
    // The deposit installs the vault user-key address by defining an OWN
    // `changeAddress` property on the wallet (shadowing the SDK getter).
    // The L1 send path must never do that: no own property may appear.
    expect(Object.prototype.hasOwnProperty.call(wallet, 'changeAddress')).toBe(false);
  });

  it('broadcasts when the reviewed selection still matches, and refuses when the wallet changed', async () => {
    const utxos = [makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH), makeUtxo(0x02, 0, 20_000n, OTHER_P2WPKH)];
    const { wallet, deps } = harness(utxos);
    const assessed = await assessL1Send({ ...BASE, to: DEST, amountSats: 25_000n }, deps);
    const sent = await sendL1FromMnemonic({
      ...BASE,
      to: DEST,
      amountSats: 25_000n,
      feeRateSatVb: assessed.feeRateSatVb,
      feeSource: assessed.feeSource,
      expectedSelection: { feeSats: assessed.feeSats, inputs: assessed.inputs },
    }, deps);
    expect(sent.feeExact).toBe(true);
    expect(wallet.sendCount).toBe(1);

    // A new, larger UTXO arrives after review: selection would change,
    // so the send must refuse without broadcasting.
    const { wallet: wallet2, deps: deps2 } = harness(utxos);
    const assessed2 = await assessL1Send({ ...BASE, to: DEST, amountSats: 25_000n }, deps2);
    wallet2.utxos.push(makeUtxo(0x09, 0, 100_000n, OTHER_P2WPKH));
    const err = await sendL1FromMnemonic({
      ...BASE,
      to: DEST,
      amountSats: 25_000n,
      feeRateSatVb: assessed2.feeRateSatVb,
      feeSource: assessed2.feeSource,
      expectedSelection: { feeSats: assessed2.feeSats, inputs: assessed2.inputs },
    }, deps2).catch(e => e);
    expect(err).toBeInstanceOf(RipcordError);
    expect(err.code).toBe(RipcordCode.STALE_ASSESSMENT);
    expect(wallet2.sendCount).toBe(0);
  });

  it('still broadcasts when the same UTXO set syncs back in a different order', async () => {
    // Equal-value UTXOs are the sharp case: the SDK sorts largest-first
    // with txid/vout tie-breaks, so membership and fee are stable, but
    // the guard must compare outpoint sets, not positions, so a
    // reordered sync can never refuse an unchanged wallet spuriously.
    const utxos = [
      makeUtxo(0x01, 0, 20_000n, OTHER_P2WPKH),
      makeUtxo(0x02, 0, 20_000n, OTHER_P2WPKH),
      makeUtxo(0x03, 0, 10_000n, OTHER_P2WPKH),
    ];
    const { wallet, deps } = harness(utxos);
    const assessed = await assessL1Send({ ...BASE, to: DEST, amountSats: 25_000n }, deps);
    wallet.utxos = [...wallet.utxos].reverse();
    const sent = await sendL1FromMnemonic({
      ...BASE,
      to: DEST,
      amountSats: 25_000n,
      feeRateSatVb: assessed.feeRateSatVb,
      feeSource: assessed.feeSource,
      expectedSelection: { feeSats: assessed.feeSats, inputs: assessed.inputs },
    }, deps);
    expect(sent.feeExact).toBe(true);
    expect(sent.feeSats).toBe(assessed.feeSats);
    expect(wallet.sendCount).toBe(1);
  });

  it('surfaces insufficient funds, without broadcasting, when the set shrinks below cover', async () => {
    const utxos = [makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH), makeUtxo(0x02, 0, 20_000n, OTHER_P2WPKH)];
    const { wallet, deps } = harness(utxos);
    const assessed = await assessL1Send({ ...BASE, to: DEST, amountSats: 25_000n }, deps);
    wallet.utxos = [];
    const err = await sendL1FromMnemonic({
      ...BASE,
      to: DEST,
      amountSats: 25_000n,
      feeRateSatVb: assessed.feeRateSatVb,
      feeSource: assessed.feeSource,
      expectedSelection: { feeSats: assessed.feeSats, inputs: assessed.inputs },
    }, deps).catch(e => e);
    expect(err).toBeInstanceOf(RipcordError);
    expect(err.code).toBe(RipcordCode.INSUFFICIENT_FUNDS);
    expect(wallet.sendCount).toBe(0);
  });

  it('falls back to the assessed fee, labelled estimated, when derivation fails', async () => {
    const utxos = [makeUtxo(0x01, 0, 30_000n, OTHER_P2WPKH), makeUtxo(0x02, 0, 20_000n, OTHER_P2WPKH)];
    const { rpc, deps } = harness(utxos);
    const assessed = await assessL1Send({ ...BASE, to: DEST, amountSats: 25_000n }, deps);
    rpc.failGetRaw = true;
    const sent = await sendL1FromMnemonic(
      { ...BASE, to: DEST, amountSats: 25_000n, feeRateSatVb: assessed.feeRateSatVb, feeSource: assessed.feeSource },
      deps,
    );
    expect(sent.feeExact).toBe(false);
    expect(sent.feeSats).toBe(assessed.feeSats);
    expect(sent.txid).toBeTruthy();
  });
});

describe('mapL1SendError', () => {
  it('maps the SDK error shapes to RipcordError with friendly hints', () => {
    const funds = mapL1SendError(new agg.InsufficientFundsError(100n, 200n)) as RipcordError;
    expect(funds).toBeInstanceOf(RipcordError);
    expect(funds.code).toBe(RipcordCode.INSUFFICIENT_FUNDS);
    expect(funds.message).toMatch(/100 sats available/);
    expect(funds.hint).toMatch(/smaller amount/);

    const addr = mapL1SendError(
      new agg.InvalidAddressError('bc1p...', 'only p2wpkh destination addresses are supported'),
    ) as RipcordError;
    expect(addr.code).toBe(RipcordCode.INVALID_FORMAT);
    expect(addr.message).toBe(L1_P2WPKH_ONLY_MESSAGE);

    const amount = mapL1SendError(new agg.InvalidAmountError('amountSats 5 is below dust threshold 1000')) as RipcordError;
    expect(amount.code).toBe(RipcordCode.AMOUNT_MISMATCH);

    const fee = mapL1SendError(new agg.FeeRateError('feeRate must be a finite number >= 1 sat/vB')) as RipcordError;
    expect(fee.code).toBe(RipcordCode.FEE_TOO_LOW);

    // A malformed numeric field (fractional sats) must not make the
    // mapper itself throw: it falls back to the generic message.
    const fractional = Object.assign(new Error('insufficient funds'), {
      name: 'InsufficientFundsError',
      available: 1.5,
      required: 200,
    });
    const mapped = mapL1SendError(fractional) as RipcordError;
    expect(mapped).toBeInstanceOf(RipcordError);
    expect(mapped.code).toBe(RipcordCode.INSUFFICIENT_FUNDS);

    const unknown = new Error('boom');
    expect(mapL1SendError(unknown)).toBe(unknown);
  });
});
