import { describe, it, expect } from 'vitest';
import { TEST_DAEMON, TEST_NETWORK } from './live-fixtures.js';
import { MemoryStore, IndexedDbStore, type RipcordStore } from '../src/store.js';
import type { VaultP2tr } from '@tachibtc/taurus-vault-core';
import type {
  VaultRecord,
  PaymentReceipt,
  VaultAddress,
  UserAddress,
  CompressedHex,
  DisplayTxid,
  XOnlyHex,
  Identity,
} from '../src/types.js';
import { vaultsForIdentity } from '../src/types.js';
import { serializeJson } from '../src/bytes.js';
import { deriveIdentity } from '../src/keys.js';
import { getQuorum } from '../src/quorum.js';
import { createVault } from '../src/vault.js';

/**
 * Fixtures below are synthetic TEST DATA for the persistence round-trip. They
 * exercise the store's serialization, dedup, and bigint handling, not vault
 * lifecycle correctness. The store persists only public data; nothing here is
 * claimed to be a live daemon record.
 */
function makeVault(address: string, valueSats: bigint, identity?: Identity): VaultRecord {
  const descriptor = identity?.userKeyDescriptor;
  return {
    vaultIdHex: 'ab'.repeat(32),
    address: address as VaultAddress,
    csvBlocks: 2,
    userKeyIndex: descriptor?.index ?? 0,
    userKeyDescriptor: descriptor ?? {
      version: 1,
      scheme: 'bip84-p2wpkh',
      purpose: 84,
      coinType: 1,
      network: TEST_NETWORK,
      account: 0,
      change: false,
      index: 0,
      path: "m/84'/1'/0'/0/0",
      publicKey: ('02' + 'cd'.repeat(32)) as CompressedHex,
      masterFingerprint: 'deadbeef',
      address: ('bcrt1q' + '0'.repeat(38)) as UserAddress,
      addressType: 'p2wpkh',
    },
    nodePubkeys: [('02' + 'ee'.repeat(32)) as CompressedHex, ('03' + 'ff'.repeat(32)) as CompressedHex],
    quorumThreshold: 5,
    quorumFingerprint: 'ff'.repeat(32),
    funding: { txid: '11'.repeat(32) as DisplayTxid, vout: 0, valueSats },
    registered: true,
    createdAt: 1700000000000,
  };
}

function makeReceipt(txHash: string, amountSats: bigint): PaymentReceipt {
  return {
    txHash,
    epoch: 436174,
    code: 0,
    fromXOnly: 'aa'.repeat(32) as XOnlyHex,
    toXOnly: 'bb'.repeat(32) as XOnlyHex,
    amountSats,
    feeSats: 1n,
  };
}

const VAULT_A = 'bcrt1p' + 'a'.repeat(58) + 'xyz';
const VAULT_B = 'bcrt1p' + 'b'.repeat(58) + 'xyz';

