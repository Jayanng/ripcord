/**
 * L1 rail of the Send screen: send plain Bitcoin from the user's p2wpkh
 * L1 wallet to a native SegWit (P2WPKH) address.
 *
 * This is a separate form from the VTXO SendForm: no vault is required,
 * only an unlocked identity with an L1 balance. The fee comes from the
 * node (live estimatesmartfee at 6 blocks, fallback 2 sat/vB), never the
 * daemon and never the Fund screen's deposit estimate. The assessed fee
 * is locked at review (reviewedRef, the same TOCTOU pattern as the VTXO
 * send); the success screen reports the exact fee derived from the
 * broadcast transaction, or the assessed fee labelled estimated when
 * derivation fails. No receipt is stored for L1 sends.
 */
import { useEffect, useRef, useState } from 'react';
import { getActiveNetwork, addressPrefix, networkLabel } from '../lib/network-state';
import { useWallet } from '../context/WalletContext';
import { formatSats, truncate, Icon, explorerTxUrl } from './ui';
import { describeDaemonFailure, isScanBusyError } from '@ripcord/core/net';
import { RipcordError, RipcordCode } from '@ripcord/core/errors';
import { parseAddressHighlight, findSuspiciousVariant } from '@ripcord/core/address-safety';
import { copyAddressAndAutoClear } from '../lib/clipboard';
import { isUserAddress } from '@ripcord/core/types';
import {
  assessL1Send,
  checkL1FeeAgainstAmount,
  probeL1Balance,
  sendL1FromMnemonic,
  isP2wpkhAddress,
  L1_P2WPKH_ONLY_MESSAGE,
  type L1BalanceProbe,
  type L1SendAssessment,
} from '@ripcord/core/l1send';
import {
  clearCachedL1Balance,
  loadCachedL1Balance,
  saveCachedL1Balance,
  type CachedL1Balance,
} from '../lib/l1-balance-cache';
import {
  loadRecentRecipients,
  loadSavedAddresses,
  recordRecipient,
  saveAddress,
  removeSavedAddress,
  type RecipientEntry,
} from '../lib/recipients';
import { QrScannerModal, SendReviewModal } from './SendForm';

type Field = 'recipient' | 'amount' | 'form';

const isBarcodeDetectorSupported =
  typeof window !== 'undefined' && 'BarcodeDetector' in window;

/**
 * "last checked HH:MM" for a cached balance, with the date when the day
 * differs and the year when the year differs, so a stale time never
 * reads as fresh.
 */
