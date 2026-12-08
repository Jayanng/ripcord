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
 * derivation fails. A record of every successful send (txid, amount,
 * exact fee, recipient, time) is kept in localStorage and shown in
 * Activity as an L1 Send row.
 */
import { useEffect, useRef, useState } from 'react';
import { getActiveNetwork, addressPrefix, networkLabel } from '../lib/network-state';
import { useWallet } from '../context/WalletContext';
import { formatSats, truncate, Icon, explorerTxUrl } from './ui';
import { describeDaemonFailure, isScanBusyError } from '@ripcord/core/net';
import { RipcordError, RipcordCode } from '@ripcord/core/errors';
import type { TachiNetwork } from '@ripcord/core';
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
  loadCachedL1FeeRate,
  saveCachedL1FeeRate,
  type CachedL1FeeRate,
} from '../lib/l1-fee-rate-cache';
import {
  loadRecentRecipients,
  loadSavedAddresses,
  recordRecipient,
  saveAddress,
  removeSavedAddress,
  type RecipientEntry,
} from '../lib/recipients';
import { appendL1SendRecord } from '../lib/l1-send-record';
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
  // Last good fee rate, shown as an approximate fee while the fresh
  // assessment runs. Display-only: never feeds the review or the send.
  const [cachedFeeRate, setCachedFeeRate] = useState<CachedL1FeeRate | null>(null);
  // Which network the cached rate above belongs to (audit fix): the
  // rate loads in an effect, so without this the previous network's
  // rate could render for one frame after a network switch.
  const [cachedFeeNetwork, setCachedFeeNetwork] = useState<string | null>(null);
  // Which wallet each displayed figure belongs to (re-audit fix): state
  // from the previous wallet can survive one render after an identity
  // switch, so the display is keyed and only renders a figure whose
  // address still matches the wallet on screen.
  const [probeAddress, setProbeAddress] = useState<string | null>(null);
  const [cachedAddress, setCachedAddress] = useState<string | null>(null);
  // Which backend the live probe figure was read through (re-audit fix):
  // the balance and Max are live reads, so a backend change invalidates
  // them exactly like a wallet change does.
  const [probeBaseUrl, setProbeBaseUrl] = useState<string | null>(null);
  // Which wallet each async status display belongs to (re-audit fix):
  // the clearing effect runs after the first render for a new wallet,
  // so the error / assessing / busy displays must be keyed at render
  // time too, or the old wallet's status flashes for one frame.
  const [probeErrorAddress, setProbeErrorAddress] = useState<string | null>(null);
  const [assessErrorAddress, setAssessErrorAddress] = useState<string | null>(null);
  const [assessingAddress, setAssessingAddress] = useState<string | null>(null);
  const [busyWaitsAddress, setBusyWaitsAddress] = useState<string | null>(null);
  const [assessment, setAssessment] = useState<L1SendAssessment | null>(null);
  const [assessedFor, setAssessedFor] = useState<{ to: string; amount: string; l1Address: string; network: string; baseUrl: string } | null>(null);
  const [reassessTick, setReassessTick] = useState(0);
  // Refresh trigger (re-audit fix): the post-send refresh must run from
  // the current render's context, not from the render captured when the
  // send was queued. Bumping this re-runs the probe effect with the
  // current wallet, network, and backend.
  const [probeTick, setProbeTick] = useState(0);
  const [assessing, setAssessing] = useState(false);
  const [assessError, setAssessError] = useState('');
  const [busyWaits, setBusyWaits] = useState(0);
  // Sends this form has queued or executing, by sending wallet, plus
  // the wallet whose send is currently executing (re-audit fix): the
  // pending display must describe this wallet's own send, not another
  // wallet's queue entry, and a send queued behind another wallet's
  // shows "Queued…" instead of "Sending…".
  const [pendingSends, setPendingSends] = useState<string[]>([]);
  const [executingAddress, setExecutingAddress] = useState<string | null>(null);
  const [error, setError] = useState<{ field: Field; message: string } | null>(null);
  // Which wallet a form error belongs to (re-audit fix): the clearing
  // effect runs after the first render for a new wallet, so the error
  // must be keyed at render time too, or the old wallet's error flashes
  // for one frame, and a send failing after a switch must not install a
  // foreign error on the new wallet's form.
  const [errorAddress, setErrorAddress] = useState<string | null>(null);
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
    l1Address: string;
    network: TachiNetwork;
  } | null>(null);
  const [copiedTxid, setCopiedTxid] = useState(false);
  const reviewedRef = useRef<{
    assessment: L1SendAssessment;
    to: string;
    amountSats: bigint;
    l1Address: string;
    network: string;
    baseUrl: string;
  } | null>(null);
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
  // Probe generation (re-audit fix): the address check alone cannot tell
  // an A -> B -> A return apart, so every probe takes a sequence number
  // and only the latest generation may write state. Bumped on every probe
  // start and on a successful send, so a pre-send probe can never
  // repopulate the cache with the pre-send balance afterwards.
  const probeSeqRef = useRef(0);
  // Send generation (re-audit fix, item 2): a pre-send assess resolving
  // after the send would write the pre-send balance back into the cache,
  // the same repopulation the probe invalidation stops. Bumped on every
  // successful send; the assess cache write checks it.
  const sendSeqRef = useRef(0);
  const ownAddresses = [
    ...(identity ? [identity.l1Address, identity.userAddress] : []),
    ...wallet.vaults.map(item => String(item.address)),
  ];

  const runProbe = async () => {
    if (!identity) return;
    const mnemonic = identity.mnemonic;
    const addressAtStart = identity.l1Address;
    const seq = ++probeSeqRef.current;
    setProbeBusy(true);
    setProbeError('');
    setProbeErrorAddress(null);
    try {
      const result = await probeL1Balance({
        mnemonic,
        network,
        rpcBaseUrl: wallet.baseUrl,
        onScanBusy: () => {
          if (probeSeqRef.current === seq && l1AddressRef.current === addressAtStart) {
            setBusyWaits(n => n + 1);
            setBusyWaitsAddress(addressAtStart);
          }
        },
      });
      // Ignore a probe that resolves after an identity switch, a return
      // to an earlier wallet, or a newer probe: its balance and Max
      // belong to an older read, not the wallet on screen now.
      if (!mountedRef.current || l1AddressRef.current !== addressAtStart || probeSeqRef.current !== seq) return;
      setProbe(result);
      setProbeAddress(addressAtStart);
      setProbeBaseUrl(wallet.baseUrl);
      setBusyWaits(0);
      setBusyWaitsAddress(null);
      saveCachedL1Balance(identity.l1Address, network, result.availableSats);
      saveCachedL1FeeRate(network, result.feeRateSatVb, result.feeSource);
      setCachedFeeRate({ satPerVb: result.feeRateSatVb, source: result.feeSource, checkedAt: Date.now() });
      setCachedFeeNetwork(network);
    } catch (cause) {
      if (!mountedRef.current || l1AddressRef.current !== addressAtStart || probeSeqRef.current !== seq) return;
      const raw = cause instanceof Error ? cause.message : String(cause);
      setProbeError(
        isScanBusyError(raw)
          ? 'The shared node is still busy after two minutes of waiting. Nothing moved; try again in a moment.'
          : formatL1Error(cause),
      );
      setProbeErrorAddress(addressAtStart);
    } finally {
      // Only the latest generation may clear the busy flag: a stale
      // probe finishing after a newer one started must not clear it
      // while the newer scan is still running.
      if (mountedRef.current && probeSeqRef.current === seq) setProbeBusy(false);
    }
  };

  useEffect(() => {
    void runProbe();
    // Probe once on entry to the rail; re-probe after a send, not on every render.
    // A backend change re-probes too: the balance and Max are live reads
    // through that backend, and the display is keyed to it. probeTick is
    // bumped by the post-send refresh so the probe runs from the current
    // render's context, never from a stale captured closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity?.l1Address, wallet.baseUrl, probeTick]);

  // Load the cached balance for this wallet so the screen shows a figure
  // immediately while the fresh probe runs. The live probe result, the
  // assessment, and any open review from the previous wallet are cleared,
  // so none is ever shown or confirmed for this one.
  useEffect(() => {
    setProbe(null);
    setProbeAddress(null);
    setProbeBaseUrl(null);
    setProbeError('');
    setProbeErrorAddress(null);
    setAssessment(null);
    setAssessedFor(null);
    setAssessError('');
    setAssessErrorAddress(null);
    setAssessing(false);
    setAssessingAddress(null);
    setBusyWaits(0);
    setBusyWaitsAddress(null);
    setError(null);
    setErrorAddress(null);
    setSuccess(null);
    setCopiedTxid(false);
    reviewedRef.current = null;
    setShowReview(false);
    setCachedBalance(identity?.l1Address ? loadCachedL1Balance(identity.l1Address, network) : null);
    setCachedAddress(identity?.l1Address ?? null);
    // The fee rate is per network, not per wallet, so it loads here too:
    // a rate cached on an earlier visit is the approximate fee until the
    // fresh assessment lands.
    setCachedFeeRate(loadCachedL1FeeRate(network));
    setCachedFeeNetwork(network);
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
    // A cancelled assessment must not leave the "Checking the fee…"
    // note and a disabled submit behind: the invalid-input branch
    // returns without touching assessing, and the cancelled request's
    // finally declines to clear it (active is false). Reset at the
    // start of every run, before the invalid-input return and before
    // scheduling the debounce; the old request's finally stays guarded
    // by active, so it cannot clear a newer request's status.
    setAssessing(false);
    setAssessingAddress(null);
    if (!identity || !recipientOk || amountSats === null || amountSats < 1000n) {
      setAssessment(null);
      setAssessedFor(null);
      setAssessError('');
      setAssessErrorAddress(null);
      return;
    }
    const to = recipient.trim();
    const amountText = amount.trim();
    const mnemonic = identity.mnemonic;
    let active = true;
    const timer = window.setTimeout(() => {
      setAssessing(true);
      setAssessingAddress(identity.l1Address);
      setAssessError('');
      setAssessErrorAddress(null);
      const sendSeqAtStart = sendSeqRef.current;
      void assessL1Send({
        mnemonic,
        network,
        rpcBaseUrl: wallet.baseUrl,
        to,
        amountSats,
        ownAddresses,
        onScanBusy: () => {
          // A cancelled assessment (effect cleaned up by a switch, an
          // edit, or a backend change) must not overwrite the current
          // wallet's busy status.
          if (!active) return;
          setBusyWaits(n => n + 1);
          setBusyWaitsAddress(identity.l1Address);
        },
      })
        .then(result => {
          // The whole result is gated on the send generation, not just
          // the cache write: an assessment pending when a send succeeds
          // is pre-send state, and installing it would make it current
          // again even though the wallet moved.
          if (!active || sendSeqRef.current !== sendSeqAtStart) return;
          setAssessment(result);
          setAssessedFor({ to, amount: amountText, l1Address: identity.l1Address, network, baseUrl: wallet.baseUrl });
          setBusyWaits(0);
          setBusyWaitsAddress(null);
          saveCachedL1Balance(identity.l1Address, network, result.availableSats);
          saveCachedL1FeeRate(network, result.feeRateSatVb, result.feeSource);
          setCachedFeeRate({ satPerVb: result.feeRateSatVb, source: result.feeSource, checkedAt: Date.now() });
          setCachedFeeNetwork(network);
        })
        .catch(cause => {
          if (!active || sendSeqRef.current !== sendSeqAtStart) return;
          const raw = cause instanceof Error ? cause.message : String(cause);
          setAssessment(null);
          setAssessedFor(null);
          setAssessError(
            isScanBusyError(raw)
              ? 'The shared node is still busy. Waiting for it to free up; nothing has moved.'
              : formatL1Error(cause),
          );
          setAssessErrorAddress(identity.l1Address);
        })
        .finally(() => {
          if (active) {
            setAssessing(false);
            setAssessingAddress(null);
          }
        });
    }, 600);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
    // ownAddresses changes identity only when the vault list changes; the
    // assessment inputs are recipient + amount + identity + reassessTick
    // (bumped after a stale-assessment refusal so the fee is re-checked).
    // wallet.baseUrl is a dependency too: an assessment is a live quote
    // from that backend, and a backend change must re-assess, not reuse
    // the old backend's fee.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity?.l1Address, recipient, amount, network, wallet.baseUrl, reassessTick]);

  const fail = (field: Field, message: string, address?: string) => {
    setError({ field, message });
    // The error belongs to the wallet that raised it: a send failing
    // after a switch passes its sender explicitly, so the new wallet's
    // form never shows a foreign error.
    setErrorAddress(address ?? identity?.l1Address ?? null);
    requestAnimationFrame(() =>
      (field === 'recipient' ? recipientRef.current : field === 'amount' ? amountRef.current : null)?.focus(),
    );
  };

  // Only an error belonging to the wallet on screen may render (see
  // errorAddress above): the clearing effect cannot cover the first
  // render after a switch.
  const errorShown = error && errorAddress === identity?.l1Address ? error : null;

  const assessmentCurrent =
    assessment !== null &&
    assessedFor !== null &&
    assessedFor.to === recipient.trim() &&
    assessedFor.amount === amount.trim() &&
    assessedFor.l1Address === identity?.l1Address &&
    assessedFor.network === network &&
    assessedFor.baseUrl === wallet.baseUrl;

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
    if (assessingForWallet) return fail('form', 'Still checking the fee. Wait a moment, then review.');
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
    // Bind the review to the exact recipient and amount it checked,
    // and to the wallet context it was checked against (audit fix):
    // execution sends these values, never whatever the form holds later,
    // so an edit after review cannot ride on the old fee, and a wallet
    // or backend switch cannot redirect a reviewed send.
    reviewedRef.current = {
      assessment,
      to: recipient.trim(),
      amountSats,
      l1Address: identity.l1Address,
      network,
      baseUrl: wallet.baseUrl,
    };
    setShowReview(true);
  };

  const executeSend = async () => {
    const identityAtStart = wallet.identity;
    if (!identityAtStart) return fail('form', 'Unlock the wallet before sending');
    const reviewed = reviewedRef.current;
    if (!reviewed) return fail('form', 'Review the send first: the fee check expired.');
    const networkAtStart = getActiveNetwork();
    const rpcBaseUrl = wallet.baseUrl;
    // The wallet, network, and backend must still be the ones the review
    // was checked against; otherwise the reviewed fee and inputs describe
    // a different context and the user reviews again.
    if (
      identityAtStart.l1Address !== reviewed.l1Address ||
      networkAtStart !== reviewed.network ||
      rpcBaseUrl !== reviewed.baseUrl
    ) {
      return fail('form', 'The wallet changed since review. Review the send again.');
    }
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
    const ownAtStart = ownAddresses;

    setPendingSends(list => [...list, identityAtStart.l1Address]);
    try {
      await wallet.txQueue.enqueue({
        id: `l1-send-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        execute: async () => {
          setExecutingAddress(identityAtStart.l1Address);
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
              onScanBusy: () => {
                // A send running after a switch must not overwrite the
                // new wallet's busy status.
                if (!mountedRef.current || l1AddressRef.current !== identityAtStart.l1Address) return;
                setBusyWaits(n => n + 1);
                setBusyWaitsAddress(identityAtStart.l1Address);
              },
            });
            recordRecipient(to);
            // Activity record (fix 1, 2026-12-08): written once, right
            // after a successful broadcast, when the exact fee is known.
            // Keyed to the sending wallet, never to whatever is on screen
            // now, and never on failure: a failed send leaves no row.
            appendL1SendRecord(identityAtStart.l1Address, networkAtStart, {
              txid: result.txid,
              amountSats: sats.toString(),
              feeSats: result.feeSats.toString(),
              feeExact: result.feeExact,
              recipient: to,
              createdAt: Date.now(),
              network: networkAtStart,
            });
            setRecent(loadRecentRecipients());
            wallet.refreshL1();
            void import('../lib/toasts').then(({ pushToast }) =>
              pushToast({
                title: 'L1 send broadcast',
                body: `${formatSats(sats)} to ${truncate(to, 8, 6)} · fee ${formatSats(result.feeSats)}${result.feeExact ? '' : ' (estimated)'}.`,
                href: explorerTxUrl(result.txid, networkAtStart),
                hrefLabel: 'View transaction ↗',
                tone: 'success',
              }),
            );
            // The balances are stale by exactly this send until the fresh
            // probe lands, but only the wallet that sent may be refreshed
            // here (re-audit fix): if the user switched wallets while the
            // send was pending, the new wallet's own probe is already
            // running, and invalidating it, clearing its displayed
            // figures, or showing this send's success screen on it would
            // leave it with no balance and no Max until another probe is
            // triggered. The sender's stored cache is still cleared: it
            // is stale by this send whatever is on screen. The toast
            // above already reported this send, whichever wallet is on
            // screen now.
            clearCachedL1Balance(identityAtStart.l1Address, networkAtStart);
            if (mountedRef.current && l1AddressRef.current === identityAtStart.l1Address) {
              setSuccess({
                txid: result.txid,
                feeSats: result.feeSats,
                feeExact: result.feeExact,
                amountSats: sats,
                recipient: to,
                l1Address: identityAtStart.l1Address,
                network: networkAtStart,
              });
              probeSeqRef.current += 1;
              sendSeqRef.current += 1;
              // The assessment was consumed by this send: it describes
              // the pre-send wallet, so it must not stay current.
              setAssessment(null);
              setAssessedFor(null);
              setBusyWaits(0);
              setBusyWaitsAddress(null);
              setCachedBalance(null);
              setCachedAddress(null);
              setProbe(null);
              setProbeAddress(null);
              // Refresh from the current context, not the send's captured
              // render (re-audit fix): if the wallet switched backends
              // while the send was pending, the captured probe would run
              // against the old backend, invalidate the new backend's
              // probe, and install a figure the screen rejects, leaving
              // no live balance and no Max. Bumping the tick re-runs the
              // probe effect from the latest render instead.
              setProbeTick(t => t + 1);
            }
            try {
              navigator.vibrate?.(30);
            } catch {
              // haptics are optional
            }
          } finally {
            setExecutingAddress(null);
          }
        },
      });
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : String(cause);
      const message = isScanBusyError(raw)
        ? 'The shared node is still busy after two minutes of waiting. Nothing moved; try again in a moment.'
        : formatL1Error(cause);
      // A stale assessment means the wallet changed after review: drop
      // the reviewed fee and re-check it, so the user reviews the fresh
      // fee instead of confirming against the old one. Only the wallet
      // that sent may have its assessment cleared: if the user switched
      // while the send was pending, the new wallet's own assessment
      // must not be wiped by the old wallet's failure.
      if (cause instanceof RipcordError && cause.code === RipcordCode.STALE_ASSESSMENT) {
        if (l1AddressRef.current === identityAtStart.l1Address) {
          reviewedRef.current = null;
          setAssessment(null);
          setAssessedFor(null);
          setReassessTick(t => t + 1);
        }
      }
      // The inline error belongs to the sending wallet: only write it
      // when that wallet is still on screen, or it would overwrite the
      // new wallet's own error. Off screen (switched away, or navigated
      // away) the failure reports by toast instead, so it is never
      // silent and never lands as a foreign error on another form.
      if (mountedRef.current && l1AddressRef.current === identityAtStart.l1Address) {
        fail('form', message, identityAtStart.l1Address);
      } else {
        void import('../lib/toasts').then(({ pushToast }) =>
          pushToast({
            title: 'L1 send failed',
            body: message,
            tone: 'error',
          }),
        );
      }
    } finally {
      // Drop one pending entry for the sending wallet, whenever it
      // settles: the shared queue may still hold another wallet's.
      setPendingSends(list => {
        const at = list.indexOf(identityAtStart.l1Address);
        if (at < 0) return list;
        const next = [...list];
        next.splice(at, 1);
        return next;
      });
    }
  };

  const setMaxAmount = () => {
    if (
      probeAddress === identity?.l1Address &&
      probeBaseUrl === wallet.baseUrl &&
      probe?.maxSats !== null &&
      probe?.maxSats !== undefined
    ) {
      setAmount(probe.maxSats.toString());
    }
  };

  // Only a figure belonging to the wallet on screen may render: state
  // from a previous wallet can survive one render after a switch, and
  // the keyed check hides it until the effect loads this wallet's own.
  // The live probe is keyed by backend too: its balance and Max were
  // read through that backend. The cached figure is historical by
  // design (labelled with its check time), so it stays keyed by wallet
  // only.
  const probeShown =
    probe && probeAddress === identity?.l1Address && probeBaseUrl === wallet.baseUrl ? probe : null;
  const cachedShown = cachedBalance && cachedAddress === identity?.l1Address ? cachedBalance : null;

  // Pending work belonging to the wallet on screen only: another
  // wallet's queued or executing send must not disable this form, mark
  // it busy, or label its button "Sending…". The shared txQueue still
  // serializes execution, so a second wallet may queue behind the first.
  const pendingForWallet = identity ? pendingSends.includes(identity.l1Address) : false;
  const executingForWallet = executingAddress === identity?.l1Address;
  const isPending = pendingForWallet;
  // Fee-check status for the wallet on screen only (re-audit fix): the
  // message, the review guard, and the button must agree, or a wallet
  // switched in during another wallet's fee check gets a disabled
  // button with no explanation.
  const assessingForWallet = assessing && assessingAddress === identity?.l1Address;
  const feeSourceLabel = (source: 'node' | 'fallback') =>
    source === 'node' ? 'live node estimate' : 'fallback rate';

  if (!identity) {
    return (
      <section className="flow-screen">
        <p className="inline-error" role="alert">Create or recover an identity first, then send L1 sats.</p>
      </section>
    );
  }

  // The success screen belongs to the wallet that sent (re-audit fix):
  // a completed send's record must not persist on another wallet's
  // screen after a switch, and its explorer link comes from the
  // transaction's own network, not whichever network is active now.
  if (success && success.l1Address === identity?.l1Address && success.network === network) {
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
          <a className="secondary-action-compact" href={explorerTxUrl(success.txid, success.network)} target="_blank" rel="noreferrer">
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
            aria-invalid={errorShown?.field === 'recipient'}
            aria-describedby={errorShown?.field === 'recipient' ? 'l1-send-recipient-error' : undefined}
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
        {errorShown?.field === 'recipient' && (
          <p id="l1-send-recipient-error" className="inline-error" role="alert">
            {errorShown.message}
          </p>
        )}
        {recipient.trim() && !recipientCheck().ok && recipientCheck().message && errorShown?.field !== 'recipient' && (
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
            {probeShown
              ? formatSats(probeShown.availableSats)
              : cachedShown
                ? formatSats(cachedShown.availableSats)
                : wallet.l1BalanceSats !== null
                  ? formatSats(wallet.l1BalanceSats)
                  : probeBusy
                    ? 'Checking…'
                    : '—'}
          </strong>
          {!probeShown && cachedShown && (
            <> (last checked {formatLastChecked(cachedShown.checkedAt)})</>
          )}
          {!probeShown && !cachedShown && wallet.l1BalanceSats !== null && (
            <> (at your L1 address; the sendable balance for the whole L1 wallet, including change, is still being checked)</>
          )}
          {probeShown && wallet.l1BalanceSats !== null && wallet.l1BalanceSats !== probeShown.availableSats && (
            <>
              {' '}· Home shows {formatSats(wallet.l1BalanceSats)} at your L1 address alone; this covers your whole L1
              wallet, including change.
            </>
          )}
          {probeShown && probeShown.availableSats === 0n && ' — no L1 sats yet. Receive on L1 first, then come back to send.'}
        </p>
        {probeError && probeErrorAddress === identity?.l1Address && (
          <p className="inline-error" role="alert">{probeError}</p>
        )}
        {busyWaits > 0 && busyWaitsAddress === identity?.l1Address && (
          <p className="flow-note" role="status">The shared node is busy. Waiting for it to free up; nothing has moved.</p>
        )}

        <div className="amount-label-row">
          <label htmlFor="l1-send-amount">Amount in sats</label>
          <div className="amount-spendable-hint">
            <span>
              {probeShown || cachedShown ? (
                <>
                  Available: <strong>{probeShown ? formatSats(probeShown.availableSats) : cachedShown ? formatSats(cachedShown.availableSats) : '—'}</strong>
                  {!probeShown && cachedShown && <> (last checked {formatLastChecked(cachedShown.checkedAt)})</>}
                </>
              ) : wallet.l1BalanceSats !== null ? (
                <>
                  Balance at your L1 address: <strong>{formatSats(wallet.l1BalanceSats)}</strong>
                </>
              ) : (
                <>
                  Available: <strong>—</strong>
                </>
              )}
            </span>
            {probeShown?.maxSats !== null && probeShown?.maxSats !== undefined && probeShown.maxSats > 0n && (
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
          aria-invalid={errorShown?.field === 'amount'}
          aria-describedby={errorShown?.field === 'amount' ? 'l1-send-amount-error' : undefined}
        />
        {errorShown?.field === 'amount' && (
          <p id="l1-send-amount-error" className="inline-error" role="alert">
            {errorShown.message}
          </p>
        )}
        {probeShown && probeShown.maxSats === null && probeShown.availableSats > 0n && (
          <p className="flow-note" role="status">
            Max is unavailable: after the fee, nothing above the 1,000-sat floor fits.
          </p>
        )}
        {/* Approximate fee from the cached rate while the fresh assessment
          runs: 141 vB is the 1-input/2-output shape, so the figure is
          labelled "about" because the input count is not known until the
          sync. Display-only; the review and the send use the fresh
          assessment, never this. */}
        {assessingForWallet && (
          <p className="flow-note" role="status">
            {cachedFeeRate && cachedFeeNetwork === network ? (
              <>
                Fee about {formatSats(BigInt(141 * cachedFeeRate.satPerVb))} sats at {cachedFeeRate.satPerVb} sat/vB
                {' '}({feeSourceLabel(cachedFeeRate.source)}, last checked {formatLastChecked(cachedFeeRate.checkedAt)})
                {' '}· confirming the exact fee…
              </>
            ) : (
              'Checking the fee…'
            )}
          </p>
        )}
        {assessError && assessErrorAddress === identity?.l1Address && (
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

        <button className="test-pull" disabled={isPending || assessingForWallet}>
          {pendingForWallet ? (executingForWallet ? 'Sending…' : 'Queued…') : 'Review and send'}
        </button>
        {errorShown?.field === 'form' && (
          <p className="inline-error" role="alert">
            {errorShown.message}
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