describe('MemoryStore', () => {
  it('does not expose another identity’s persisted vaults to a fresh identity', { timeout: 60_000 }, async () => {
    const alice = deriveIdentity('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about', TEST_NETWORK);
    const fresh = deriveIdentity('legal winner thank year wave sausage worth useful legal winner thank yellow', TEST_NETWORK);
    const quorum = await getQuorum(TEST_DAEMON);
    const store = new MemoryStore();
    await store.saveVault(await createVault({ network: TEST_NETWORK, nodePubkeys: quorum.nodePubkeys, threshold: quorum.threshold, csvBlocks: 2, userKeyDescriptor: alice.userKeyDescriptor }));
    await store.saveVault(await createVault({ network: TEST_NETWORK, nodePubkeys: quorum.nodePubkeys, threshold: quorum.threshold, csvBlocks: 144, userKeyDescriptor: alice.userKeyDescriptor }));

    const persisted = await store.getVaults();
    const visible = vaultsForIdentity(persisted, fresh);

    expect(visible).toEqual([]);
    expect(await store.getVaults()).toHaveLength(2);
  });

  it('round-trips vaults and receipts through save and get', async () => {
    const store = new MemoryStore();
    const vault = makeVault(VAULT_A, 40000n);
    const receipt = makeReceipt('AA'.repeat(32), 500n);

    await store.saveVault(vault);
    await store.saveReceipt(receipt);

    const vaults = await store.getVaults();
    const receipts = await store.getReceipts();

    expect(vaults).toHaveLength(1);
    expect(vaults[0].address).toBe(VAULT_A);
    expect(vaults[0].funding!.valueSats).toBe(40000n);
    expect(receipts).toHaveLength(1);
    // Canonicalised to lowercase on save.
    expect(receipts[0].txHash).toBe('aa'.repeat(32));
    expect(receipts[0].amountSats).toBe(500n);
  });

  it('upserts by funding identity: same vaultIdHex, one row', async () => {
    const store = new MemoryStore();
    await store.saveVault(makeVault(VAULT_A, 40000n));
    await store.saveVault(makeVault(VAULT_A, 39999n));

    const vaults = await store.getVaults();
    expect(vaults).toHaveLength(1);
    expect(vaults[0].funding!.valueSats).toBe(39999n);
  });

  it('keeps sibling funding records that share one address (real wallet shape)', async () => {
    const store = new MemoryStore();
    const round1 = makeVault(VAULT_A, 40000n);
    const round2 = { ...makeVault(VAULT_A, 40000n), vaultIdHex: 'cd'.repeat(32) };
    const round3 = { ...makeVault(VAULT_A, 39999n), vaultIdHex: 'ef'.repeat(32) };

    await store.saveVault(round1);
    await store.saveVault(round2);
    await store.saveVault(round3);

    const vaults = await store.getVaults();
    expect(vaults).toHaveLength(3);
    expect(new Set(vaults.map(v => v.vaultIdHex)).size).toBe(3);
    // all three share the address - that is the point
    expect(vaults.every(v => v.address === VAULT_A)).toBe(true);
  });

  it('funding transition (address:createdAt -> vaultIdHex) leaves one row', async () => {
    const store = new MemoryStore();
    // Derived, unfunded record: vaultIdHex '' -> keyed address:createdAt.
    const derived = { ...makeVault(VAULT_A, 0n), vaultIdHex: '', funding: undefined };
    await store.saveVault(derived);
    expect(await store.getVaults()).toHaveLength(1);

    // Funding assigns the vault id: same record under a new key.
    const funded = { ...derived, vaultIdHex: 'ab'.repeat(32), funding: { txid: '11'.repeat(32) as import('../src/types.js').DisplayTxid, vout: 0, valueSats: 40000n } };
    await store.saveVault(funded);

    const vaults = await store.getVaults();
    expect(vaults).toHaveLength(1);
    expect(vaults[0].vaultIdHex).toBe('ab'.repeat(32));
    expect(vaults[0].funding!.valueSats).toBe(40000n);
  });

  it('a sibling funded record at the same address survives the transition', async () => {
    const store = new MemoryStore();
    const sibling = { ...makeVault(VAULT_A, 39999n), vaultIdHex: 'cd'.repeat(32) };
    const derived = { ...makeVault(VAULT_A, 0n), vaultIdHex: '', funding: undefined, createdAt: 1700000001000 };
    await store.saveVault(sibling);
    await store.saveVault(derived);

    const funded = { ...derived, vaultIdHex: 'ab'.repeat(32), funding: { txid: '11'.repeat(32) as import('../src/types.js').DisplayTxid, vout: 0, valueSats: 40000n } };
    await store.saveVault(funded);

    const vaults = await store.getVaults();
    expect(vaults).toHaveLength(2);
    expect(new Set(vaults.map(v => v.vaultIdHex))).toEqual(new Set(['cd'.repeat(32), 'ab'.repeat(32)]));
  });

  it('normalizes receipt txHash case so a re-save cannot duplicate', async () => {
    const store = new MemoryStore();
    await store.saveReceipt(makeReceipt('AB'.repeat(32), 500n));
    // Same tx with the other case (WSS lowercase vs REST uppercase).
    await store.saveReceipt(makeReceipt('ab'.repeat(32), 500n));

    const receipts = await store.getReceipts();
    expect(receipts).toHaveLength(1);
    // Canonicalised to lowercase on save, matching IndexedDbStore.
    expect(receipts[0].txHash).toBe('ab'.repeat(32));
  });

  it('preserves Buffer-bearing p2tr across the snapshot round-trip (lossless)', async () => {
    // A real VaultRecord carries p2tr with Buffer fields (output, control
    // blocks, leaf hashes). The snapshot must round-trip them as Buffers, not
    // as JSON's lossy { type: 'Buffer', data: [...] } object form.
    const vault = makeVault(VAULT_A, 40000n);
    const p2tr = {
      output: Buffer.from('5120' + 'ab'.repeat(32), 'hex'),
      exitControlBlock: Buffer.from('c0' + 'cd'.repeat(32), 'hex'),
    } as unknown as VaultP2tr;
    vault.p2tr = p2tr;

    const store = new MemoryStore();
    await store.saveVault(vault);
    const restored = (await MemoryStore.fromSnapshot(store.exportSnapshot()).getVaults())[0];

    expect(Buffer.isBuffer(restored.p2tr?.output)).toBe(true);
    expect(restored.p2tr!.output.equals(p2tr.output)).toBe(true);
    expect(Buffer.isBuffer(restored.p2tr?.exitControlBlock)).toBe(true);
    expect(restored.p2tr!.exitControlBlock.equals(p2tr.exitControlBlock)).toBe(true);
  });

  it('clear empties both collections', async () => {
    const store = new MemoryStore();
    await store.saveVault(makeVault(VAULT_A, 40000n));
    await store.saveVault(makeVault(VAULT_B, 1000n));
    await store.saveReceipt(makeReceipt('cd'.repeat(32), 500n));

    await store.clear();

    expect(await store.getVaults()).toHaveLength(0);
    expect(await store.getReceipts()).toHaveLength(0);
  });

  it('persists across a simulated reboot via exportSnapshot / fromSnapshot', async () => {
    // "Reboot": build store, persist, drop it, rebuild from the snapshot.
    const live = new MemoryStore();
    await live.saveVault(makeVault(VAULT_A, 40000n));
    await live.saveReceipt(makeReceipt('AB'.repeat(32), 500n));
    const snapshot = live.exportSnapshot();

    // New process "boots" and restores the exact bytes.
    const rebooted = MemoryStore.fromSnapshot(snapshot);

    const vaults = await rebooted.getVaults();
    const receipts = await rebooted.getReceipts();
    expect(vaults).toHaveLength(1);
    expect(vaults[0].address).toBe(VAULT_A);
    // Bigint survived the JSON round-trip intact (not a string).
    expect(vaults[0].funding!.valueSats).toBe(40000n);
    expect(typeof vaults[0].funding!.valueSats).toBe('bigint');
    expect(receipts).toHaveLength(1);
    expect(receipts[0].amountSats).toBe(500n);
    expect(typeof receipts[0].amountSats).toBe('bigint');
  });

  it('fromSnapshot drops a stale pre-funding incarnation regardless of array order', async () => {
    // A snapshot written by older code could contain BOTH incarnations of one
    // record (the pre-funding `address:createdAt` row and its funded
    // successor). Loading must keep exactly one row per record, whichever
    // order the two appear in.
    const funded = makeVault(VAULT_A, 40000n); // has vaultIdHex
    const stalePreFunding = {
      ...funded,
      vaultIdHex: '',
      funding: undefined,
    };
    for (const rows of [[stalePreFunding, funded], [funded, stalePreFunding]]) {
      const snapshot = serializeJson({ vaults: rows, receipts: [] });
      const restored = MemoryStore.fromSnapshot(snapshot);
      const vaults = await restored.getVaults();
      expect(vaults).toHaveLength(1);
      expect(vaults[0].vaultIdHex).toBe(funded.vaultIdHex);
    }
  });

  it('returns defensive vault copies so callers cannot mutate stored state', async () => {
    const store = new MemoryStore();
    const vault = makeVault(VAULT_A, 40000n);
    await store.saveVault(vault);
    const returned = (await store.getVaults())[0];
    returned.csvBlocks = 999;
    returned.userKeyDescriptor.index = 99;
    expect((await store.getVaults())[0].csvBlocks).toBe(2);
    expect((await store.getVaults())[0].userKeyDescriptor.index).toBe(0);
  });

  it('returns defensive receipt copies so callers cannot mutate stored state', async () => {
    const store = new MemoryStore();
    await store.saveReceipt(makeReceipt('aa'.repeat(32), 500n));
    const returned = (await store.getReceipts())[0];
    returned.amountSats = 999n;
    expect((await store.getReceipts())[0].amountSats).toBe(500n);
  });

  it('round-trips recipient verifications through save and get (fix 2)', async () => {
    const store = new MemoryStore();
    await store.saveVerification({
      vtxoId: 'CD'.repeat(32),
      txHash: 'ab'.repeat(32),
      checkedAt: 1700000000000,
      checks: [
        { id: 'unspent', label: 'VTXO unspent on the daemon ledger', status: 'pass', detail: 'Unspent.' },
        { id: 'receipt', label: 'Receipt matches', status: 'pass', detail: 'Matches.' },
        { id: 'hat', label: 'HAT proof fetched', status: 'pass', detail: 'Fetched.' },
        { id: 'rip', label: 'HAT present in the RIP epoch chain', status: 'pass', detail: 'Present.' },
      ],
      outcome: 'verified',
    });
    const records = await store.getVerifications();
    expect(records).toHaveLength(1);
    // Key canonicalised to lowercase so a re-check cannot mint a duplicate.
    expect(records[0].vtxoId).toBe('cd'.repeat(32));
    expect(records[0].outcome).toBe('verified');
    expect(records[0].checks).toHaveLength(4);
  });

  it('persists verifications across a simulated reboot, and tolerates a pre-fix-2 snapshot without them', async () => {
    const live = new MemoryStore();
    await live.saveVerification({
      vtxoId: 'cd'.repeat(32),
      checkedAt: 1700000000000,
      checks: [{ id: 'unspent', label: 'VTXO unspent', status: 'fail', detail: 'Spent.' }],
      outcome: 'failed',
    });
    const rebooted = MemoryStore.fromSnapshot(live.exportSnapshot());
    const records = await rebooted.getVerifications();
    expect(records).toHaveLength(1);
    expect(records[0].outcome).toBe('failed');

    // A snapshot written before fix 2 has no verifications field at all.
    const legacy = MemoryStore.fromSnapshot(serializeJson({ vaults: [], receipts: [] }));
    expect(await legacy.getVerifications()).toHaveLength(0);
  });

  it('satisfies the RipcordStore contract', async () => {
    const store: RipcordStore = new MemoryStore();
    await store.saveVault(makeVault(VAULT_A, 1n));
    expect((await store.getVaults()).length).toBe(1);
  });
});

describe('IndexedDbStore', () => {
  it('fails fast with a clear error when IndexedDB is unavailable (Node env)', () => {
    // Node has no IndexedDB; the store must surface a clear, actionable error
    // rather than failing later with an obscure TypeError. It is exercised
    // for real in-browser when the wallet app (Phase 10+) loads.
    expect(() => new IndexedDbStore()).toThrow(/IndexedDbStore requires an IndexedDB/);
  });
});
