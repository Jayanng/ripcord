import { useState } from 'react';
import { useWallet, vaultRecordKey } from '../context/WalletContext';
import { SentinelAlertBanner } from '../components/WatchtowerPanel';
import { L1Txid, formatSats, truncate } from '../components/ui';
import { BalanceHero } from '../components/BalanceHero';
import { HIDDEN_AMOUNT, useBalanceHidden } from '../lib/balancePrivacy';
import { ExitRing } from '../components/ExitRing';
import { ActivityRow, type ActivityItem } from '../components/ActivityRow';
import { ProofSheet } from '../components/ProofSheet';
import type { PaymentReceipt } from '@ripcord/core/types';
import type { ExtraScreen } from './AllScreens';
import { DEFAULT_VAULT_DEPOSIT_SATS } from '@ripcord/core/deposit';
import { clearSavedDepositTxid, writeSavedDepositTxid } from '../lib/depositResume';
import { composeFlowErrorMessage, isDaemonSlowError } from '@ripcord/core/lifecycle';

type HomeTab = 'vtxos' | 'activity' | 'exit';

/**
 * Mockup home: hero, two actions (Send, Receive), pill tabs (VTXOs / Activity /
 * Exit readiness), self-healing card and a Review all screens card.
 * Vault, VTXO, Sentinel and Conscience no longer stack here; they are
 * their own screens, reached from the tabs and the links below.
 */
