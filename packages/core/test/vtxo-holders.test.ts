import { describe, it, expect } from 'vitest';
import {
  assessOutstandingVtxos,
  describeOutstandingVtxos,
  hasKnownOutstanding,
  toCertificateLine,
  OUTSTANDING_VTXOS_INCOMPLETE_REASON,
} from '../src/vtxoHolders.js';
import {
  buildExitCertificate,
  certificateSummaryText,
} from '../src/exitCertificate.js';
import type { PaymentReceipt } from '../src/types.js';
import type { ExitReadiness } from '../src/types.js';
import { TEST_NETWORK } from './live-fixtures.js';

/**
 * Fix 1 (2026-12-07), steps 5-6 only. The settlement half (steps 2-4) was
 * STOPPED at step 1: live probes against the signet daemon showed a
 * complete holder set for one vault's value cannot be enumerated (no
 * VTXO->tx link, no vault linkage on VTXO records), so no refund settles
 * holders and no settlement-math test is faked here. What these tests pin:
 * the outstanding-VTXO reporting is honest about what it knows, sums
 * exactly, always reports itself incomplete, fails loudly when the daemon
 * cannot be reached, and never changes the certificate's four checks.
 *
 * All hermetic: the daemon leg is a fetchImpl stub returning the exact
 * /tachi_vtxoLocked shape the live daemon returned on 2026-12-07.
 */

const VAULT_ADDRESS = 'tb1pu74j2da46j0fwqcf4tsxa8jf7dkwrj07h02yaj8q68x2pd8ecvvsdva42j';
const OWNER = 'f'.repeat(64);
const OTHER = 'a'.repeat(64);
const BASE_URL = 'https://rpc-signet.tachibtc.com';

function lockedFetch(vtxos: Array<{ id: string; owner: string; amount: number; spent: boolean; height: number }>): typeof fetch {
  return (async () =>
    new Response(
      JSON.stringify({ vault: VAULT_ADDRESS, count: vtxos.length, vtxos }),
      { status: 200 },
    )) as typeof fetch;
}

function failingFetch(): typeof fetch {
  return (async () => {
    throw new Error('Failed to fetch');
  }) as typeof fetch;
}

function receipt(over: Partial<PaymentReceipt> = {}): PaymentReceipt {
  return {
    txHash: 'b'.repeat(64),
    epoch: 1,
    code: 0,
    fromXOnly: OWNER as PaymentReceipt['fromXOnly'],
    toXOnly: OTHER as PaymentReceipt['toXOnly'],
    amountSats: 5000n,
    feeSats: 1n,
    ...over,
  };
}

