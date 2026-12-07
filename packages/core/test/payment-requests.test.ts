import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import {
  buildPaymentRequestUri,
  parsePaymentRequestUri,
  parsePaymentRequestRecord,
  fetchPaymentRequest,
  listPaymentRequests,
  fetchTachiHeight,
  createPaymentRequest,
  payPaymentRequest,
  cancelPaymentRequest,
  selectFeeInputs,
  memoUtf8Bytes,
  type PaymentRequestRecord,
} from '../src/paymentRequests.js';
import {
  decodePaymentRequestPayload,
  decodeTachiTx,
  TACHI_TX_TYPE_PAYMENT_REQUEST,
  TACHI_TX_TYPE_PAYMENT_REQUEST_CANCEL,
  TACHI_TX_TYPE_PAYMENT_REQUEST_PAY,
} from '@tachibtc/taurus-vault-core';
import { RipcordCode, RipcordError } from '../src/errors.js';
import { TxQueue } from '../src/queue.js';
import { deriveIdentity, makeSigner } from '../src/keys.js';
import type { SpendableVtxo } from '../src/coinselect.js';

const USER = 'aa'.repeat(32);
const PEER = 'bb'.repeat(32);
const REQUEST_ID = 'cd'.repeat(32);
const ALICE_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

function makeRecord(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    request_id: REQUEST_ID,
    payee: USER,
    amount: 400,
    expiry_height: 0,
    memo: 'invoice #42',
    created_height: 100,
    status: 'open',
    closed_height: null,
    paid_tx: null,
    payer: null,
    paid_amount: null,
    ...overrides,
  };
}

function asRecord(record: PaymentRequestRecord): PaymentRequestRecord {
  return record;
}

describe('buildPaymentRequestUri / parsePaymentRequestUri', () => {
  it('round-trips request id and amount', () => {
    const uri = buildPaymentRequestUri({ requestId: REQUEST_ID, amountSats: 400n });
    expect(uri).toBe(`ripcord:request?id=${REQUEST_ID}&amount=400`);
    expect(parsePaymentRequestUri(uri)).toEqual({ requestId: REQUEST_ID, amountSats: 400n });
  });

  it('accepts a bare 64-hex request id with no amount claim', () => {
    expect(parsePaymentRequestUri(REQUEST_ID)).toEqual({ requestId: REQUEST_ID, amountSats: null });
  });

  it('normalises an uppercase id to lowercase', () => {
    const uri = buildPaymentRequestUri({ requestId: REQUEST_ID.toUpperCase(), amountSats: 1n });
    expect(uri).toContain(`id=${REQUEST_ID}`);
    expect(parsePaymentRequestUri(uri).requestId).toBe(REQUEST_ID);
  });

  it('rejects a zero amount at build time', () => {
    expect(() => buildPaymentRequestUri({ requestId: REQUEST_ID, amountSats: 0n })).toThrow(RipcordError);
  });

  it('rejects a non-request value instead of guessing', () => {
    expect(() => parsePaymentRequestUri('bitcoin:bcrt1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq?amount=0.000004')).toThrow(
      /Not a payment request code/,
    );
    expect(() => parsePaymentRequestUri('hello')).toThrow(/Not a payment request code/);
    expect(() => parsePaymentRequestUri('ripcord:request?amount=400')).toThrow(/missing a valid id/);
    expect(() => parsePaymentRequestUri(`ripcord:request?id=${REQUEST_ID}&amount=abc`)).toThrow(/non-numeric amount/);
    expect(() => parsePaymentRequestUri(`ripcord:request?id=${REQUEST_ID}&amount=0`)).toThrow(/must be positive/);
  });

  it('rejects a duplicated id or amount instead of silently taking the first', () => {
    expect(() =>
      parsePaymentRequestUri(`ripcord:request?id=${REQUEST_ID}&id=${'ee'.repeat(32)}&amount=400`),
    ).toThrow(/duplicated id or amount/);
    expect(() => parsePaymentRequestUri(`ripcord:request?id=${REQUEST_ID}&amount=400&amount=401`)).toThrow(
      /duplicated id or amount/,
    );
  });

  it('accepts an uppercase scheme but rejects an uppercase request path (re-audit)', () => {
    // Scheme case-insensitive (RFC 3986 3.1), path case-sensitive (6.2.2.1).
    expect(parsePaymentRequestUri(`RIPCORD:request?id=${REQUEST_ID}&amount=400`)).toEqual({
      requestId: REQUEST_ID,
      amountSats: 400n,
    });
    expect(() => parsePaymentRequestUri(`ripcord:REQUEST?id=${REQUEST_ID}&amount=400`)).toThrow(
      /Not a payment request code/,
    );
  });
});