export function BalanceScreen({
  onSend,
  onReceive,
  onExit,
  onProofs,
  onActivity,
  onOpen,
}: {
  onSend?: () => void;
  onReceive?: () => void;
  onExit?: () => void;
  onProofs?: () => void;
  onActivity?: () => void;
  onOpen?: (screen: ExtraScreen) => void;
}) {
  const wallet = useWallet();
  const { identity, exitReadiness, liveVtxos, activity, receipts } = wallet;
  const [tab, setTab] = useState<HomeTab>('vtxos');
  const [selectedReceipt, setSelectedReceipt] = useState<PaymentReceipt | null>(null);
  // Eye toggle (BalanceHero): hides every money amount on this screen
  // behind •••••• until tapped again. Persists in localStorage.
  const [balanceHidden] = useBalanceHidden();

  // Balance bug 2026-11-30: 500,000 sats confirmed on Bitcoin L1 at the
  // settlement address showed as 0.00000000 BTC on this screen, because the
  // only code that converts L1 funds into the vault lived on the Vault
  // screen and in setup, neither of which a returning user opens. The hero
  // now counts L1 funds, and this banner names them and offers the one
  // step that makes them spendable. The conversion itself is the same
  // fundVaultLifecycle call the Vault screen runs (same deposit amount,
  // same single-flight guard in core), not a second implementation.
  const vaultReady = Boolean(
    (wallet.activeVault?.funding || wallet.activeVault?.vaultIdHex) &&
    (wallet.activeVault?.registered || wallet.activeVault?.vaultIdHex),
  );
  const l1Sats = wallet.l1BalanceSats ?? 0n;
  // P0 UX 2026-11-30: the banner used to vanish the moment the vault was
  // ready, so remaining L1 sats had no action, only a breakdown segment.
  // It now stays visible whenever L1 sats remain. A second deposit cannot
  // reuse the funded vault record (fundVaultLifecycle early-returns for a
  // registered vault; each deposit is its own vault round), so after the
  // first funding the button opens the Vault screen, where a new round
  // is started and funded by the existing flow.
  const showL1Banner = Boolean(wallet.identity && wallet.activeVault && l1Sats > 0n);
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveFlow, setMoveFlow] = useState('');
  const [moveError, setMoveError] = useState('');
  const moveFlowLabel =
    moveFlow === 'depositing' ? 'Moving your L1 funds into the vault…'
    : moveFlow === 'confirming-deposit' ? 'Deposit broadcast. Waiting for 1 confirmation on Bitcoin L1…'
    : moveFlow === 'minting' ? 'Deposit confirmed. Creating your first spendable VTXO…'
    : moveFlow === 'registering' ? 'VTXO ready. Registering the vault…'
    : moveFlow === 'complete' ? 'Vault funded and registered.'
    : '';
  const moveIntoVault = async () => {
    if (!wallet.identity || !wallet.activeVault || moveBusy) return;
    const activeVault = wallet.activeVault;
    const identityAtStart = wallet.identity;
    setMoveBusy(true);
    setMoveError('');
    setMoveFlow('depositing');
    try {
      const { fundVaultLifecycle } = await import('@ripcord/core/lifecycle');
      const result = await fundVaultLifecycle({
        vault: activeVault,
        mnemonic: identityAtStart.mnemonic,
        bitcoinRpcBaseUrl: wallet.baseUrl,
        daemonBaseUrl: wallet.daemonUrl,
        amountSats: DEFAULT_VAULT_DEPOSIT_SATS,
        feeRateSatVb: 2,
        claimedOutpoints: wallet.claimedOutpointsFor(activeVault),
        onProgress: setMoveFlow,
        onDepositBroadcast: deposit => writeSavedDepositTxid(activeVault, deposit.txid),
      });
      setMoveFlow('complete');
      const fundedRecord = {
        ...activeVault,
        funding: { txid: result.deposit.txid, vout: result.deposit.vout, valueSats: result.deposit.amountSats },
        vaultIdHex: result.vaultId,
        registered: true,
      };
      await wallet.updateVault(fundedRecord);
      wallet.selectVault(vaultRecordKey(fundedRecord));
      localStorage.removeItem(`ripcord:faucet:${identityAtStart.l1Address}`);
      clearSavedDepositTxid(activeVault);
    } catch (e) {
      setMoveFlow('');
      setMoveError(isDaemonSlowError(e) ? 'The network is slow to answer. Nothing was lost: try again in a moment.' : composeFlowErrorMessage(e));
    } finally {
      setMoveBusy(false);
    }
  };

  const ownerKeys = identity
    ? [identity.xOnly.toLowerCase(), identity.userKeyDescriptor.publicKey.toLowerCase()]
    : [];
  const recentItems: ActivityItem[] = [...activity, ...receipts].slice(0, 3);
  // Exit honesty 2026-11-30: after an exit settles, the daemon still lists
  // the vault's notes as unspent, but their backing was swept to L1, so they
  // are void, not spendable. useBalance already zeroes them; the home list
  // read liveVtxos directly and kept showing "1 live · Spendable" after
  // Johnson's exit (tx 926f087a0646323626b8612e26d7fed92db92b6ac714a783ed66179df0122a03).
  // The rows stay as public history, labelled Void, and the live count is 0.
  const exited = exitReadiness?.status === 'spent';
  const vtxos = liveVtxos.filter(v => !v.spent).slice(0, 3);
  const liveCount = exited ? 0 : liveVtxos.filter(v => !v.spent).length;

  return (
    <div className="balance-home">
      <SentinelAlertBanner onExit={() => onExit?.()} />

      {exitReadiness?.status === 'spent' && (() => {
        const spentBy = exitReadiness.spentBy ?? null;
        const sovereignSweep = Boolean(
          spentBy?.txid &&
          identity?.l1Address &&
          spentBy.destination === identity.l1Address &&
          (spentBy.confirmations ?? 0) > 0,
        );
        const pendingSweep = Boolean(
          spentBy?.txid &&
          identity?.l1Address &&
          spentBy.destination === identity.l1Address &&
          (spentBy.confirmations ?? 0) === 0,
        );
        return (
          <div
            role="status"
            className="rc-amber"
            style={{ background: '#E6F4EC', color: '#177245' }}
          >
            <strong>
              {sovereignSweep ? 'Exited to Bitcoin L1' : pendingSweep ? 'Exit waiting for confirmation' : 'Funding spent on Bitcoin L1'}
            </strong>
            {sovereignSweep
              ? "This vault's funds have been swept back to your own L1 settlement address. The vault is now closed and shows as spent."
              : pendingSweep
                ? 'An exit transaction is waiting for confirmation in the mempool. Treat funds as swept only once it confirms.'
                : "This vault's funding outpoint has been spent on Bitcoin L1. Inspect the transaction in Activity or on the Exit screen to verify where the funds went."}
            {spentBy?.txid && (
              <span style={{ display: 'block', marginTop: 6, fontFamily: 'var(--font-mono)', fontSize: 12, overflowWrap: 'anywhere', wordBreak: 'break-all' }}>
                {sovereignSweep || pendingSweep ? 'Exit transaction: ' : 'Spending transaction: '}
                <L1Txid txid={spentBy.txid} />
              </span>
            )}
          </div>
        );
      })()}

      <BalanceHero
        onSend={onSend}
        onReceive={onReceive}
        onSentinel={() => onOpen?.('sentinel')}
      />

      {showL1Banner && (
        <div className="rc-card l1-banner" role="status" aria-label="Confirmed funds on Bitcoin L1">
          <div className="rc-card-head">
            <h3>{vaultReady ? 'More funds on Bitcoin L1' : 'Funds found on Bitcoin L1'}</h3>
          </div>
          <p className="rc-card-sub">
            {balanceHidden ? HIDDEN_AMOUNT : formatSats(l1Sats)} confirmed at your L1 settlement address. It is not in your vault yet,
            so it is not spendable as VTXOs.
          </p>
          <p className="rc-card-sub">
            Ripcord moves {balanceHidden ? HIDDEN_AMOUNT : formatSats(DEFAULT_VAULT_DEPOSIT_SATS)} at a time, that is the vault&apos;s
            standard deposit size, and each deposit is its own vault round. The only cost is the
            small Bitcoin network fee on the deposit transaction. The rest stays at your L1 address
            as change and can be moved later, {balanceHidden ? HIDDEN_AMOUNT : formatSats(DEFAULT_VAULT_DEPOSIT_SATS)} at a time.
          </p>
          {moveFlowLabel && <p className="flow-note" role="status">{moveFlowLabel}</p>}
          {moveError && <p className="inline-error" role="alert">{moveError}</p>}
          {vaultReady ? (
            <>
              <button type="button" className="test-pull" onClick={() => onOpen?.('vault')}>
                Move more into the vault →
              </button>
              <p className="form-help">
                Opens the Vault screen, where you start a new deposit round for the
                next {balanceHidden ? HIDDEN_AMOUNT : formatSats(DEFAULT_VAULT_DEPOSIT_SATS)}.
              </p>
            </>
          ) : (
            <>
              <button type="button" className="test-pull" disabled={moveBusy} onClick={() => void moveIntoVault()}>
                {moveBusy ? 'Moving…' : 'Move into vault'}
              </button>
              <p className="form-help">
                Moves {balanceHidden ? HIDDEN_AMOUNT : formatSats(DEFAULT_VAULT_DEPOSIT_SATS)} into the vault; the rest stays at your L1
                address as change.
              </p>
            </>
          )}
        </div>
      )}

      <div className="rc-pilltabs" role="tablist" aria-label="Home sections">
        {([['vtxos', 'VTXOs'], ['activity', 'Activity'], ['exit', 'Exit readiness']] as Array<[HomeTab, string]>).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`rc-pilltab ${tab === id ? 'active' : ''}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'vtxos' && (
        <div className="rc-card" aria-label="VTXOs">
          <div className="rc-card-head">
            <h3>Your VTXOs</h3>
            <span>{liveCount} live</span>
          </div>
          {exited && (
            <p className="flow-note" role="status">
              Vault exited to Bitcoin L1. These VTXOs are void: their backing was swept to your
              L1 settlement address, so they are not spendable. The rows stay as public history.
            </p>
          )}
          {vtxos.length === 0 ? (
            <p className="rc-card-sub">No spendable VTXOs yet. Fund your wallet and your first VTXO is minted.</p>
          ) : (
            vtxos.map(v => (
              <div key={v.id} className="rc-vtxo-row">
                <span className="rc-row-icon" aria-hidden="true">₿</span>
                <div>
                  <strong>{balanceHidden ? HIDDEN_AMOUNT : formatSats(v.amountSats)}</strong>
                  <small>{truncate(v.id, 10, 6)} · {exited ? 'Void after exit' : v.locked ? 'Locked' : 'Spendable'}</small>
                </div>
                <span className="rc-badges">
                  {exited ? (
                    <span className="rc-badge-warn">Void</span>
                  ) : v.locked ? (
                    <span className="rc-badge-warn">Locked</span>
                  ) : (
                    <span className="rc-badge-rip">Spendable</span>
                  )}
                </span>
              </div>
            )))
          }
          <button type="button" className="rc-linkrow" onClick={() => onOpen?.('vtxos')}>
            Manage VTXOs <span aria-hidden="true">→</span>
          </button>
        </div>
      )}

      {tab === 'activity' && (
        <div className="rc-card" aria-label="Recent activity">
          <div className="rc-card-head">
            <h3>Recent activity</h3>
            <span>{activity.length + receipts.length} items</span>
          </div>
          {recentItems.length === 0 ? (
            <p className="rc-card-sub">Nothing yet. Sends, receives and deposits will show up here.</p>
          ) : (
            recentItems.map((item, i) => (
              <ActivityRow
                key={`${'txHash' in item ? item.txHash : 'id' in item ? item.id : i}`}
                item={item}
                ownerKeys={ownerKeys}
                onProof={setSelectedReceipt}
              />
            )))
          }
          <button type="button" className="rc-linkrow" onClick={() => onActivity?.()}>
            See all activity <span aria-hidden="true">→</span>
          </button>
        </div>
      )}

      {tab === 'exit' && (
        <div aria-label="Exit readiness" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <ExitRing />
          <div className="rc-card" aria-label="Exit certificate">
            <button type="button" className="rc-linkrow" onClick={() => onOpen?.('certificate')}>
              Exit Readiness Certificate <span aria-hidden="true">→</span>
            </button>
          </div>
        </div>
      )}

      {/* The old "More screens" card lived here, but its contents now live
          on the Settings tab, so the card is gone entirely: no duplicate
          link to Vault, Sentinel, Live status, Spend conscience, Faucet
          or Docs on home. The last card above ends the home column. */}
      <ProofSheet receipt={selectedReceipt} onClose={() => setSelectedReceipt(null)} />
    </div>
  );
}