describe('vtxoHolders: assessOutstandingVtxos (reporting only, never settles)', () => {
  it('sums locked VTXOs and known-sent receipts exactly', async () => {
    const assessment = await assessOutstandingVtxos({
      vaultAddress: VAULT_ADDRESS,
      ownerXOnly: OWNER,
      baseUrl: BASE_URL,
      receipts: [
        receipt({ txHash: 'c'.repeat(64), amountSats: 5000n }),
        receipt({ txHash: 'd'.repeat(64), toXOnly: 'e'.repeat(64) as PaymentReceipt['toXOnly'], amountSats: 2500n }),
      ],
      fetchImpl: lockedFetch([
        { id: '1'.repeat(64), owner: OWNER, amount: 9999, spent: false, height: 2124584 },
        { id: '2'.repeat(64), owner: OWNER, amount: 100, spent: false, height: 2124585 },
      ]),
      now: 1700000000,
    });
    expect(assessment.locked).toHaveLength(2);
    expect(assessment.lockedTotalSats).toBe(10099n);
    expect(assessment.firstHopTransfers).toHaveLength(2);
    expect(assessment.firstHopTransferTotalSats).toBe(7500n);
    expect(hasKnownOutstanding(assessment)).toBe(true);
    expect(assessment.checkedAt).toBe(1700000000);
  });

  it('is always incomplete, even with an empty result', async () => {
    const assessment = await assessOutstandingVtxos({
      vaultAddress: VAULT_ADDRESS,
      ownerXOnly: OWNER,
      baseUrl: BASE_URL,
      receipts: [],
      fetchImpl: lockedFetch([]),
    });
    expect(assessment.complete).toBe(false);
    expect(assessment.incompletenessReason).toBe(OUTSTANDING_VTXOS_INCOMPLETE_REASON);
    expect(assessment.lockedTotalSats).toBe(0n);
    expect(assessment.firstHopTransferTotalSats).toBe(0n);
    expect(hasKnownOutstanding(assessment)).toBe(false);
    // Empty must not read as "proven none outstanding".
    expect(describeOutstandingVtxos(assessment)).toContain('cannot be listed');
    // And the recipient caveat must not dangle when there are no transfers.
    expect(describeOutstandingVtxos(assessment)).not.toContain('Those recipients');
  });

  it('counts only receipts sent from the vault owner key', async () => {
    const assessment = await assessOutstandingVtxos({
      vaultAddress: VAULT_ADDRESS,
      ownerXOnly: OWNER,
      baseUrl: BASE_URL,
      receipts: [
        receipt({ amountSats: 5000n }),
        // Received BY the owner, or sent by someone else: not our sends.
        receipt({ txHash: 'e'.repeat(64), fromXOnly: OTHER as PaymentReceipt['fromXOnly'], toXOnly: OWNER as PaymentReceipt['toXOnly'], amountSats: 999999n }),
      ],
      fetchImpl: lockedFetch([]),
    });
    expect(assessment.firstHopTransfers).toHaveLength(1);
    expect(assessment.firstHopTransferTotalSats).toBe(5000n);
  });

  it('fails loudly when the daemon cannot be reached, never a silent empty set', async () => {
    await expect(
      assessOutstandingVtxos({
        vaultAddress: VAULT_ADDRESS,
        ownerXOnly: OWNER,
        baseUrl: BASE_URL,
        receipts: [],
        fetchImpl: failingFetch(),
      }),
    ).rejects.toThrow();
  });

  it('rejects a bad owner key instead of querying with it', async () => {
    await expect(
      assessOutstandingVtxos({
        vaultAddress: VAULT_ADDRESS,
        ownerXOnly: 'not-a-key',
        baseUrl: BASE_URL,
        receipts: [],
        fetchImpl: lockedFetch([]),
      }),
    ).rejects.toThrow(/x-only/);
  });

  it('describes known outstanding in plain words', async () => {
    const assessment = await assessOutstandingVtxos({
      vaultAddress: VAULT_ADDRESS,
      ownerXOnly: OWNER,
      baseUrl: BASE_URL,
      receipts: [receipt({ amountSats: 5000n })],
      fetchImpl: lockedFetch([
        { id: '1'.repeat(64), owner: OWNER, amount: 9999, spent: false, height: 2124584 },
      ]),
    });
    const text = describeOutstandingVtxos(assessment);
    expect(text).toContain('9999 sats');
    expect(text).toContain('5000 sats');
    expect(text).toContain('pays the vault owner, not VTXO holders');
    // First-hop volume is labelled as such, never as a holder balance.
    expect(text).toContain('first-hop');
    expect(text).toContain('not a current holder balance');
    expect(text).toContain('not attributable to this vault');
  });

  it('refuses to round a first-hop total past Number.MAX_SAFE_INTEGER', async () => {
    const assessment = await assessOutstandingVtxos({
      vaultAddress: VAULT_ADDRESS,
      ownerXOnly: OWNER,
      baseUrl: BASE_URL,
      receipts: [receipt({ amountSats: BigInt(Number.MAX_SAFE_INTEGER) + 1n })],
      fetchImpl: lockedFetch([]),
    });
    expect(() => toCertificateLine(assessment)).toThrow(/MAX_SAFE_INTEGER/);
  });

  it('accepts a local IPv6 daemon URL (http://[::1]:port)', async () => {
    // URL.hostname returns "[::1]" with brackets; before the fix the
    // local-http exception missed it and the SDK rejected the URL.
    const assessment = await assessOutstandingVtxos({
      vaultAddress: VAULT_ADDRESS,
      ownerXOnly: OWNER,
      baseUrl: 'http://[::1]:8080',
      receipts: [],
      fetchImpl: lockedFetch([]),
    });
    expect(assessment.lockedTotalSats).toBe(0n);
    expect(assessment.complete).toBe(false);
  });
});

