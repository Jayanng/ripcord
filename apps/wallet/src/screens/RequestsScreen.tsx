import { useCallback, useEffect, useRef, useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { QrCode } from '../components/QrCode';
import { formatSats } from '../lib/format';
import { truncate } from '../components/ui';
import { copyAddressAndAutoClear } from '../lib/clipboard';
import { getActiveNetwork } from '../lib/network-state';
import {
  loadContacts,
  saveContact,
  removeContact,
  requestLabelFor,
  saveRequestLabel,
  type ContactEntry,
} from '../lib/contacts';
import { composeFlowErrorMessage } from '@ripcord/core/lifecycle';
import { isUserAddress } from '@ripcord/core/types';
import { xOnlyFromAddress } from '@ripcord/core';
import { memoUtf8Bytes, buildPaymentRequestUri } from '@ripcord/core/payment-requests';
import type { PaymentRequestRecord, PaymentRequestStatus } from '@ripcord/core/payment-requests';

/**
 * On-chain payment requests (fix 5, 2026-12-07).
 *
 * Built on Tachi's native payment-request protocol (TachiTx types 48/49/50):
 * the payee opens a request for an amount on chain, anyone with the request
 * ID can pay it, and the payee can cancel it while it is open. The request
 * ID is the hash of the signed create tx. My requests come live from the
 * daemon (`listPaymentRequests`), so status is never a stale local copy.
 *
 * What this screen is not: the Receive screen's BIP21 amount-plus-memo QR
 * is an address-only request, not an on-chain one, and is untouched. The
 * QR here carries the native request ID plus the amount as a display hint;
 * whoever pays takes payee and amount from the daemon record before
 * signing, never from the link. The memo is payee-chosen and untrusted.
 * The protocol names no payer, so a picked contact is a local label for
 * who was asked, stored only on this device; after payment the wallet
 * checks the daemon's payer field against that contact's key and says
 * whether the expected person paid. There is no camera scan in this
 * wallet: the payer pastes the request link or ID.
 */

const STATUS_BADGE: Record<PaymentRequestStatus, { label: string; className: string }> = {
  open: { label: 'Open', className: 'rc-badge-rip' },
  paid: { label: 'Paid', className: 'rc-badge-ok' },
  cancelled: { label: 'Cancelled', className: 'rc-badge-warn' },
  expired: { label: 'Expired', className: 'rc-badge-warn' },
};

function expiryLabel(record: PaymentRequestRecord, height: number | null): string {
  if (record.expiryHeight === 0n) return 'Never expires';
  const expiry = Number(record.expiryHeight);
  if (record.status === 'expired') return `Expired at height ${expiry}`;
  if (record.status !== 'open') return `Expiry height ${expiry}`;
  if (height === null) return `Expires at height ${expiry}`;
  const left = expiry - height;
  if (left <= 0) return `Expires at height ${expiry} (due now)`;
  return `Expires at height ${expiry} (${left} block${left === 1 ? '' : 's'} left)`;
}

export function RequestsScreen() {
  const wallet = useWallet();
  const [height, setHeight] = useState<number | null>(null);
  const [myRequests, setMyRequests] = useState<readonly PaymentRequestRecord[]>([]);
  const [listChecking, setListChecking] = useState(false);
  const [listError, setListError] = useState('');

  const [amount, setAmount] = useState('');
  const [memo, setMemo] = useState('');
  const [expiryMode, setExpiryMode] = useState<'never' | 'height'>('never');
  const [expiryHeight, setExpiryHeight] = useState('');
  // Audit fix: stored contacts are only structurally validated by the
  // lib (name plus non-empty address), so a tampered or stale row could
  // carry a bad address into the picker. Filter by the active network's
  // address check here, where the network is known. A contact saved on
  // another network is hidden on this one, which is correct: a P2TR
  // address belongs to exactly one network.
  const [contacts, setContacts] = useState<ContactEntry[]>(() =>
    loadContacts().filter(c => isUserAddress(c.address, getActiveNetwork())),
  );
  const [contactAddress, setContactAddress] = useState('');
  const [newContactName, setNewContactName] = useState('');
  const [newContactAddress, setNewContactAddress] = useState('');
  const [contactError, setContactError] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');
  const [created, setCreated] = useState<{ requestId: string; amountSats: bigint; uri: string } | null>(null);

  const [payInput, setPayInput] = useState('');
  const [payRecord, setPayRecord] = useState<PaymentRequestRecord | null>(null);
  const [payClaimedAmount, setPayClaimedAmount] = useState<bigint | null>(null);
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState('');
  const [payResult, setPayResult] = useState<{ txHash: string; epoch: number; amountSats: bigint } | null>(null);

  const [confirmingCancelId, setConfirmingCancelId] = useState('');
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [showQrFor, setShowQrFor] = useState('');
  const [copyState, setCopyState] = useState('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const identityXOnly = wallet.identity?.xOnly ?? '';

  const refreshMine = useCallback(async () => {
    if (!identityXOnly) return;
    setListChecking(true);
    setListError('');
    try {
      const { listPaymentRequests, fetchTachiHeight } = await import('@ripcord/core/payment-requests');
      const [list, liveHeight] = await Promise.all([
        listPaymentRequests(wallet.daemonUrl, identityXOnly),
        fetchTachiHeight(wallet.daemonUrl),
      ]);
      if (!mountedRef.current) return;
      setMyRequests(list.requests);
      setHeight(liveHeight);
    } catch (e) {
      if (mountedRef.current) setListError(composeFlowErrorMessage(e));
    } finally {
      if (mountedRef.current) setListChecking(false);
    }
  }, [wallet.daemonUrl, identityXOnly]);

  useEffect(() => {
    void refreshMine();
  }, [refreshMine]);

  if (!wallet.identity) return null;
  const identity = wallet.identity;
  const memoBytes = memoUtf8Bytes(memo);

  const copy = async (text: string, label = 'Request link') => {
    try {
      await copyAddressAndAutoClear(text, () => {
        void import('../lib/toasts').then(({ pushToast }) =>
          pushToast({
            title: 'Clipboard cleared',
            body: 'The copied text was removed from the clipboard after 60 seconds.',
            tone: 'info',
          }),
        );
      });
      // Audit fix: the clipboard await can outlive the screen, so both
      // state updates check the mount guard like every other flow here.
      if (!mountedRef.current) return;
      setCopyState(`${label} copied`);
      window.setTimeout(() => {
        if (mountedRef.current) setCopyState('');
      }, 3000);
    } catch {
      if (!mountedRef.current) return;
      setCopyState('Clipboard access failed. Select and copy the text manually.');
    }
  };

  const pickedContact = contacts.find(c => c.address === contactAddress);

  const addContact = () => {
    setContactError('');
    const name = newContactName.trim();
    const address = newContactAddress.trim();
    if (!name) {
      setContactError('Give the contact a name.');
      return;
    }
    if (!address) {
      setContactError('Enter the contact\u2019s P2TR address.');
      return;
    }
    if (!isUserAddress(address, getActiveNetwork())) {
      setContactError('That is not a valid user P2TR address on this network.');
      return;
    }
    saveContact(name, address);
    setContacts(loadContacts().filter(c => isUserAddress(c.address, getActiveNetwork())));
    setContactAddress(address);
    setNewContactName('');
    setNewContactAddress('');
  };

  const create = async () => {
    if (!identity) return;
    setCreateError('');
    setCreated(null);
    if (!/^\d+$/.test(amount.trim())) {
      setCreateError('Enter a whole-sat amount of at least 1.');
      return;
    }
    const amountSats = BigInt(amount.trim());
    if (amountSats < 1n) {
      setCreateError('Enter a whole-sat amount of at least 1.');
      return;
    }
    if (memoBytes > 256) {
      setCreateError(`Memo is ${memoBytes} UTF-8 bytes, over the 256-byte limit. Shorten it.`);
      return;
    }
    let expiry = 0n;
    if (expiryMode === 'height') {
      if (!/^\d+$/.test(expiryHeight.trim())) {
        setCreateError('Enter the expiry as a whole Tachi height, or choose never expires.');
        return;
      }
      expiry = BigInt(expiryHeight.trim());
      if (expiry < 1n) {
        setCreateError('Expiry height must be at least 1, or choose never expires.');
        return;
      }
      if (height !== null && expiry <= BigInt(height)) {
        setCreateError(`Expiry height ${expiry.toString()} is already behind the chain (now ${height}). Pick a later height.`);
        return;
      }
    }
    setCreateBusy(true);
    try {
      const result = await wallet.txQueue.enqueue({
        id: `request-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        execute: async () => {
          const [{ makeSigner }, { createPaymentRequest }] = await Promise.all([
            import('@ripcord/core/keys'),
            import('@ripcord/core/payment-requests'),
          ]);
          const createdResult = await createPaymentRequest({
            senderXOnly: identity.xOnly,
            amountSats,
            expiryHeight: expiry,
            memo: memo.trim(),
            baseUrl: wallet.daemonUrl,
            userSigner: makeSigner(identity.mnemonic, getActiveNetwork(), identity.userKeyDescriptor.index),
            queue: wallet.txQueue,
          });
          return {
            ...createdResult,
            uri: buildPaymentRequestUri({ requestId: createdResult.requestId, amountSats }),
          };
        },
      });
      if (pickedContact) {
        saveRequestLabel({
          requestId: result.requestId,
          contactName: pickedContact.name,
          contactAddress: pickedContact.address,
          createdAt: Date.now(),
        });
      }
      if (!mountedRef.current) return;
      setCreated({ requestId: result.requestId, amountSats, uri: result.uri });
      setAmount('');
      setMemo('');
      setExpiryMode('never');
      setExpiryHeight('');
      void refreshMine();
    } catch (e) {
      if (mountedRef.current) setCreateError(composeFlowErrorMessage(e));
    } finally {
      if (mountedRef.current) setCreateBusy(false);
    }
  };

  const lookupPay = async () => {
    setPayError('');
    setPayRecord(null);
    setPayResult(null);
    setPayClaimedAmount(null);
    if (!payInput.trim()) {
      setPayError('Paste a request link or request ID first.');
      return;
    }
    setPayBusy(true);
    try {
      const { parsePaymentRequestUri, fetchPaymentRequest, fetchTachiHeight } = await import(
        '@ripcord/core/payment-requests'
      );
      const parsed = parsePaymentRequestUri(payInput);
      const [record, liveHeight] = await Promise.all([
        fetchPaymentRequest(wallet.daemonUrl, parsed.requestId),
        fetchTachiHeight(wallet.daemonUrl),
      ]);
      if (!mountedRef.current) return;
      if (!record) {
        setPayError('No payment request with this ID exists on the daemon. Check the link: it may be mistyped, or the request was never created.');
        return;
      }
      setPayRecord(record);
      setPayClaimedAmount(parsed.amountSats);
      setHeight(liveHeight);
    } catch (e) {
      if (mountedRef.current) setPayError(composeFlowErrorMessage(e));
    } finally {
      if (mountedRef.current) setPayBusy(false);
    }
  };

  const executePay = async () => {
    if (!payRecord || !identity) return;
    setPayError('');
    setPayResult(null);
    setPayBusy(true);
    try {
      const result = await wallet.txQueue.enqueue({
        id: `pay-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        execute: async () => {
          const [{ makeSigner }, { payPaymentRequest }] = await Promise.all([
            import('@ripcord/core/keys'),
            import('@ripcord/core/payment-requests'),
          ]);
          return payPaymentRequest({
            requestId: payRecord.requestId,
            payerXOnly: identity.xOnly,
            expectedAmountSats: payClaimedAmount ?? undefined,
            baseUrl: wallet.daemonUrl,
            userSigner: makeSigner(identity.mnemonic, getActiveNetwork(), identity.userKeyDescriptor.index),
            queue: wallet.txQueue,
          });
        },
      });
      if (!mountedRef.current) return;
      setPayResult({ txHash: result.txHash, epoch: result.epoch, amountSats: result.paidAmountSats });
      setPayRecord(null);
      setPayInput('');
      void refreshMine();
    } catch (e) {
      if (mountedRef.current) setPayError(composeFlowErrorMessage(e));
    } finally {
      if (mountedRef.current) setPayBusy(false);
    }
  };

  const cancel = async (record: PaymentRequestRecord) => {
    if (!identity) return;
    if (confirmingCancelId !== record.requestId) {
      setConfirmingCancelId(record.requestId);
      return;
    }
    setConfirmingCancelId('');
    setCancelError('');
    setCancelBusy(true);
    try {
      await wallet.txQueue.enqueue({
        id: `cancel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        execute: async () => {
          const [{ makeSigner }, { cancelPaymentRequest }] = await Promise.all([
            import('@ripcord/core/keys'),
            import('@ripcord/core/payment-requests'),
          ]);
          return cancelPaymentRequest({
            requestId: record.requestId,
            senderXOnly: identity.xOnly,
            baseUrl: wallet.daemonUrl,
            userSigner: makeSigner(identity.mnemonic, getActiveNetwork(), identity.userKeyDescriptor.index),
            queue: wallet.txQueue,
          });
        },
      });
      if (mountedRef.current) void refreshMine();
    } catch (e) {
      if (mountedRef.current) setCancelError(composeFlowErrorMessage(e));
    } finally {
      if (mountedRef.current) setCancelBusy(false);
    }
  };

  /**
   * Who paid, against the contact this request was asked of. The
   * comparison is on keys, not on the label: the contact address is
   * decoded to its x-only key and compared to the daemon's payer field.
   * A stored label whose address no longer decodes falls back to the
   * bare payer key rather than claiming a match.
   */
  const payerNote = (record: PaymentRequestRecord): string | null => {
    if (!record.payer) return null;
    const label = requestLabelFor(record.requestId);
    if (!label) return `Paid by ${truncate(record.payer, 14, 10)}`;
    try {
      const expectedXOnly = xOnlyFromAddress(label.contactAddress, getActiveNetwork()).toString('hex');
      if (expectedXOnly.toLowerCase() === record.payer.toLowerCase()) {
        return `Paid by ${label.contactName}`;
      }
      return `Paid by ${truncate(record.payer, 14, 10)} (not ${label.contactName})`;
    } catch {
      return `Paid by ${truncate(record.payer, 14, 10)} (asked ${label.contactName})`;
    }
  };

  const isOwnRequest = payRecord !== null && payRecord.payee === identity.xOnly.toLowerCase();
  const amountMismatch =
    payRecord !== null && payClaimedAmount !== null && payClaimedAmount !== payRecord.amountSats;

  return (
    <section className="flow-screen">
      <p className="rc-card-sub">
        An on-chain request lives on Tachi: anyone with the request link can
        pay it, and you can see here when it is paid. This is separate from
        the Receive screen&apos;s address QR, which carries no request. The
        amount in a shared link is only a hint: whoever pays takes the
        amount from the daemon record before signing.
      </p>

      <div className="rc-card" aria-label="New payment request">
        <div className="rc-card-head">
          <h3>New request</h3>
          <span>{height !== null ? `Tachi height ${height}` : 'Height unknown'}</span>
        </div>
        <label htmlFor="request-amount">Amount in sats</label>
        <input
          id="request-amount"
          type="number"
          min="1"
          step="1"
          inputMode="numeric"
          placeholder="e.g. 500"
          value={amount}
          onChange={event => setAmount(event.target.value.replace(/[^\d]/g, ''))}
        />
        <label htmlFor="request-memo">Memo (optional)</label>
        <input
          id="request-memo"
          type="text"
          placeholder="What is this payment for?"
          value={memo}
          onChange={event => setMemo(event.target.value)}
        />
        <small className="form-help">{memoBytes} of 256 UTF-8 bytes</small>
        <label>Expiry</label>
        <div className="rc-pilltabs" role="group" aria-label="Request expiry">
          <button
            type="button"
            className={`rc-pilltab ${expiryMode === 'never' ? 'active' : ''}`}
            aria-pressed={expiryMode === 'never'}
            onClick={() => setExpiryMode('never')}
          >
            Never expires
          </button>
          <button
            type="button"
            className={`rc-pilltab ${expiryMode === 'height' ? 'active' : ''}`}
            aria-pressed={expiryMode === 'height'}
            onClick={() => setExpiryMode('height')}
          >
            Expires at a height
          </button>
        </div>
        {expiryMode === 'height' && (
          <>
            <label htmlFor="request-expiry">Expiry Tachi height</label>
            <input
              id="request-expiry"
              type="number"
              min="1"
              step="1"
              inputMode="numeric"
              placeholder={height !== null ? `After ${height}` : 'e.g. 2128000'}
              value={expiryHeight}
              onChange={event => setExpiryHeight(event.target.value.replace(/[^\d]/g, ''))}
            />
            <small className="form-help">The last Tachi height the request can be paid at.</small>
          </>
        )}
        <label htmlFor="request-contact">Asking (optional contact)</label>
        <select
          id="request-contact"
          value={contactAddress}
          onChange={event => setContactAddress(event.target.value)}
        >
          <option value="">No contact: anyone with the link can pay</option>
          {contacts.map(contact => (
            <option key={contact.address} value={contact.address}>
              {contact.name}
            </option>
          ))}
        </select>
        <small className="form-help">
          The protocol does not restrict who pays. The contact is only a
          label on this device, so you can tell afterwards whether the
          person you asked is the one who paid.
        </small>
        <div className="rc-card flat" aria-label="Add a contact">
          <div className="rc-card-head">
            <h3>Add a contact</h3>
          </div>
          <label htmlFor="contact-name">Name</label>
          <input
            id="contact-name"
            type="text"
            placeholder="e.g. Ada"
            value={newContactName}
            onChange={event => setNewContactName(event.target.value)}
          />
          <label htmlFor="contact-address">P2TR address</label>
          <input
            id="contact-address"
            type="text"
            placeholder="tb1p… or bcrt1p…"
            value={newContactAddress}
            onChange={event => setNewContactAddress(event.target.value)}
          />
          <button type="button" className="rc-btn-secondary" onClick={addContact}>
            Save contact
          </button>
          {contactError && (
            <p className="inline-error" role="alert">
              {contactError}
            </p>
          )}
          {contacts.length > 0 && (
            <div>
              {contacts.map(contact => (
                <div key={contact.address} className="settlement-receive-header">
                  <span className="address-label" title={contact.address}>
                    {contact.name} · {truncate(contact.address, 12, 8)}
                  </span>
                  <button
                    type="button"
                    className="secondary-action-compact"
                    onClick={() => {
                      removeContact(contact.address);
                      setContacts(loadContacts().filter(c => isUserAddress(c.address, getActiveNetwork())));
                      if (contactAddress === contact.address) setContactAddress('');
                    }}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
          <small className="form-help">Contacts stay on this device only. Nothing is sent to a server.</small>
        </div>
        <div className="rc-stepnav">
          <button
            type="button"
            className="rc-btn-secondary"
            style={{ width: '100%' }}
            disabled={createBusy}
            onClick={() => void create()}
          >
            {createBusy ? 'Creating…' : 'Create on-chain request'}
          </button>
        </div>
        {createError && (
          <p className="inline-error" role="alert">
            {createError}
          </p>
        )}
        {created && (
          <div className="rc-card flat" aria-label="Created request">
            <div className="rc-card-head">
              <h3>Request created</h3>
              <span>{formatSats(created.amountSats)}</span>
            </div>
            <QrCode value={created.uri} />
            <p className="rc-card-sub">
              Share this QR or link. It carries the amount and the request
              ID; the payer&apos;s wallet checks both against the daemon
              before paying.
            </p>
            <output className="receive-address" title={created.requestId}>
              {truncate(created.requestId, 18, 12)}
            </output>
            <button className="test-pull" onClick={() => void copy(created.uri, 'Request link')}>
              Copy request link
            </button>
            <button className="rc-linkrow" onClick={() => void copy(created.requestId, 'Request ID')}>
              Copy request ID <span aria-hidden="true">→</span>
            </button>
          </div>
        )}
      </div>

      <div className="rc-card" aria-label="Pay a request">
        <div className="rc-card-head">
          <h3>Pay a request</h3>
        </div>
        <p className="rc-card-sub">
          Paste a request link or request ID you were sent. The wallet reads
          the request from the daemon and shows what it really asks for
          before you pay.
        </p>
        <label htmlFor="pay-input">Request link or ID</label>
        <input
          id="pay-input"
          type="text"
          placeholder="ripcord:request?id=… or 64-character ID"
          value={payInput}
          onChange={event => setPayInput(event.target.value)}
        />
        <button type="button" className="rc-btn-secondary" disabled={payBusy} onClick={() => void lookupPay()}>
          {payBusy ? 'Looking up…' : 'Look up request'}
        </button>
        {payError && (
          <p className="inline-error" role="alert">
            {payError}
          </p>
        )}
        {payRecord && (
          <div className="rc-card flat" aria-label="Request review">
            <dl className="round-rows">
              <div>
                <dt>Status</dt>
                <dd>
                  <span className={STATUS_BADGE[payRecord.status].className}>{STATUS_BADGE[payRecord.status].label}</span>
                </dd>
              </div>
              <div>
                <dt>Amount</dt>
                <dd>{formatSats(payRecord.amountSats)}</dd>
              </div>
              <div>
                <dt>Payee</dt>
                <dd title={payRecord.payee}>{truncate(payRecord.payee, 14, 10)}</dd>
              </div>
              {payRecord.memo && (
                <div>
                  <dt>Memo</dt>
                  <dd>{payRecord.memo}</dd>
                </div>
              )}
              <div>
                <dt>Expiry</dt>
                <dd>{expiryLabel(payRecord, height)}</dd>
              </div>
            </dl>
            {amountMismatch && (
              <p className="inline-error" role="alert">
                The link claims {formatSats(payClaimedAmount ?? 0n)}, but the daemon record asks for{' '}
                {formatSats(payRecord.amountSats)}. The payment below uses the daemon amount.
              </p>
            )}
            {isOwnRequest && (
              <p className="inline-error" role="alert">
                This is your own request. You cannot pay it.
              </p>
            )}
            {payRecord.status !== 'open' && (
              <p className="inline-error" role="alert">
                This request is {payRecord.status} and cannot be paid.
              </p>
            )}
            <button
              type="button"
              className="test-pull"
              disabled={payBusy || payRecord.status !== 'open' || isOwnRequest}
              onClick={() => void executePay()}
            >
              {payBusy ? 'Paying…' : `Pay ${formatSats(payRecord.amountSats)}`}
            </button>
          </div>
        )}
        {payResult && (
          <p className="flow-note" role="status">
            Paid {formatSats(payResult.amountSats)} at epoch {payResult.epoch}. Payment tx{' '}
            {truncate(payResult.txHash, 14, 10)}.
          </p>
        )}
      </div>

      <div className="rc-card" aria-label="My requests">
        <div className="rc-card-head">
          <h3>My requests</h3>
          <span>
            {myRequests.length} {myRequests.length === 1 ? 'request' : 'requests'}
          </span>
        </div>
        <p className="rc-card-sub">
          Read live from the daemon, oldest first. Status is as of the next
          block.
        </p>
        <button type="button" className="rc-btn-secondary" disabled={listChecking} onClick={() => void refreshMine()}>
          {listChecking ? 'Checking…' : 'Refresh'}
        </button>
        {listError && (
          <p className="inline-error" role="alert">
            {listError}
          </p>
        )}
        {myRequests.length === 0 && !listChecking && (
          <p className="rc-card-sub">No requests yet. Create one above.</p>
        )}
        {myRequests.map(record => {
          const badge = STATUS_BADGE[record.status];
          const note = payerNote(record);
          return (
            <article key={record.requestId} className="rc-card flat" aria-label={`Request ${truncate(record.requestId, 10, 6)}`}>
              <div className="round-head">
                <h3>{formatSats(record.amountSats)}</h3>
                <span className={badge.className}>{badge.label}</span>
              </div>
              <dl className="round-rows">
                {record.memo && (
                  <div>
                    <dt>Memo</dt>
                    <dd>{record.memo}</dd>
                  </div>
                )}
                <div>
                  <dt>Expiry</dt>
                  <dd>{expiryLabel(record, height)}</dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>Height {record.createdHeight}</dd>
                </div>
                {note && (
                  <div>
                    <dt>Payment</dt>
                    <dd>{note}</dd>
                  </div>
                )}
                {record.paidTx && (
                  <div>
                    <dt>Paid tx</dt>
                    <dd title={record.paidTx}>{truncate(record.paidTx, 14, 10)}</dd>
                  </div>
                )}
                <div>
                  <dt>Request ID</dt>
                  <dd title={record.requestId}>{truncate(record.requestId, 14, 10)}</dd>
                </div>
              </dl>
              {record.status === 'open' && (
                <>
                  <button
                    type="button"
                    className="rc-linkrow"
                    onClick={() => setShowQrFor(showQrFor === record.requestId ? '' : record.requestId)}
                  >
                    {showQrFor === record.requestId ? 'Hide QR' : 'Show QR'} <span aria-hidden="true">→</span>
                  </button>
                  {showQrFor === record.requestId && (
                    <QrCode value={buildPaymentRequestUri({ requestId: record.requestId, amountSats: record.amountSats })} />
                  )}
                  <button
                    type="button"
                    className="secondary-action-compact"
                    disabled={cancelBusy}
                    onClick={() => void cancel(record)}
                  >
                    {confirmingCancelId === record.requestId ? 'Tap again to confirm cancel' : 'Cancel request'}
                  </button>
                </>
              )}
            </article>
          );
        })}
        {cancelError && (
          <p className="inline-error" role="alert">
            {cancelError}
          </p>
        )}
      </div>

      {copyState && (
        <p className={copyState.includes('copied') ? 'flow-note' : 'inline-error'} role="status">
          {copyState}
        </p>
      )}
    </section>
  );
}
