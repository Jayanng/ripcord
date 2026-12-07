import { describe, it, expect } from 'vitest';
import { createServer, type Server } from 'node:http';
import {
  deriveVerificationOutcome,
  findMatchingReceipt,
  verificationBadgeFor,
  verificationOutcomeOf,
  verifyReceivedVtxo,
  type ReceivedVtxoVerification,
  type VerificationCheckResult,
} from '../src/recipientVerification.js';
import type { PaymentReceipt, XOnlyHex } from '../src/types.js';

const USER = 'aa'.repeat(32);
const PEER = 'bb'.repeat(32);
const VTXO_ID = 'cd'.repeat(32);
const TX_HASH = 'ab'.repeat(32);
const EPOCH = 12345;
const AMOUNT = 9999n;

function makeReceipt(overrides: Partial<PaymentReceipt> = {}): PaymentReceipt {
  return {
    txHash: TX_HASH,
    epoch: EPOCH,
    code: 0,
    fromXOnly: PEER as XOnlyHex,
    toXOnly: USER as XOnlyHex,
    amountSats: AMOUNT,
    feeSats: 1n,
    ...overrides,
  };
}

describe('findMatchingReceipt', () => {
  it('matches a peer receipt on amount and epoch', () => {
    const found = findMatchingReceipt(
      { amountSats: AMOUNT, height: EPOCH },
      [makeReceipt()],
      USER,
    );
    expect(found?.txHash).toBe(TX_HASH);
  });

  it('rejects a self-transfer receipt (from == user)', () => {
    const found = findMatchingReceipt(
      { amountSats: AMOUNT, height: EPOCH },
      [makeReceipt({ fromXOnly: USER as XOnlyHex })],
      USER,
    );
    expect(found).toBeUndefined();
  });

  it('rejects a receipt to someone else', () => {
    const found = findMatchingReceipt(
      { amountSats: AMOUNT, height: EPOCH },
      [makeReceipt({ toXOnly: PEER as XOnlyHex })],
      USER,
    );
    expect(found).toBeUndefined();
  });

  it('rejects a wrong amount or a wrong epoch', () => {
    expect(findMatchingReceipt({ amountSats: 1n, height: EPOCH }, [makeReceipt()], USER)).toBeUndefined();
    expect(findMatchingReceipt({ amountSats: AMOUNT, height: EPOCH + 1 }, [makeReceipt()], USER)).toBeUndefined();
  });

  it('falls back to an amount-only match while the epoch is unconfirmed (height 0)', () => {
    const found = findMatchingReceipt({ amountSats: AMOUNT, height: 0 }, [makeReceipt()], USER);
    expect(found?.txHash).toBe(TX_HASH);
  });

  it('matches nothing without a wallet identity (audit fix 2)', () => {
    // With no identity the sender/recipient checks cannot run, so even an
    // amount-and-epoch match must not be accepted: it could be a receipt
    // for someone else or a self-payment.
    const found = findMatchingReceipt({ amountSats: AMOUNT, height: EPOCH }, [makeReceipt()], '');
    expect(found).toBeUndefined();
  });
});

describe('deriveVerificationOutcome', () => {
  const pass = (id: VerificationCheckResult['id']): VerificationCheckResult => ({
    id, label: id, status: 'pass', detail: '',
  });
  const fail = (id: VerificationCheckResult['id']): VerificationCheckResult => ({
    id, label: id, status: 'fail', detail: '',
  });
  const unavailable = (id: VerificationCheckResult['id']): VerificationCheckResult => ({
    id, label: id, status: 'unavailable', detail: '',
  });

  it('is verified only when every check passes', () => {
    expect(deriveVerificationOutcome([pass('unspent'), pass('receipt'), pass('hat'), pass('rip')])).toBe('verified');
  });

  it('is failed when any check fails, even if another could not run', () => {
    expect(deriveVerificationOutcome([pass('unspent'), fail('hat'), unavailable('rip')])).toBe('failed');
  });

  it('is incomplete when a check could not run and none failed', () => {
    expect(deriveVerificationOutcome([pass('unspent'), unavailable('receipt')])).toBe('incomplete');
  });

  it('is incomplete with no checks at all', () => {
    expect(deriveVerificationOutcome([])).toBe('incomplete');
  });
});