describe('memoUtf8Bytes', () => {
  it('counts ASCII as one byte each and multibyte honestly', () => {
    expect(memoUtf8Bytes('abc')).toBe(3);
    expect(memoUtf8Bytes('€')).toBe(3);
    expect(memoUtf8Bytes('😀')).toBe(4);
    expect(memoUtf8Bytes('a'.repeat(256))).toBe(256);
  });
});

describe('selectFeeInputs', () => {
  const fee = 1n;
  function vtxo(id: string, amountSats: bigint, overrides: Partial<SpendableVtxo> = {}): SpendableVtxo {
    return { id, amountSats, spent: false, locked: false, ...overrides };
  }

  it('picks the smallest note that exceeds the fee', () => {
    const picked = selectFeeInputs(
      [vtxo('c'.repeat(64), 5000n), vtxo('a'.repeat(64), 2n), vtxo('b'.repeat(64), 100n)],
      fee,
    );
    expect(picked.inputs.map(v => v.id)).toEqual(['a'.repeat(64)]);
    expect(picked.totalInputSats).toBe(2n);
  });

  it('accumulates smallest-first until the total exceeds the fee', () => {
    const picked = selectFeeInputs([vtxo('a'.repeat(64), 1n), vtxo('b'.repeat(64), 1n), vtxo('c'.repeat(64), 5n)], 2n);
    expect(picked.inputs.map(v => v.id)).toEqual(['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]);
    expect(picked.totalInputSats).toBe(7n);
  });

  it('refuses when the inputs exactly cover the fee (no outputs)', () => {
    expect(() => selectFeeInputs([vtxo('a'.repeat(64), 1n)], 1n)).toThrow(/need more than the 1-sat fee/);
  });

  it('skips spent, locked, and locally-spent notes', () => {
    const picked = selectFeeInputs(
      [
        vtxo('a'.repeat(64), 5000n, { spent: true }),
        vtxo('b'.repeat(64), 5000n, { locked: true }),
        vtxo('c'.repeat(64), 5000n, { localSpentAt: Date.now() }),
        vtxo('d'.repeat(64), 3n),
      ],
      fee,
    );
    expect(picked.inputs.map(v => v.id)).toEqual(['d'.repeat(64)]);
  });

  it('throws on insufficient funds', () => {
    expect(() => selectFeeInputs([], fee)).toThrow(/Insufficient funds/);
  });

  it('throws on a fee below 1', () => {
    expect(() => selectFeeInputs([vtxo('a'.repeat(64), 5n)], 0n)).toThrow(/feeSats must be >= 1/);
  });
});

describe('parsePaymentRequestRecord', () => {
  it('parses a full open record', () => {
    const record = asRecord(parsePaymentRequestRecord(makeRecord()));
    expect(record.requestId).toBe(REQUEST_ID);
    expect(record.payee).toBe(USER);
    expect(record.amountSats).toBe(400n);
    expect(record.expiryHeight).toBe(0n);
    expect(record.memo).toBe('invoice #42');
    expect(record.status).toBe('open');
    expect(record.paidTx).toBeNull();
  });

  it('parses a paid record with payer and paid amount', () => {
    const record = parsePaymentRequestRecord(
      makeRecord({
        status: 'paid',
        closed_height: 105,
        paid_tx: 'dd'.repeat(32),
        payer: PEER,
        paid_amount: 400,
      }),
    );
    expect(record.status).toBe('paid');
    expect(record.closedHeight).toBe(105);
    expect(record.paidTx).toBe('dd'.repeat(32));
    expect(record.payer).toBe(PEER);
    expect(record.paidAmount).toBe(400n);
  });

  it('fails closed on an unknown status instead of treating it as open', () => {
    expect(() => parsePaymentRequestRecord(makeRecord({ status: 'pending' }))).toThrow(/Unknown payment request status/);
  });

  it('fails closed on a bad payee, a non-integer amount, or a missing memo', () => {
    expect(() => parsePaymentRequestRecord(makeRecord({ payee: 'zz' }))).toThrow(RipcordError);
    expect(() => parsePaymentRequestRecord(makeRecord({ amount: 1.5 }))).toThrow(RipcordError);
    expect(() => parsePaymentRequestRecord(makeRecord({ amount: Number.MAX_SAFE_INTEGER + 1 }))).toThrow(RipcordError);
    const { memo: _memo, ...noMemo } = makeRecord();
    expect(() => parsePaymentRequestRecord(noMemo)).toThrow(RipcordError);
  });

  it('fails closed on negative block heights', () => {
    expect(() => parsePaymentRequestRecord(makeRecord({ created_height: -1 }))).toThrow(/must not be negative/);
    expect(() => parsePaymentRequestRecord(makeRecord({ closed_height: -5 }))).toThrow(/must not be negative/);
    expect(() => parsePaymentRequestRecord(makeRecord({ expiry_height: -1 }))).toThrow(RipcordError);
  });
});

describe('daemon reads (local mock server)', () => {
  let server: Server;
  let baseUrl: string;

  const openRecord = makeRecord();
  const paidRecord = makeRecord({
    request_id: 'ee'.repeat(32),
    status: 'paid',
    closed_height: 110,
    paid_tx: 'dd'.repeat(32),
    payer: PEER,
    paid_amount: 400,
  });

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/tachi_paymentRequest') {
        const id = url.searchParams.get('id');
        if (id === REQUEST_ID) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(openRecord));
        } else if (id === 'ee'.repeat(32)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(paidRecord));
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('payment request not found');
        }
        return;
      }
      if (url.pathname === '/tachi_listPaymentRequests') {
        const offset = Number(url.searchParams.get('offset') ?? '0');
        const all = [openRecord, paidRecord];
        const page = all.slice(offset, offset + 50);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ payment_requests: page, total: all.length, total_capped: false }));
        return;
      }
      if (url.pathname === '/tachi_nodeInfo') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '0.39.0', latest_block_height: 2126844 }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('mock server did not bind');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('fetches an open request', async () => {
    const record = await fetchPaymentRequest(baseUrl, REQUEST_ID);
    expect(record?.status).toBe('open');
    expect(record?.amountSats).toBe(400n);
  });

  it('returns null for an unknown request id (404)', async () => {
    expect(await fetchPaymentRequest(baseUrl, 'ff'.repeat(32))).toBeNull();
  });

  it('rejects a malformed request id before any fetch', async () => {
    await expect(fetchPaymentRequest(baseUrl, 'nope')).rejects.toThrow(RipcordError);
  });

  it('lists a payee requests oldest first', async () => {
    const list = await listPaymentRequests(baseUrl, USER);
    expect(list.requests.map(r => r.requestId)).toEqual([REQUEST_ID, 'ee'.repeat(32)]);
    expect(list.total).toBe(2);
    expect(list.totalCapped).toBe(false);
  });

  it('reads the current Tachi height from nodeInfo', async () => {
    expect(await fetchTachiHeight(baseUrl)).toBe(2126844);
  });

  it('rejects a payee that is not a 64-hex x-only key (audit fix)', async () => {
    // A taproot address is no longer accepted here: it needs a network to
    // validate, and the old prefix-only check accepted malformed strings.
    await expect(
      listPaymentRequests(baseUrl, 'tb1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'),
    ).rejects.toThrow(/x-only pubkey hex/);
    await expect(listPaymentRequests(baseUrl, 'tb1xyz')).rejects.toThrow(/x-only pubkey hex/);
  });
});

