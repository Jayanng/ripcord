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
import { RipcordCode, RipcordError } from '../src/errors.js';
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

  const identity = deriveIdentity(ALICE_MNEMONIC, 'regtest', 0);
  const signer = makeSigner(ALICE_MNEMONIC, 'regtest', 0);

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/tachi_addressVtxos') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            pubkey: identity.xOnly,
            count: 1,
            vtxos: [
              {
                id: '11'.repeat(32),
                owner: identity.xOnly,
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
      if (url.pathname === '/tachi_nonce') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ nonce: 0, next_nonce: 0 }));
        return;
      }
      if (url.pathname === '/tachi_txBroadcastSync' && req.method === 'POST') {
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
      if (url.pathname === '/tachi_tx') {
        const hash = url.searchParams.get('hash') ?? '';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            hash,
            type: 'payment_request',
            state: 'committed',
            epoch: 7,
            code: 0,
            log: '',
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