describe('verificationBadgeFor', () => {
  const record = (outcome: ReceivedVtxoVerification['outcome']): ReceivedVtxoVerification => ({
    vtxoId: VTXO_ID, checkedAt: 0, checks: [], outcome,
  });
  it('reads Unverified with no record or an incomplete one', () => {
    expect(verificationBadgeFor(undefined)).toBe('unverified');
    expect(verificationBadgeFor(record('incomplete'))).toBe('unverified');
  });
  it('reads Verified and Check failed from the checks, never from a bare stored outcome', () => {
    // A record with no checks behind it reads Unverified even when its
    // stored outcome claims verified or failed: the checks are the evidence.
    expect(verificationBadgeFor(record('verified'))).toBe('unverified');
    expect(verificationBadgeFor(record('failed'))).toBe('unverified');
  });
});

describe('verificationOutcomeOf (audit fix 2)', () => {
  const pass = (id: VerificationCheckResult['id']): VerificationCheckResult => ({
    id, label: id, status: 'pass', detail: '',
  });
  const fail = (id: VerificationCheckResult['id']): VerificationCheckResult => ({
    id, label: id, status: 'fail', detail: '',
  });
  it('never trusts a stored outcome that disagrees with the checks', () => {
    // A record claiming verified while a check failed must read failed.
    const lying: ReceivedVtxoVerification = {
      vtxoId: VTXO_ID, checkedAt: 0,
      checks: [pass('unspent'), pass('receipt'), fail('hat'), pass('rip')],
      outcome: 'verified',
    };
    expect(verificationOutcomeOf(lying)).toBe('failed');
    expect(verificationBadgeFor(lying)).toBe('failed');
  });
  it('requires all four checks present before anything reads verified', () => {
    // Three passes and a stored verified outcome is still incomplete.
    const short: ReceivedVtxoVerification = {
      vtxoId: VTXO_ID, checkedAt: 0,
      checks: [pass('unspent'), pass('receipt'), pass('hat')],
      outcome: 'verified',
    };
    expect(verificationOutcomeOf(short)).toBe('incomplete');
    expect(verificationBadgeFor(short)).toBe('unverified');
  });
  it('reads verified when all four checks pass', () => {
    const full: ReceivedVtxoVerification = {
      vtxoId: VTXO_ID, checkedAt: 0,
      checks: [pass('unspent'), pass('receipt'), pass('hat'), pass('rip')],
      outcome: 'incomplete',
    };
    expect(verificationOutcomeOf(full)).toBe('verified');
    expect(verificationBadgeFor(full)).toBe('verified');
  });
  it('never throws on malformed stored checks, and never reads verified from them', () => {
    const malformed = {
      vtxoId: VTXO_ID, checkedAt: 0,
      checks: [null, pass('unspent'), { id: 'receipt', status: 'pass' }],
      outcome: 'verified',
    } as unknown as ReceivedVtxoVerification;
    expect(verificationOutcomeOf(malformed)).toBe('incomplete');
    expect(verificationBadgeFor(malformed)).toBe('unverified');
    const notArray = {
      vtxoId: VTXO_ID, checkedAt: 0, checks: 'nope', outcome: 'verified',
    } as unknown as ReceivedVtxoVerification;
    expect(verificationOutcomeOf(notArray)).toBe('incomplete');
  });
});

/** Canned daemon behind a local HTTP server: /tachi_vtxo, HAT and RIP. */
interface DaemonBehaviour {
  /** spent flag on /tachi_vtxo; 'missing' answers 404; 'down' is unused (server stays up). */
  vtxoSpent?: boolean | 'missing';
  /** HTTP status for the HAT fetch; 200 serves the canned HAT. */
  hatStatus?: number;
  /** When false, the RIP StateDiff does not contain the HAT value. */
  ripContainsHat?: boolean;
}