describe('listPaymentRequests pagination (local mock server)', () => {
  let server: Server;
  let baseUrl: string;
  // The mock pretends to hold this many records and reports this total.
  let recordCount = 0;
  let reportedTotal = 0;
  let reportedCapped = false;

  function generatedRecord(index: number): Record<string, unknown> {
    return makeRecord({ request_id: index.toString(16).padStart(64, '0') });
  }

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/tachi_listPaymentRequests') {
        const limit = Number(url.searchParams.get('limit') ?? '50');
        const offset = Number(url.searchParams.get('offset') ?? '0');
        const page = Array.from({ length: Math.max(0, Math.min(limit, recordCount - offset)) }, (_, i) =>
          generatedRecord(offset + i),
        );
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ payment_requests: page, total: reportedTotal, total_capped: reportedCapped }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('mock server did not bind');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('returns an empty list when the daemon reports zero', async () => {
    recordCount = 0;
    reportedTotal = 0;
    reportedCapped = false;
    const list = await listPaymentRequests(baseUrl, USER);
    expect(list.requests).toEqual([]);
    expect(list.total).toBe(0);
  });

  it('stops after an exact full page when offset reaches the total', async () => {
    recordCount = 50;
    reportedTotal = 50;
    reportedCapped = false;
    const list = await listPaymentRequests(baseUrl, USER);
    expect(list.requests).toHaveLength(50);
    expect(list.requests[49].requestId).toBe((49).toString(16).padStart(64, '0'));
  });

  it('follows a full page with a short page', async () => {
    recordCount = 55;
    reportedTotal = 55;
    reportedCapped = false;
    const list = await listPaymentRequests(baseUrl, USER);
    expect(list.requests).toHaveLength(55);
  });

  it('keeps paging while total_capped is true and stops on the short page', async () => {
    recordCount = 120;
    reportedTotal = 1000;
    reportedCapped = true;
    const list = await listPaymentRequests(baseUrl, USER);
    expect(list.requests).toHaveLength(120);
    expect(list.totalCapped).toBe(true);
  });

  it('stops at the 1,000-record bound instead of paging forever', async () => {
    recordCount = 1005;
    reportedTotal = 1005;
    reportedCapped = false;
    const list = await listPaymentRequests(baseUrl, USER);
    expect(list.requests).toHaveLength(1000);
  });
});

