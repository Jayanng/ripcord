import { useEffect, useRef, useState } from 'react';
import { useWallet, vaultRecordKey } from '../context/WalletContext';
import { formatSats, explorerTxUrl, L1Txid, Icon, truncate } from '../components/ui';
import { formatAmount } from '../lib/format';
import { HIDDEN_AMOUNT, useBalanceHidden } from '../lib/balancePrivacy';
import { MIN_VAULT_DEPOSIT_SATS } from '@ripcord/core/deposit';
import { isScanBusyError } from '@ripcord/core/net';
import { isDaemonSlowError, composeFlowErrorMessage } from '@ripcord/core/lifecycle';
import { readSavedDepositTxid, writeSavedDepositTxid, clearSavedDepositTxid } from '../lib/depositResume';
import { deriveNextVaultRound, isVaultRoundFunded } from '../lib/vaultRounds';
import type { VaultRecord } from '@ripcord/core/types';

// L1 deposit fee: the rate charged per vbyte, and the live-measured
// single-UTXO deposit size (the 10,000-sat deposit cost 282 sats at
// 2 sat/vB). Shared by the pre-confirm estimate and the broadcast call
// below so the two can never drift apart.
const DEPOSIT_FEE_RATE_SAT_VB = 2;
const ESTIMATED_DEPOSIT_VSIZE_VB = 141;

type FundView = 'form' | 'progress' | 'success';

// Live steps for the move, in order. fundVaultLifecycle reports four
// stages; 'registering' is the last step before the move is done.
const STEPS = ['Preparing deposit', 'Broadcasting', 'Confirming on L1', 'Minting VTXO', 'Done'];
const QUICK_AMOUNTS = [10_000n, 50_000n, 100_000n, 250_000n];

function stageToStep(stage: 'depositing' | 'confirming-deposit' | 'minting' | 'registering'): number {
  return stage === 'depositing' ? 1 : stage === 'confirming-deposit' ? 2 : stage === 'minting' ? 3 : 4;
}

/**
 * Manual funding (2026-12-07, approved mockup ripcord-manual-funding-mockup):
 * the user types exactly how much of the L1 balance to move into the vault,
 * sees the live network fee before confirming, watches the move run on an
 * animated progress screen, and gets a success sheet with the amount and
 * the transaction hash. Nothing moves until the user confirms. No fixed
 * deposit size: the core takes any amount above the 2,000-sat floor.
 */