function buildRipBody(hatProof: string, containsHat: boolean): unknown {
  const stem = 'ab'.repeat(31);
  const suffix = 0x66;
  const key = Buffer.from(stem + suffix.toString(16).padStart(2, '0'), 'hex').toString('base64');
  return {
    rip: {
      Origin: {
        Keys: [key],
        EpochNum: EPOCH,
        Root: 'root',
        Commitment: 'commitment',
        StateDiff: [
          {
            stem: `0x${stem}`,
            suffixDiffs: [{ suffix, currentValue: containsHat ? hatProof : '00'.repeat(32) }],
          },
        ],
        Proof: {
          ipaProof: { cl: [], cr: [], finalEvaluation: 'f' },
          commitmentsByPath: [],
          d: 'd',
          otherStems: null,
          depthExtensionPresent: false,
        },
      },
      Chain: null,
      FinalRoot: 'root',
      VTXOID: [...Buffer.from(VTXO_ID, 'hex')],
      PSBTPayload: null,
      BTCHeight: 0,
      BTCTimestamp: 0,
    },
  };
}

async function withDaemon(
  behaviour: DaemonBehaviour,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const hatProof = '12'.repeat(32);
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '', 'http://127.0.0.1');
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (url.pathname === '/tachi_vtxo') {
      if (behaviour.vtxoSpent === 'missing') return send(404, 'vtxo not found');
      return send(200, {
        id: VTXO_ID, owner: USER, amount: Number(AMOUNT),
        spent: behaviour.vtxoSpent ?? false, height: EPOCH, script: '',
      });
    }
    if (url.pathname === '/tachi_tx' && url.searchParams.get('hat') === 'true') {
      if ((behaviour.hatStatus ?? 200) !== 200) {
        res.writeHead(behaviour.hatStatus ?? 500, { 'content-type': 'text/plain' });
        res.end('transaction not found');
        return;
      }
      return send(200, {
        hat: { proof: hatProof, vtxo_id: VTXO_ID, btc_height: 0, btc_timestamp: 0 },
      });
    }
    if (url.pathname === '/tachi_tx' && url.searchParams.get('rip') === 'true') {
      return send(200, buildRipBody(hatProof, behaviour.ripContainsHat ?? true));
    }
    return send(404, 'unknown route');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

function statusOf(result: ReceivedVtxoVerification, id: VerificationCheckResult['id']) {
  return result.checks.find(check => check.id === id)?.status;
}