describe('pay / cancel guards (local mock server)', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/tachi_paymentRequest') {
        const id = url.searchParams.get('id');
        if (id === REQUEST_ID) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(makeRecord()));
        } else if (id === 'ee'.repeat(32)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(makeRecord({ request_id: 'ee'.repeat(32), status: 'paid', payer: PEER, paid_amount: 400 })));
        } else if (id === 'ab'.repeat(32)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(makeRecord({ request_id: 'ab'.repeat(32), expiry_height: 50, status: 'expired' })));
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('payment request not found');
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('mock server did not bind');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const signer = makeSigner(ALICE_MNEMONIC, 'regtest', 0);

  it('refuses to pay an unknown request', async () => {
    await expect(
      payPaymentRequest({ requestId: 'ff'.repeat(32), payerXOnly: PEER, baseUrl, userSigner: signer }),
    ).rejects.toMatchObject({ code: RipcordCode.TX_NOT_FOUND });
  });

  it('refuses to pay a paid request', async () => {
    await expect(
      payPaymentRequest({ requestId: 'ee'.repeat(32), payerXOnly: PEER, baseUrl, userSigner: signer }),
    ).rejects.toMatchObject({ code: RipcordCode.PAYMENT_REQUEST_NOT_OPEN });
  });

  it('refuses to pay an expired request', async () => {
    await expect(
      payPaymentRequest({ requestId: 'ab'.repeat(32), payerXOnly: PEER, baseUrl, userSigner: signer }),
    ).rejects.toMatchObject({ code: RipcordCode.PAYMENT_REQUEST_EXPIRED });
  });

  it('refuses to pay your own request', async () => {
    await expect(
      payPaymentRequest({ requestId: REQUEST_ID, payerXOnly: USER, baseUrl, userSigner: signer }),
    ).rejects.toThrow(/cannot pay your own request/);
  });

  it('refuses when the link amount disagrees with the daemon amount', async () => {
    await expect(
      payPaymentRequest({
        requestId: REQUEST_ID,
        payerXOnly: PEER,
        expectedAmountSats: 401n,
        baseUrl,
        userSigner: signer,
      }),
    ).rejects.toMatchObject({ code: RipcordCode.AMOUNT_MISMATCH });
  });

  it('refuses a cancel by anyone but the payee', async () => {
    await expect(
      cancelPaymentRequest({ requestId: REQUEST_ID, senderXOnly: PEER, baseUrl, userSigner: signer }),
    ).rejects.toMatchObject({ code: RipcordCode.NOT_OWNER });
  });

  it('refuses to cancel a paid request', async () => {
    await expect(
      cancelPaymentRequest({ requestId: 'ee'.repeat(32), senderXOnly: USER, baseUrl, userSigner: signer }),
    ).rejects.toMatchObject({ code: RipcordCode.PAYMENT_REQUEST_NOT_OPEN });
  });
});