const USER_KEY_HEX = 'e7ab2537b5d49e970309aae06e9e49f36ce1c9febbd44ec8e0d1cca0b4f9c319';

const readiness = (over: Partial<ExitReadiness> = {}): ExitReadiness => ({
  status: 'live',
  confirmations: 1008,
  requiredConfirmations: 1008,
  confirmationsRemaining: 0,
  ...over,
});

const vaultView = () => ({
  csvBlocks: 2,
  exitScript: 'OP_2 OP_CHECKSEQUENCEVERIFY OP_DROP ' + USER_KEY_HEX + ' OP_CHECKSIG',
  userKeyHex: USER_KEY_HEX,
  address: 'bcrt1pqqwtv6xnqvx3jnfttse3rqamgdpeppak62ldmej4af7gslcp5w2sr5nw2t',
});

describe('exitCertificate: outstanding-VTXOs line (Fix 1, step 5)', () => {
  it('keeps four checks and 4/4 when outstanding VTXOs are known', async () => {
    const assessment = await assessOutstandingVtxos({
      vaultAddress: VAULT_ADDRESS,
      ownerXOnly: OWNER,
      baseUrl: BASE_URL,
      receipts: [receipt({ amountSats: 5000n })],
      fetchImpl: lockedFetch([
        { id: '1'.repeat(64), owner: OWNER, amount: 9999, spent: false, height: 2124584 },
      ]),
    });
    const cert = buildExitCertificate(vaultView(), readiness(), {
      network: TEST_NETWORK,
      treeVerified: true,
      now: 0,
      outstandingVtxos: toCertificateLine(assessment),
    });
    expect(cert.checks).toHaveLength(4);
    expect(cert.passed).toBe(4);
    expect(cert.outstandingVtxos?.lockedTotalSats).toBe(9999);
    expect(cert.outstandingVtxos?.firstHopTransferTotalSats).toBe(5000);
    expect(cert.outstandingVtxos?.complete).toBe(false);
    const text = certificateSummaryText(cert);
    expect(text).toContain('4/4 checks pass');
    expect(text).toContain('9999 sats still locked');
    expect(text).toContain('5000 sats in 1 transfer');
    expect(text).toContain('not a current holder balance');
    expect(text).toContain('pays the vault owner, not VTXO holders');
  });

  it('says none known without claiming proof when the lists are empty', () => {
    const cert = buildExitCertificate(vaultView(), readiness(), {
      network: TEST_NETWORK,
      treeVerified: true,
      now: 0,
      outstandingVtxos: {
        lockedCount: 0,
        lockedTotalSats: 0,
        firstHopTransferCount: 0,
        firstHopTransferTotalSats: 0,
        complete: false,
        note: OUTSTANDING_VTXOS_INCOMPLETE_REASON,
      },
    });
    expect(certificateSummaryText(cert)).toContain('none known');
    expect(certificateSummaryText(cert)).toContain('not proof none exist');
  });

  it('is null and changes nothing when the check never ran', () => {
    const cert = buildExitCertificate(vaultView(), readiness(), {
      network: TEST_NETWORK,
      treeVerified: true,
      now: 0,
    });
    expect(cert.outstandingVtxos).toBeNull();
    expect(cert.passed).toBe(4);
    expect(certificateSummaryText(cert)).not.toContain('Outstanding VTXOs');
  });
});