export function FundScreen({ onBack }: { onBack?: () => void } = {}) {
  const wallet = useWallet();
  const { identity, activeVault } = wallet;
  const [balanceHidden] = useBalanceHidden();

  const [view, setView] = useState<FundView>('form');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errorBusy, setErrorBusy] = useState(false);

  // L1 deposit fee estimate. The daemon's tachi_feeEstimate guidance is a
  // flat per-TachiTx ledger-envelope fee (1 sat on an idle chain, verified
  // live against the signet daemon 2026-12-07), NOT the Bitcoin L1 fee
  // this move pays, so it must not feed this screen: it showed
  // "Network fee 1 sats" for a move that costs ~282 sats. The deposit is
  // a Bitcoin transaction charged at DEPOSIT_FEE_RATE_SAT_VB, the same rate
  // passed to fundVaultLifecycle below; the live-measured single-UTXO
  // deposit is 141 vB, so the estimate is 2 x 141 = 282 sats. Labelled
  // estimated; the exact fee is the one the broadcast reports (captured
  // below) and is shown on the success sheet.
  const liveFeeSats = BigInt(DEPOSIT_FEE_RATE_SAT_VB * ESTIMATED_DEPOSIT_VSIZE_VB);

  // Progress state
  const [step, setStep] = useState(0);
  const [confirmations, setConfirmations] = useState(0);
  const [busyWaits, setBusyWaits] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [broadcastFee, setBroadcastFee] = useState<bigint | null>(null);
  const [movedAmount, setMovedAmount] = useState<bigint | null>(null);
  const [movedTxid, setMovedTxid] = useState('');
  const [copied, setCopied] = useState(false);
  const startedAtRef = useRef(0);

  // Elapsed seconds tick while the move runs, so the progress screen is
  // alive, never still.
  useEffect(() => {
    if (view !== 'progress') return;
    const timer = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [view]);

  const l1Sats = wallet.l1BalanceSats ?? 0n;
  const l1Known = wallet.l1BalanceSats !== null;
  const amountSats = /^\d+$/.test(amount.trim()) ? BigInt(amount.trim()) : null;
  const maxSats = liveFeeSats !== null && l1Sats > liveFeeSats ? l1Sats - liveFeeSats : 0n;
  const amountError =
    amountSats === null
      ? ''
      : amountSats < MIN_VAULT_DEPOSIT_SATS
        ? `Minimum move is ${formatSats(MIN_VAULT_DEPOSIT_SATS)}.`
        : amountSats > maxSats
          ? `That is more than your L1 balance after the fee. Maximum is ${formatSats(maxSats)}.`
          : '';
  const valid = amountSats !== null && amountError === '' && liveFeeSats !== null && !busy && l1Known;
  const totalSats = amountSats !== null && liveFeeSats !== null ? amountSats + liveFeeSats : null;
  const staysSats = totalSats !== null ? l1Sats - totalSats : null;
  const chips = QUICK_AMOUNTS.filter(chip => chip <= maxSats);

  const startMove = async () => {
    if (!valid || !identity || !activeVault || busy || amountSats === null) return;
    const identityAtStart = identity;
    const amountToMove = amountSats;
    setBusy(true);
    setError('');
    setErrorBusy(false);
    setStep(0);
    setConfirmations(0);
    setBusyWaits(0);
    setElapsed(0);
    setBroadcastFee(null);
    startedAtRef.current = Date.now();
    setView('progress');
    try {
      const { fundVaultLifecycle } = await import('@ripcord/core/lifecycle');
      // Resolve the round to fund: an unfunded or mid-funding record takes
      // the deposit directly; a funded record needs a fresh round, because
      // each deposit is its own vault round (fundVaultLifecycle returns the
      // old deposit for a registered vault instead of broadcasting).
      //
      // The fresh round is deliberately NOT selected here. Selecting it
      // before the deposit runs parked the wallet on an unfunded round
      // whenever the deposit failed or the user backed out, and the Exit
      // screen then read that round as "Not funded" while another record
      // held the backing (2026-12-07, exit-wrong-vault). The selection
      // moves only on success below, onto the record that was just funded.
      let round: VaultRecord = activeVault;
      if (isVaultRoundFunded(activeVault)) {
        const next = await deriveNextVaultRound(wallet);
        round = next.record;
      }
      const savedDeposit = readSavedDepositTxid(round);
      const result = await fundVaultLifecycle({
        vault: round,
        mnemonic: identityAtStart.mnemonic,
        bitcoinRpcBaseUrl: wallet.baseUrl,
        daemonBaseUrl: wallet.daemonUrl,
        amountSats: amountToMove,
        feeRateSatVb: DEPOSIT_FEE_RATE_SAT_VB,
        existingDepositTxid: savedDeposit ?? undefined,
        claimedOutpoints: wallet.claimedOutpointsFor(round),
        onProgress: stage => {
          setBusyWaits(0);
          setStep(stageToStep(stage));
        },
        onConfirmationPoll: setConfirmations,
        onScanBusy: () => setBusyWaits(n => n + 1),
        onDepositBroadcast: deposit => {
          setBroadcastFee(deposit.feeSats);
          writeSavedDepositTxid(round, deposit.txid);
        },
      });
      setStep(STEPS.length);
      const fundedRecord = {
        ...round,
        funding: { txid: result.deposit.txid, vout: result.deposit.vout, valueSats: result.deposit.amountSats },
        vaultIdHex: result.vaultId,
        registered: true,
      };
      await wallet.updateVault(fundedRecord);
      wallet.selectVault(vaultRecordKey(fundedRecord));
      localStorage.removeItem(`ripcord:faucet:${identityAtStart.l1Address}`);
      clearSavedDepositTxid(round);
      setMovedAmount(result.deposit.amountSats);
      setMovedTxid(result.deposit.txid);
      wallet.refreshL1();
      setView('success');
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      if (isScanBusyError(raw)) {
        // Retries exhausted after 120s: still no red error. The move never
        // started, the amount is kept, and the user retries with one tap.
        setErrorBusy(true);
        setError('The shared node is still busy after two minutes of waiting. Nothing moved; try again in a moment.');
      } else {
        setErrorBusy(false);
        setError(isDaemonSlowError(e) ? 'The network is slow to answer. Nothing was lost: try again in a moment.' : composeFlowErrorMessage(e));
      }
      setView('form');
    } finally {
      setBusy(false);
    }
  };

  if (!identity) {
    return (
      <section className="flow-screen">
        <div className="flow-heading">
          <p className="eyebrow">Fund</p>
          <h2>No identity loaded</h2>
          <p>Return to the Wallet tab and create an identity before funding the vault.</p>
        </div>
      </section>
    );
  }

  const copyTxid = async () => {
    if (!movedTxid) return;
    try {
      await navigator.clipboard.writeText(movedTxid);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard failing must not block the success sheet.
    }
  };

  const stepLabel =
    step >= STEPS.length
      ? 'Move complete.'
      : step === 0
        ? 'Preparing your deposit…'
        : step === 1
          ? 'Broadcasting your deposit to Bitcoin L1…'
          : step === 2
            ? `Deposit broadcast. Waiting for 1 confirmation on Bitcoin L1…${confirmations > 0 ? ` (${confirmations} of 1 so far)` : ''}`
            : step === 3
              ? 'Deposit confirmed. Creating your spendable VTXO…'
              : 'VTXO ready. Registering the vault…';

  return (
    <section className="flow-screen fund-screen">
      {view === 'form' && (
        <>
          {onBack && (
            <button type="button" className="rc-back" onClick={onBack} aria-label="Back to wallet">
              ←
            </button>
          )}
          <div className="rc-screen-head">
            <h2>Move funds to vault</h2>
            <p>Choose how much of your Bitcoin L1 balance to move into the vault. Nothing moves until you confirm.</p>
          </div>

          {!activeVault ? (
            <p className="inline-error" role="alert">No vault loaded yet. Fund from L1 first to create one.</p>
          ) : !l1Known ? (
            <p className="flow-note" role="status">Checking Bitcoin L1 for deposits…</p>
          ) : l1Sats <= 0n ? (
            <p className="flow-note" role="status">
              No confirmed funds on Bitcoin L1 yet. Send BTC to your L1 settlement address first, then come back here.
            </p>
          ) : (
            <>
              <p className="fund-available" role="status">
                Available on L1: <strong>{balanceHidden ? HIDDEN_AMOUNT : formatSats(l1Sats)}</strong>
              </p>

              <label htmlFor="fund-amount">Amount to move (sats)</label>
              <div className="fund-amount-row">
                <input
                  id="fund-amount"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  placeholder="0"
                  value={amount}
                  disabled={busy}
                  onChange={event => setAmount(event.target.value.replace(/[^\d]/g, ''))}
                />
                <button
                  type="button"
                  className="secondary-action-compact"
                  disabled={busy || maxSats <= 0n}
                  onClick={() => setAmount(maxSats.toString())}
                >
                  Max
                </button>
              </div>

              {chips.length > 0 && (
                <div className="fund-chips" role="group" aria-label="Quick amounts">
                  {chips.map(chip => (
                    <button
                      key={chip.toString()}
                      type="button"
                      className={`rc-pilltab ${amountSats === chip ? 'active' : ''}`}
                      disabled={busy}
                      onClick={() => setAmount(chip.toString())}
                    >
                      {formatAmount(chip)}
                    </button>
                  ))}
                </div>
              )}

              {amountError && (
                <p className="inline-error" role="alert">{amountError}</p>
              )}

              <div className="send-summary fund-fee-box" aria-label="Fee and totals">
                <div className="fund-fee-row">
                  <span>Network fee</span>
                  <strong>{liveFeeSats === null ? 'Checking…' : `${formatSats(liveFeeSats)} (estimated)`}</strong>
                </div>
                <div className="fund-fee-row">
                  <span>Total taken from L1</span>
                  <strong>{totalSats === null ? '—' : formatSats(totalSats)}</strong>
                </div>
                <div className="fund-fee-row">
                  <span>Stays on L1</span>
                  <strong>{staysSats === null ? '—' : balanceHidden ? HIDDEN_AMOUNT : formatSats(staysSats)}</strong>
                </div>
              </div>
              <p className="form-help">
                Estimated at 2 sats/vB for a typical single-input deposit; the exact fee is confirmed when the deposit broadcasts.
                Each move is its own vault round.
              </p>

              {error && (
                <p className={errorBusy ? 'flow-note' : 'inline-error'} role={errorBusy ? 'status' : 'alert'}>{error}</p>
              )}

              <button
                type="button"
                className="test-pull"
                disabled={!valid}
                onClick={() => void startMove()}
              >
                {amountSats !== null && amountError === ''
                  ? `Move ${formatSats(amountSats)} into vault`
                  : 'Move into vault'}
              </button>
            </>
          )}
        </>
      )}

      {view === 'progress' && (
        <>
          <div className="rc-screen-head">
            <h2>Moving into vault</h2>
            <p>{stepLabel}</p>
          </div>
          <div className="fund-progress-bar" role="progressbar" aria-valuenow={Math.min(step, STEPS.length)} aria-valuemin={0} aria-valuemax={STEPS.length} aria-label="Funding progress">
            <div
              className="fund-progress-fill"
              style={{ width: `${(Math.min(step, STEPS.length) / STEPS.length) * 100}%` }}
            />
          </div>
          <ol className="funding-progress" aria-label="Funding steps">
            {STEPS.map((label, position) => {
              const done = position < step;
              const active = position === step && step < STEPS.length;
              return (
                <li key={label} className={done ? 'passed' : active ? 'active' : 'pending'}>
                  <span aria-hidden="true">{done ? '✓' : position + 1}</span>
                  {label}
                </li>
              );
            })}
          </ol>
          <p className="flow-note" role="status">
            {elapsed}s elapsed · {step < STEPS.length ? 'keep this screen open, the move runs in the background' : 'finishing up'}
          </p>
          {busyWaits > 0 && (
            <p className="flow-note fund-waiting" role="status">
              <span className="fund-pulse" aria-hidden="true" />
              Waiting for the shared node, your move is queued. The node is busy with another balance scan; this starts by
              itself when it frees up (retry {busyWaits}, up to 2 minutes).
            </p>
          )}
        </>
      )}

      {view === 'success' && (
        <div
          className="sheet-backdrop"
          onMouseDown={e => {
            if (e.target === e.currentTarget) onBack?.();
          }}
        >
          <aside className="fund-sheet" role="dialog" aria-modal="true" aria-labelledby="fund-success-title">
            <header>
              <div>
                <p className="eyebrow">Vault funded</p>
                <h2 id="fund-success-title">Move complete</h2>
              </div>
              <button type="button" aria-label="Close" onClick={() => onBack?.()}>
                <Icon name="close" />
              </button>
            </header>
            <p className="flow-note" role="status">
              {movedAmount !== null ? formatSats(movedAmount) : '—'} moved into your vault and registered as spendable.
            </p>
            <dl className="fund-success-rows">
              <div>
                <dt>Amount moved</dt>
                <dd>{movedAmount !== null ? formatSats(movedAmount) : '—'}</dd>
              </div>
              <div>
                <dt>Network fee paid</dt>
                <dd>{broadcastFee !== null ? formatSats(broadcastFee) : liveFeeSats !== null ? `${formatSats(liveFeeSats)} (estimated)` : '—'}</dd>
              </div>
              <div>
                <dt>Transaction</dt>
                <dd>
                  {movedTxid ? (
                    <L1Txid txid={movedTxid} />
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
            </dl>
            <p className="form-help">
              Tap the transaction id to copy it.
              {movedTxid && (
                <>
                  {' '}
                  <a className="explorer-link" href={explorerTxUrl(movedTxid)} target="_blank" rel="noreferrer">
                    View on the explorer ↗
                  </a>
                </>
              )}
            </p>
            {copied && <p className="flow-note" role="status">Transaction id copied.</p>}
            <button type="button" className="test-pull" onClick={() => void copyTxid()}>
              {copied ? 'Copied' : 'Copy transaction id'}
            </button>
            <button type="button" className="rc-btn-secondary" style={{ width: '100%', marginTop: 8 }} onClick={() => onBack?.()}>
              Done
            </button>
            <p className="form-help" style={{ marginTop: 12 }}>
              Your first spendable VTXO is minted from this deposit; the vault total on the Wallet tab updates once the
              L1 scan refreshes. {movedTxid ? `Deposit ${truncate(movedTxid, 10, 8)}.` : ''}
            </p>
          </aside>
        </div>
      )}
    </section>
  );
}