describe('createPaymentRequest against a mock daemon', () => {
  let server: Server;
  let baseUrl: string;
  let lastBroadcastHex = '';
  // Mutable commit outcome: the commit-failure test sets these, then
  // restores them, so one server covers both paths.
  let commitCode = 0;
  let commitState = 'committed';
  let commitLog = '';

  const identity = deriveIdentity(ALICE_MNEMONIC, 'regtest', 0);
  const signer = makeSigner(ALICE_MNEMONIC, 'regtest', 0);
  const peerIdentity = deriveIdentity(ALICE_MNEMONIC, 'regtest', 1);
  const peerSigner = makeSigner(ALICE_MNEMONIC, 'regtest', 1);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      // Audit fix (finding 1): strip a /signet mount so the same server
      // proves the whole flow through a path-prefixed base.
      const path = url.pathname.replace(/^\/signet(?=\/)/, '');
      if (path === '/tachi_paymentRequest') {
        const id = url.searchParams.get('id');
        if (id === REQUEST_ID) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(makeRecord()));
        } else if (id === 'cc'.repeat(32)) {
          // Open request whose payee is Alice herself, for the cancel test.
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(makeRecord({ request_id: 'cc'.repeat(32), payee: identity.xOnly })));
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('payment request not found');
        }
        return;
      }
      if (path === '/tachi_addressVtxos') {
        const owner = url.searchParams.get('address') ?? identity.xOnly;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            pubkey: owner,
            count: 1,
            vtxos: [
              {
                id: '11'.repeat(32),
                owner,
                amount: 2000,
                script: '',
                height: 100,
                spent: false,
                locked: false,
                vault_address: '',
              },
            ],
          }),
        );
        return;
      }
      if (path === '/tachi_nonce') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ nonce: 0, next_nonce: 0 }));
        return;
      }
      if (path === '/tachi_txBroadcastSync' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => {
          body += chunk;
        });
        req.on('end', () => {
          const parsed = JSON.parse(body) as { tx: string };
          lastBroadcastHex = parsed.tx;
          const hash = createHash('sha256').update(Buffer.from(parsed.tx, 'hex')).digest('hex');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ result: { code: 0, hash, log: '' } }));
        });
        return;
      }
      if (path === '/tachi_tx') {
        const hash = url.searchParams.get('hash') ?? '';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            hash,
            type: 'payment_request',
            state: commitState,
            epoch: 7,
            code: commitCode,
            log: commitLog,
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('mock server did not bind');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('creates a request and returns its hash as the request id', async () => {
    const result = await createPaymentRequest({
      senderXOnly: identity.xOnly,
      amountSats: 400n,
      expiryHeight: 0n,
      memo: 'invoice #42',
      baseUrl,
      userSigner: signer,
    });
    expect(result.code).toBe(0);
    expect(result.epoch).toBe(7);
    // The request ID is the sha256 of the signed create tx, which is the
    // same hash the mock daemon named the broadcast by.
    expect(result.requestId).toBe(createHash('sha256').update(Buffer.from(lastBroadcastHex, 'hex')).digest('hex'));
    expect(result.txHash.toLowerCase()).toBe(result.requestId);
  });

  it('broadcasts a real type-48 create tx with the amount, memo and fee in it', async () => {
    await createPaymentRequest({
      senderXOnly: identity.xOnly,
      amountSats: 400n,
      expiryHeight: 2500n,
      memo: 'invoice #42',
      baseUrl,
      userSigner: signer,
    });
    // Audit fix (finding 3): the old test accepted any bytes the mock
    // hashed. Decode the broadcast and prove it is the native request.
    const tx = decodeTachiTx(Buffer.from(lastBroadcastHex, 'hex'));
    expect(tx.type).toBe(TACHI_TX_TYPE_PAYMENT_REQUEST);
    expect(tx.fee).toBe(1n);
    expect(tx.pubKey.toString('hex')).toBe(identity.xOnly);
    expect(tx.nonce).toBe(0n);
    expect(tx.inputs).toHaveLength(1);
    expect(tx.inputs[0]?.vtxoId.toString('hex')).toBe('11'.repeat(32));
    // Fee-only spend: the single input (2,000) minus the 1-sat fee comes
    // back as change to the sender, with no payment output.
    expect(tx.outputs).toHaveLength(1);
    expect(tx.outputs[0]?.owner.toString('hex')).toBe(identity.xOnly);
    expect(tx.outputs[0]?.amount).toBe(1999n);
    const payload = decodePaymentRequestPayload(tx.vaultPayload);
    expect(payload.amountSats).toBe(400n);
    expect(payload.expiryHeight).toBe(2500n);
    expect(payload.memo).toBe('invoice #42');
  });

  it('creates through a path-prefixed base (the /signet proxy mount)', async () => {
    // Audit fix (finding 1): broadcast used to concat the path onto the
    // base instead of joining it, so a /signet base could break at the
    // broadcast step while reads worked. Same flow, prefixed base.
    const result = await createPaymentRequest({
      senderXOnly: identity.xOnly,
      amountSats: 400n,
      expiryHeight: 0n,
      memo: 'prefixed',
      baseUrl: `${baseUrl}/signet`,
      userSigner: signer,
    });
    expect(result.code).toBe(0);
    expect(result.requestId).toBe(createHash('sha256').update(Buffer.from(lastBroadcastHex, 'hex')).digest('hex'));
  });

  it('pays an open request with a real type-49 tx to the daemon payee', async () => {
    const result = await payPaymentRequest({
      requestId: REQUEST_ID,
      payerXOnly: peerIdentity.xOnly,
      expectedAmountSats: 400n,
      baseUrl,
      userSigner: peerSigner,
    });
    expect(result.paidAmountSats).toBe(400n);
    expect(result.payee).toBe(USER);
    expect(result.code).toBe(0);
    // Audit fix (findings 3 and 9): prove the broadcast is the native
    // pay tx, not just any signed bytes the mock accepted.
    const tx = decodeTachiTx(Buffer.from(lastBroadcastHex, 'hex'));
    expect(tx.type).toBe(TACHI_TX_TYPE_PAYMENT_REQUEST_PAY);
    expect(tx.fee).toBe(1n);
    expect(tx.pubKey.toString('hex')).toBe(peerIdentity.xOnly);
    expect(tx.vaultPayload.toString('hex')).toBe(REQUEST_ID);
    expect(tx.outputs[0]?.owner.toString('hex')).toBe(USER);
    expect(tx.outputs[0]?.amount).toBe(400n);
    // 2,000 in, 400 to the payee, 1 fee, 1,599 change back to the payer.
    expect(tx.outputs[1]?.owner.toString('hex')).toBe(peerIdentity.xOnly);
    expect(tx.outputs[1]?.amount).toBe(1599n);
  });

  it('cancels an open request with a real type-50 fee-only tx', async () => {
    const result = await cancelPaymentRequest({
      requestId: 'cc'.repeat(32),
      senderXOnly: identity.xOnly,
      baseUrl,
      userSigner: signer,
    });
    expect(result.code).toBe(0);
    const tx = decodeTachiTx(Buffer.from(lastBroadcastHex, 'hex'));
    expect(tx.type).toBe(TACHI_TX_TYPE_PAYMENT_REQUEST_CANCEL);
    expect(tx.fee).toBe(1n);
    expect(tx.pubKey.toString('hex')).toBe(identity.xOnly);
    expect(tx.vaultPayload.toString('hex')).toBe('cc'.repeat(32));
    // Fee-only: no payment output, only the 1,999-sat change.
    expect(tx.outputs).toHaveLength(1);
    expect(tx.outputs[0]?.owner.toString('hex')).toBe(identity.xOnly);
    expect(tx.outputs[0]?.amount).toBe(1999n);
  });

  it('maps a commit-time daemon rejection (code 44) to PAYMENT_REQUEST_NOT_OPEN', async () => {
    commitCode = 44;
    commitState = 'failed';
    commitLog = 'payment request already paid or cancelled';
    try {
      await expect(
        createPaymentRequest({
          senderXOnly: identity.xOnly,
          amountSats: 400n,
          expiryHeight: 0n,
          memo: 'commit fail',
          baseUrl,
          userSigner: signer,
        }),
      ).rejects.toMatchObject({ code: RipcordCode.PAYMENT_REQUEST_NOT_OPEN });
    } finally {
      commitCode = 0;
      commitState = 'committed';
      commitLog = '';
    }
  });

  it('releases the reservation when the inputs-selected callback throws (re-audit)', async () => {
    const queue = new TxQueue();
    await expect(
      createPaymentRequest({
        senderXOnly: identity.xOnly,
        amountSats: 400n,
        expiryHeight: 0n,
        memo: 'callback throws',
        baseUrl,
        userSigner: signer,
        queue,
        onInputsSelected: () => {
          throw new Error('callback boom');
        },
      }),
    ).rejects.toThrow('callback boom');
    expect(queue.isReserved('11'.repeat(32))).toBe(false);
  });

  it('rejects a zero amount and an over-long memo before any daemon call', async () => {
    await expect(
      createPaymentRequest({ senderXOnly: identity.xOnly, amountSats: 0n, baseUrl, userSigner: signer }),
    ).rejects.toThrow(/must be positive/);
    await expect(
      createPaymentRequest({
        senderXOnly: identity.xOnly,
        amountSats: 1n,
        memo: 'x'.repeat(257),
        baseUrl,
        userSigner: signer,
      }),
    ).rejects.toThrow(/over the 256-byte limit/);
  });
});