describe('verifyReceivedVtxo', () => {
  it('verifies all four checks when the daemon, receipt and proofs agree', async () => {
    await withDaemon({}, async baseUrl => {
      const result = await verifyReceivedVtxo({
        vtxoId: VTXO_ID,
        amountSats: AMOUNT,
        epoch: EPOCH,
        userXOnly: USER,
        receipts: [makeReceipt()],
        baseUrl,
      });
      expect(result.outcome).toBe('verified');
      expect(result.vtxoId).toBe(VTXO_ID);
      expect(result.txHash).toBe(TX_HASH);
      expect(result.checks).toHaveLength(4);
      for (const id of ['unspent', 'receipt', 'hat', 'rip'] as const) {
        expect(statusOf(result, id)).toBe('pass');
      }
    });
  });

  it('fails the unspent check when the daemon lists the VTXO as spent', async () => {
    await withDaemon({ vtxoSpent: true }, async baseUrl => {
      const result = await verifyReceivedVtxo({
        vtxoId: VTXO_ID,
        amountSats: AMOUNT,
        epoch: EPOCH,
        userXOnly: USER,
        receipts: [makeReceipt()],
        baseUrl,
      });
      expect(statusOf(result, 'unspent')).toBe('fail');
      expect(result.outcome).toBe('failed');
    });
  });

  it('fails the unspent check when the daemon has no such VTXO (404)', async () => {
    await withDaemon({ vtxoSpent: 'missing' }, async baseUrl => {
      const result = await verifyReceivedVtxo({
        vtxoId: VTXO_ID,
        amountSats: AMOUNT,
        epoch: EPOCH,
        userXOnly: USER,
        receipts: [makeReceipt()],
        baseUrl,
      });
      expect(statusOf(result, 'unspent')).toBe('fail');
      expect(result.outcome).toBe('failed');
    });
  });

  it('marks receipt, HAT and RIP as could-not-check when no receipt is stored', async () => {
    await withDaemon({}, async baseUrl => {
      const result = await verifyReceivedVtxo({
        vtxoId: VTXO_ID,
        amountSats: AMOUNT,
        epoch: EPOCH,
        userXOnly: USER,
        receipts: [],
        baseUrl,
      });
      expect(statusOf(result, 'unspent')).toBe('pass');
      expect(statusOf(result, 'receipt')).toBe('unavailable');
      expect(statusOf(result, 'hat')).toBe('unavailable');
      expect(statusOf(result, 'rip')).toBe('unavailable');
      expect(result.outcome).toBe('incomplete');
      expect(result.txHash).toBeUndefined();
    });
  });

  it('marks every daemon check as could-not-check when the daemon is unreachable, never a pass', async () => {
    const result = await verifyReceivedVtxo({
      vtxoId: VTXO_ID,
      amountSats: AMOUNT,
      epoch: EPOCH,
      userXOnly: USER,
      receipts: [makeReceipt()],
      baseUrl: 'http://127.0.0.1:1',
      timeoutMs: 2000,
    });
    expect(statusOf(result, 'unspent')).toBe('unavailable');
    expect(statusOf(result, 'receipt')).toBe('pass');
    expect(statusOf(result, 'hat')).toBe('unavailable');
    expect(statusOf(result, 'rip')).toBe('unavailable');
    expect(result.outcome).toBe('incomplete');
  });

  it('fails the HAT check on a daemon 404 and leaves RIP as could-not-check', async () => {
    await withDaemon({ hatStatus: 404 }, async baseUrl => {
      const result = await verifyReceivedVtxo({
        vtxoId: VTXO_ID,
        amountSats: AMOUNT,
        epoch: EPOCH,
        userXOnly: USER,
        receipts: [makeReceipt()],
        baseUrl,
      });
      expect(statusOf(result, 'hat')).toBe('fail');
      expect(statusOf(result, 'rip')).toBe('unavailable');
      expect(result.outcome).toBe('failed');
    });
  });

  it('fails the RIP check when the HAT value is not in the epoch chain', async () => {
    await withDaemon({ ripContainsHat: false }, async baseUrl => {
      const result = await verifyReceivedVtxo({
        vtxoId: VTXO_ID,
        amountSats: AMOUNT,
        epoch: EPOCH,
        userXOnly: USER,
        receipts: [makeReceipt()],
        baseUrl,
      });
      expect(statusOf(result, 'hat')).toBe('pass');
      expect(statusOf(result, 'rip')).toBe('fail');
      expect(result.outcome).toBe('failed');
    });
  });

  it('marks the receipt check as could-not-check while the epoch is unconfirmed, never a pass (audit fix 2)', async () => {
    await withDaemon({}, async baseUrl => {
      const result = await verifyReceivedVtxo({
        vtxoId: VTXO_ID,
        amountSats: AMOUNT,
        epoch: 0,
        userXOnly: USER,
        receipts: [makeReceipt({ epoch: 0 })],
        baseUrl,
      });
      // The amount-only candidate still feeds the HAT check, but the
      // receipt check itself never passes without the epoch comparison,
      // and the RIP check cannot run, so verified is unreachable here.
      expect(statusOf(result, 'unspent')).toBe('pass');
      expect(statusOf(result, 'receipt')).toBe('unavailable');
      expect(statusOf(result, 'hat')).toBe('pass');
      expect(statusOf(result, 'rip')).toBe('unavailable');
      expect(result.outcome).toBe('incomplete');
    });
  });

  it('marks receipt, HAT and RIP as could-not-check without a wallet identity (audit fix 2)', async () => {
    await withDaemon({}, async baseUrl => {
      const result = await verifyReceivedVtxo({
        vtxoId: VTXO_ID,
        amountSats: AMOUNT,
        epoch: EPOCH,
        userXOnly: '',
        receipts: [makeReceipt()],
        baseUrl,
      });
      expect(statusOf(result, 'unspent')).toBe('pass');
      expect(statusOf(result, 'receipt')).toBe('unavailable');
      expect(statusOf(result, 'hat')).toBe('unavailable');
      expect(statusOf(result, 'rip')).toBe('unavailable');
      expect(result.outcome).toBe('incomplete');
    });
  });

  it('throws on a malformed VTXO id instead of returning a result', async () => {
    await expect(verifyReceivedVtxo({
      vtxoId: 'not-hex',
      amountSats: AMOUNT,
      epoch: EPOCH,
      userXOnly: USER,
      receipts: [],
      baseUrl: 'http://127.0.0.1:1',
    })).rejects.toThrow();
  });
});