function formatLastChecked(checkedAt: number): string {
  const date = new Date(checkedAt);
  const now = new Date();
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return time;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
  }
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })} ${time}`;
}

function formatL1Error(cause: unknown): string {
  if (cause instanceof RipcordError) {
    return cause.hint ? `${cause.message} ${cause.hint}` : cause.message;
  }
  return describeDaemonFailure(cause);
}

export function L1SendForm() {
  const wallet = useWallet();
  const recipientRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [probe, setProbe] = useState<L1BalanceProbe | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeError, setProbeError] = useState('');
  // Last good probe, shown immediately while the fresh scan runs.
  // Display-only: never feeds validation, Max, or the review.
  const [cachedBalance, setCachedBalance] = useState<CachedL1Balance | null>(null);
  const [assessment, setAssessment] = useState<L1SendAssessment | null>(null);
  const [assessedFor, setAssessedFor] = useState<{ to: string; amount: string } | null>(null);
  const [reassessTick, setReassessTick] = useState(0);
  const [assessing, setAssessing] = useState(false);
  const [assessError, setAssessError] = useState('');
  const [busyWaits, setBusyWaits] = useState(0);
  const [busy, setBusy] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);
  const [error, setError] = useState<{ field: Field; message: string } | null>(null);
  const [showReview, setShowReview] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [recent, setRecent] = useState<RecipientEntry[]>([]);
  const [saved, setSaved] = useState<RecipientEntry[]>([]);
  const [saveLabel, setSaveLabel] = useState('');
  const [saveNote, setSaveNote] = useState('');
  const [success, setSuccess] = useState<{
    txid: string;
    feeSats: bigint;
    feeExact: boolean;
    amountSats: bigint;
    recipient: string;
  } | null>(null);
  const [copiedTxid, setCopiedTxid] = useState(false);
  const reviewedRef = useRef<{ assessment: L1SendAssessment; to: string; amountSats: bigint } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setRecent(loadRecentRecipients());
    setSaved(loadSavedAddresses());
  }, []);

  const identity = wallet.identity;
  const network = getActiveNetwork();
  // Current L1 address, for ignoring probe results that resolve after an
  // identity switch (audit fix): mountedRef alone cannot tell a stale
  // probe from a current one.
  const l1AddressRef = useRef<string | undefined>(identity?.l1Address);
  l1AddressRef.current = identity?.l1Address;
  const ownAddresses = [
    ...(identity ? [identity.l1Address, identity.userAddress] : []),
    ...wallet.vaults.map(item => String(item.address)),
  ];

  const runProbe = async () => {
    if (!identity) return;
    const mnemonic = identity.mnemonic;
    const addressAtStart = identity.l1Address;
    setProbeBusy(true);
    setProbeError('');
    try {
      const result = await probeL1Balance({
        mnemonic,
        network,
        rpcBaseUrl: wallet.baseUrl,
        onScanBusy: () => setBusyWaits(n => n + 1),
      });
      // Ignore a probe that resolves after an identity switch: its balance
      // and Max belong to the old wallet, not the one on screen now.
      if (!mountedRef.current || l1AddressRef.current !== addressAtStart) return;
      setProbe(result);
      setBusyWaits(0);
      saveCachedL1Balance(identity.l1Address, network, result.availableSats);
    } catch (cause) {
      if (!mountedRef.current || l1AddressRef.current !== addressAtStart) return;
      const raw = cause instanceof Error ? cause.message : String(cause);
      setProbeError(
        isScanBusyError(raw)
          ? 'The shared node is still busy after two minutes of waiting. Nothing moved; try again in a moment.'
          : formatL1Error(cause),
      );
    } finally {
      if (mountedRef.current) setProbeBusy(false);
    }
  };

  useEffect(() => {
    void runProbe();
    // Probe once on entry to the rail; re-probe after a send, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity?.l1Address]);

  // Load the cached balance for this wallet so the screen shows a figure
  // immediately while the fresh probe runs. The live probe result from
  // the previous wallet is cleared, so it is never shown for this one.
  useEffect(() => {
    setProbe(null);
    setProbeError('');
    setCachedBalance(identity?.l1Address ? loadCachedL1Balance(identity.l1Address, network) : null);
    // The L1 address already differs per network (tb1 vs bcrt1), so the
    // address dep covers a network switch; network is listed so the
    // cached figure always matches the active network.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity?.l1Address, network]);

  const recipientCheck = (): { ok: boolean; message?: string } => {
    const trimmed = recipient.trim();
    if (!trimmed) return { ok: false };
    if (!isUserAddress(trimmed, network)) {
      return { ok: false, message: `Enter a valid SegWit address (${addressPrefix()}...)` };
    }
    if (ownAddresses.some(a => a.trim().toLowerCase() === trimmed.toLowerCase())) {
      if (wallet.vaults.some(item => String(item.address) === trimmed)) {
        return { ok: false, message: 'This is a known vault address. Use the recipient wallet’s user receive address.' };
      }
      return { ok: false, message: 'This is one of your own addresses. Sending to yourself burns a fee for nothing.' };
    }
    if (!isP2wpkhAddress(trimmed, network)) {
      return { ok: false, message: L1_P2WPKH_ONLY_MESSAGE };
    }
    return { ok: true };
  };

  const amountSats: bigint | null = /^\d+$/.test(amount.trim()) ? BigInt(amount.trim()) : null;
  const recipientOk = recipientCheck().ok;

  // Assess the fee (debounced) once the recipient and amount are valid.
  // The assessment is the fee the review locks and the send re-derives.
  useEffect(() => {
    if (!identity || !recipientOk || amountSats === null || amountSats < 1000n) {
      setAssessment(null);
      setAssessedFor(null);
      setAssessError('');
      return;
    }
    const to = recipient.trim();
    const amountText = amount.trim();
    const mnemonic = identity.mnemonic;
    let active = true;
    const timer = window.setTimeout(() => {
      setAssessing(true);
      setAssessError('');
      void assessL1Send({
        mnemonic,
        network,
        rpcBaseUrl: wallet.baseUrl,
        to,
        amountSats,
        ownAddresses,
        onScanBusy: () => setBusyWaits(n => n + 1),
      })
        .then(result => {
          if (!active) return;
          setAssessment(result);
          setAssessedFor({ to, amount: amountText });
          setBusyWaits(0);
          saveCachedL1Balance(identity.l1Address, network, result.availableSats);
        })
        .catch(cause => {
          if (!active) return;
          const raw = cause instanceof Error ? cause.message : String(cause);
          setAssessment(null);
          setAssessedFor(null);
          setAssessError(
            isScanBusyError(raw)
              ? 'The shared node is still busy. Waiting for it to free up; nothing has moved.'
              : formatL1Error(cause),
          );
        })
        .finally(() => {
          if (active) setAssessing(false);
        });
    }, 600);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
    // ownAddresses changes identity only when the vault list changes; the
    // assessment inputs are recipient + amount + identity + reassessTick
    // (bumped after a stale-assessment refusal so the fee is re-checked).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity?.l1Address, recipient, amount, network, reassessTick]);

  const fail = (field: Field, message: string) => {
    setError({ field, message });
    requestAnimationFrame(() =>
      (field === 'recipient' ? recipientRef.current : field === 'amount' ? amountRef.current : null)?.focus(),
    );
  };

  const assessmentCurrent =
    assessment !== null &&
    assessedFor !== null &&
    assessedFor.to === recipient.trim() &&
    assessedFor.amount === amount.trim();

  // Fee-vs-amount guard for the review gate and the fee summary.
  const feeCheck =
    assessmentCurrent && assessment && amountSats !== null
      ? checkL1FeeAgainstAmount(assessment.feeSats, amountSats)
      : null;

  const handleReviewClick = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!identity) return fail('form', 'Create or recover an identity first');
    const check = recipientCheck();
    if (!check.ok) return fail('recipient', check.message ?? 'Enter a valid recipient address');
    if (amountSats === null || amountSats < 1000n) {
      return fail('amount', 'Enter a whole-sat amount of at least 1,000');
    }
    if (assessing) return fail('form', 'Still checking the fee. Wait a moment, then review.');
    if (!assessmentCurrent || !assessment) {
      return fail('form', assessError || 'Could not check the fee yet. Check the amount and recipient, then try again.');
    }
    if (assessment.totalSats > assessment.availableSats) {
      return fail('amount', `Insufficient funds: amount plus fee (${formatSats(assessment.totalSats)}) exceeds available L1 balance (${formatSats(assessment.availableSats)})`);
    }
    // Hard guard: never review a send whose fee is as much as the amount.
    // A broken node estimate once quoted 281,859 sats of fee on a 100,000-sat send.
    if (checkL1FeeAgainstAmount(assessment.feeSats, amountSats) === 'refuse') {
      return fail('form', `Fee too high to send: the network fee (${formatSats(assessment.feeSats)}) is as much as the amount (${formatSats(amountSats)}). Nothing was sent.`);
    }
    // Bind the review to the exact recipient and amount it checked
    // (audit fix): execution sends these values, never whatever the form
    // holds later, so an edit after review cannot ride on the old fee.
    reviewedRef.current = { assessment, to: recipient.trim(), amountSats };
    setShowReview(true);
  };

  const executeSend = async () => {
    const identityAtStart = wallet.identity;
    if (!identityAtStart) return fail('form', 'Unlock the wallet before sending');
    const reviewed = reviewedRef.current;
    if (!reviewed) return fail('form', 'Review the send first: the fee check expired.');
    // The send uses the reviewed recipient, amount, and fee, never the
    // live form state, and re-checks the fee guard here too: the core
    // enforces it as well, so a fee that eats the amount cannot be
    // broadcast from any path.
    if (checkL1FeeAgainstAmount(reviewed.assessment.feeSats, reviewed.amountSats) === 'refuse') {
      return fail('form', `Fee too high to send: the network fee (${formatSats(reviewed.assessment.feeSats)}) is as much as the amount (${formatSats(reviewed.amountSats)}). Nothing was sent.`);
    }
    const to = reviewed.to;
    const sats = reviewed.amountSats;
    if (sats < 1000n) return fail('amount', 'Enter a whole-sat amount of at least 1,000');
    const mnemonic = identityAtStart.mnemonic;
    const networkAtStart = getActiveNetwork();
    const rpcBaseUrl = wallet.baseUrl;
    const ownAtStart = ownAddresses;

    setQueuedCount(c => c + 1);
    try {
      await wallet.txQueue.enqueue({
        id: `l1-send-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        execute: async () => {
          setBusy(true);
          try {
            const result = await sendL1FromMnemonic({
              mnemonic,
              network: networkAtStart,
              rpcBaseUrl,
              to,
              amountSats: sats,
              feeRateSatVb: reviewed.assessment.feeRateSatVb,
              feeSource: reviewed.assessment.feeSource,
              expectedSelection: { feeSats: reviewed.assessment.feeSats, inputs: reviewed.assessment.inputs },
              ownAddresses: ownAtStart,
              onScanBusy: () => setBusyWaits(n => n + 1),
            });
            recordRecipient(to);
            setRecent(loadRecentRecipients());
            wallet.refreshL1();
            void import('../lib/toasts').then(({ pushToast }) =>
              pushToast({
                title: 'L1 send broadcast',
                body: `${formatSats(sats)} to ${truncate(to, 8, 6)} · fee ${formatSats(result.feeSats)}${result.feeExact ? '' : ' (estimated)'}.`,
                href: explorerTxUrl(result.txid),
                hrefLabel: 'View transaction ↗',
                tone: 'success',
              }),
            );
            if (mountedRef.current) {
              setSuccess({
                txid: result.txid,
                feeSats: result.feeSats,
                feeExact: result.feeExact,
                amountSats: sats,
                recipient: to,
              });
              setBusyWaits(0);
            }
            // The cached balance is stale by exactly this send until the
            // fresh probe lands: drop it so the screen shows "Checking..."
            // instead of the pre-send figure.
            clearCachedL1Balance(identityAtStart.l1Address, networkAtStart);
            setCachedBalance(null);
            void runProbe();
            try {
              navigator.vibrate?.(30);
            } catch {
              // haptics are optional
            }
          } finally {
            setBusy(false);
          }
        },
      });
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : String(cause);
      // A stale assessment means the wallet changed after review: drop
      // the reviewed fee and re-check it, so the user reviews the fresh
      // fee instead of confirming against the old one.
      if (cause instanceof RipcordError && cause.code === RipcordCode.STALE_ASSESSMENT) {
        reviewedRef.current = null;
        setAssessment(null);
        setAssessedFor(null);
        setReassessTick(t => t + 1);
      }
      fail(
        'form',
        isScanBusyError(raw)
          ? 'The shared node is still busy after two minutes of waiting. Nothing moved; try again in a moment.'
          : formatL1Error(cause),
      );
    } finally {
      setQueuedCount(c => Math.max(0, c - 1));
    }
  };

  const setMaxAmount = () => {
    if (probe?.maxSats !== null && probe?.maxSats !== undefined) {
      setAmount(probe.maxSats.toString());
    }
  };

  const isPending = busy || queuedCount > 0;
  const feeSourceLabel = (source: 'node' | 'fallback') =>
    source === 'node' ? 'live node estimate' : 'fallback rate';

  if (!identity) {
    return (
      <section className="flow-screen">
        <p className="inline-error" role="alert">Create or recover an identity first, then send L1 sats.</p>
      </section>
    );
  }

  if (success) {
    return (
      <section className="flow-screen">
        <div className="send-receipt success-moment" role="status">
          <div className="send-receipt-check" aria-hidden="true">
            <Icon name="check" />
          </div>
          <div className="send-receipt-copy">
            <strong>L1 send complete</strong>
            <span>
              {formatSats(success.amountSats)} sent on-chain to {truncate(success.recipient, 8, 6)}.
            </span>
          </div>
        </div>
        <div className="send-summary" style={{ marginTop: '16px' }}>
          <span>Amount</span>
          <strong>{formatSats(success.amountSats)}</strong>
          <span>Network fee</span>
          <strong>
            {formatSats(success.feeSats)}
            {success.feeExact ? '' : ' (estimated)'}
          </strong>
          <span>Recipient</span>
          <strong title={success.recipient}>{truncate(success.recipient, 12, 10)}</strong>
        </div>
        <label className="address-label" htmlFor="l1-success-txid">Transaction ID</label>
        <output id="l1-success-txid" className="receive-address" style={{ wordBreak: 'break-all' }}>
          {success.txid}
        </output>
        <div className="rc-stepnav">
          <button
            type="button"
            className="secondary-action-compact"
            onClick={() => {
              void copyAddressAndAutoClear(success.txid, () => {
                void import('../lib/toasts').then(({ pushToast }) =>
                  pushToast({
                    title: 'Clipboard cleared',
                    body: 'The copied transaction ID was removed from the clipboard after 60 seconds.',
                    tone: 'info',
                  }),
                );
              });
              setCopiedTxid(true);
              window.setTimeout(() => setCopiedTxid(false), 2000);
            }}
          >
            {copiedTxid ? 'Copied!' : 'Copy transaction ID'}
          </button>
          <a className="secondary-action-compact" href={explorerTxUrl(success.txid)} target="_blank" rel="noreferrer">
            View on explorer ↗
          </a>
        </div>
        {!success.feeExact && (
          <p className="flow-note" role="note">
            The exact fee could not be read back from the node, so the fee above is the assessed estimate.
          </p>
        )}
        <button
          type="button"
          className="test-pull"
          onClick={() => {
            setSuccess(null);
            setAmount('');
            setAssessment(null);
            setAssessedFor(null);
            void runProbe();
          }}
        >
          Done
        </button>
      </section>
    );
  }

  return (
    <>
      <form className="send-form" aria-busy={isPending} onSubmit={handleReviewClick}>
        <label htmlFor="l1-send-recipient">Recipient address</label>
        <div className="recipient-input-row">
          <input
            ref={recipientRef}
            id="l1-send-recipient"
            name="recipient"
            autoComplete="off"
            value={recipient}
            onChange={event => {
              setRecipient(event.target.value.trim());
              if (error?.field === 'recipient') setError(null);
            }}
            placeholder={`${addressPrefix()}q…`}
            required
            aria-invalid={error?.field === 'recipient'}
            aria-describedby={error?.field === 'recipient' ? 'l1-send-recipient-error' : undefined}
          />
          <button
            type="button"
            className="scan-btn"
            onClick={() => setShowScanner(true)}
            disabled={!isBarcodeDetectorSupported}
            title={
              isBarcodeDetectorSupported
                ? 'Scan QR code with camera'
                : 'QR camera scanning requires BarcodeDetector API (supported in Chromium)'
            }
          >
            Scan
          </button>
        </div>
        {!isBarcodeDetectorSupported && (
          <small className="form-help scan-unsupported-note" style={{ color: 'var(--text-lo)' }}>
            Camera QR scanning requires browser BarcodeDetector support (e.g. Chrome/Chromium).
          </small>
        )}
        <small className="form-help">
          Enter a {networkLabel()} native SegWit (bc1q) address, such as another Ripcord wallet’s L1 address.
        </small>
        {recipient.trim().length > 12 && (() => {
          const parts = parseAddressHighlight(recipient);
          return (
            <div className="addr-highlight" aria-label={`Address starts with ${parts.head} and ends with ${parts.tail}`}>
              <span className="addr-head">{parts.head}</span>
              <span className="addr-mid">{parts.mid}</span>
              <span className="addr-tail">{parts.tail}</span>
            </div>
          );
        })()}
        {(() => {
          const variant = findSuspiciousVariant(recipient, [...saved, ...recent].map(r => r.address));
          return variant ? (
            <p className="inline-error" role="alert">
              This looks like your saved address {truncate(variant, 12, 10)} but with different letters (upper
              vs lower case). Check it character by character before sending.
            </p>
          ) : null;
        })()}
        {error?.field === 'recipient' && (
          <p id="l1-send-recipient-error" className="inline-error" role="alert">
            {error.message}
          </p>
        )}
        {recipient.trim() && !recipientCheck().ok && recipientCheck().message && error?.field !== 'recipient' && (
          <p className="inline-error" role="alert">{recipientCheck().message}</p>
        )}
        {(recent.length > 0 || saved.length > 0) && (
          <div className="recipient-memory" aria-label="Recent and saved recipients">
            {recent.length > 0 && (
              <>
                <span className="recipient-memory-label">Recent</span>
                <div className="recipient-chip-row">
                  {recent.slice(0, 6).map(entry => (
                    <button
                      key={entry.address}
                      type="button"
                      className="recipient-chip"
                      title={entry.address}
                      onClick={() => {
                        setRecipient(entry.address);
                        if (error?.field === 'recipient') setError(null);
                      }}
                    >
                      {entry.label ?? truncate(entry.address, 8, 6)}
                    </button>
                  ))}
                </div>
              </>
            )}
            {saved.length > 0 && (
              <>
                <span className="recipient-memory-label">Saved</span>
                <div className="recipient-chip-row">
                  {saved.map(entry => (
                    <span key={entry.address} className="recipient-chip saved">
                      <button
                        type="button"
                        className="recipient-chip-fill"
                        title={entry.address}
                        onClick={() => {
                          setRecipient(entry.address);
                          if (error?.field === 'recipient') setError(null);
                        }}
                      >
                        {entry.label ?? truncate(entry.address, 8, 6)}
                      </button>
                      <button
                        type="button"
                        className="recipient-chip-remove"
                        aria-label={`Remove saved address ${entry.label ?? entry.address}`}
                        onClick={() => {
                          removeSavedAddress(entry.address);
                          setSaved(loadSavedAddresses());
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        <div className="save-recipient-row">
          <input
            type="text"
            className="save-recipient-label"
            maxLength={40}
            placeholder="Label for this address (optional)"
            value={saveLabel}
            onChange={event => setSaveLabel(event.target.value)}
            aria-label="Label for saved address"
          />
          <button
            type="button"
            className="secondary-action-compact"
            disabled={!isUserAddress(recipient.trim(), network) || !isP2wpkhAddress(recipient.trim(), network)}
            onClick={() => {
              saveAddress(recipient.trim(), saveLabel);
              setSaved(loadSavedAddresses());
              setSaveLabel('');
              setSaveNote('Address saved on this device.');
              window.setTimeout(() => setSaveNote(''), 3000);
            }}
          >
            Save address
          </button>
        </div>
        {saveNote && <p className="flow-note" role="status">{saveNote}</p>}

        <p className="flow-note" role="status">
          Available on L1:{' '}
          <strong>
            {probe
              ? formatSats(probe.availableSats)
              : cachedBalance
                ? formatSats(cachedBalance.availableSats)
                : probeBusy
                  ? 'Checking…'
                  : '—'}
          </strong>
          {!probe && cachedBalance && (
            <> (last checked {formatLastChecked(cachedBalance.checkedAt)})</>
          )}
          {probe && wallet.l1BalanceSats !== null && wallet.l1BalanceSats !== probe.availableSats && (
            <>
              {' '}· Home shows {formatSats(wallet.l1BalanceSats)} at your L1 address alone; this covers your whole L1
              wallet, including change.
            </>
          )}
          {probe && probe.availableSats === 0n && ' — no L1 sats yet. Receive on L1 first, then come back to send.'}
        </p>
        {probeError && (
          <p className="inline-error" role="alert">{probeError}</p>
        )}
        {busyWaits > 0 && (
          <p className="flow-note" role="status">The shared node is busy. Waiting for it to free up; nothing has moved.</p>
        )}

        <div className="amount-label-row">
          <label htmlFor="l1-send-amount">Amount in sats</label>
          <div className="amount-spendable-hint">
            <span>
              Available: <strong>{probe ? formatSats(probe.availableSats) : cachedBalance ? formatSats(cachedBalance.availableSats) : '—'}</strong>
              {!probe && cachedBalance && <> (last checked {formatLastChecked(cachedBalance.checkedAt)})</>}
            </span>
            {probe?.maxSats !== null && probe?.maxSats !== undefined && probe.maxSats > 0n && (
              <button type="button" className="max-btn" onClick={setMaxAmount}>
                MAX
              </button>
            )}
          </div>
        </div>
        <input
          ref={amountRef}
          id="l1-send-amount"
          name="amount"
          type="number"
          min="1000"
          step="1"
          inputMode="numeric"
          value={amount}
          onChange={event => setAmount(event.target.value)}
          required
          aria-invalid={error?.field === 'amount'}
          aria-describedby={error?.field === 'amount' ? 'l1-send-amount-error' : undefined}
        />
        {error?.field === 'amount' && (
          <p id="l1-send-amount-error" className="inline-error" role="alert">
            {error.message}
          </p>
        )}
        {probe && probe.maxSats === null && probe.availableSats > 0n && (
          <p className="flow-note" role="status">
            Max is unavailable: after the fee, nothing above the 1,000-sat floor fits.
          </p>
        )}
        {assessing && (
          <p className="flow-note" role="status">Checking the fee…</p>
        )}
        {assessError && (
          <p className="inline-error" role="alert">{assessError}</p>
        )}
        {assessmentCurrent && assessment && (
          <div className="send-summary" aria-label="L1 send summary">
            <span>Network fee</span>
            <strong>
              {formatSats(assessment.feeSats)} at {assessment.feeRateSatVb} sat/vB · {feeSourceLabel(assessment.feeSource)}
            </strong>
            <span>Total taken from L1</span>
            <strong>{formatSats(assessment.totalSats)}</strong>
            <span>Stays on L1</span>
            <strong>{formatSats(assessment.availableSats - assessment.totalSats)}</strong>
            {feeCheck === 'warn' && (
              <span style={{ gridColumn: '1 / -1', color: '#991B1B', fontSize: '12px', textAlign: 'left' }} role="alert">
                <strong>Warning:</strong> the network fee ({formatSats(assessment.feeSats)}) is at least half the
                amount. Check the fee before you review.
              </span>
            )}
            <span style={{ gridColumn: '1 / -1', color: 'var(--text-lo)', fontSize: '11.5px', textAlign: 'right' }}>
              Fee estimated; the success screen shows the exact fee.
            </span>
          </div>
        )}

        <button className="test-pull" disabled={isPending || assessing}>
          {queuedCount > 1 ? 'Queued…' : isPending ? 'Sending…' : 'Review and send'}
        </button>
        {error?.field === 'form' && (
          <p className="inline-error" role="alert">
            {error.message}
          </p>
        )}
      </form>

      {showReview && assessmentCurrent && assessment && amountSats !== null && (
        <SendReviewModal
          recipient={recipient.trim()}
          amountSats={amountSats}
          feeSats={assessment.feeSats}
          hasLiveFee={assessment.feeSource === 'node'}
          feeNote={`${assessment.feeRateSatVb} sat/vB · ${feeSourceLabel(assessment.feeSource)}`}
          offChainBalance={assessment.availableSats}
          isPending={isPending}
          variant="l1"
          estimateNote={`Fee estimated at ${assessment.feeRateSatVb} sat/vB (${feeSourceLabel(assessment.feeSource)}). The success screen shows the exact fee.`}
          onConfirm={() => {
            setShowReview(false);
            void executeSend();
          }}
          onBack={() => setShowReview(false)}
        />
      )}

      {showScanner && (
        <QrScannerModal
          onScan={scannedAddr => {
            setRecipient(scannedAddr);
            if (error?.field === 'recipient') setError(null);
          }}
          onClose={() => setShowScanner(false)}
        />
      )}
    </>
  );
}
