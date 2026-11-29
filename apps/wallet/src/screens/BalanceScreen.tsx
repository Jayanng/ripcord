import { useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { SentinelAlertBanner } from '../components/WatchtowerPanel';
import { L1Txid, formatSats, truncate } from '../components/ui';
import { BalanceHero } from '../components/BalanceHero';
import { ExitRing } from '../components/ExitRing';
import { ActivityRow, type ActivityItem } from '../components/ActivityRow';
import { ProofSheet } from '../components/ProofSheet';
import type { PaymentReceipt } from '@ripcord/core/types';
import type { ExtraScreen } from './AllScreens';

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
  const { identity, exitReadiness, liveVtxos, activity, receipts } = useWallet();
  const [tab, setTab] = useState<HomeTab>('vtxos');
  const [selectedReceipt, setSelectedReceipt] = useState<PaymentReceipt | null>(null);

  const ownerKeys = identity
    ? [identity.xOnly.toLowerCase(), identity.userKeyDescriptor.publicKey.toLowerCase()]
    : [];
  const recentItems: ActivityItem[] = [...activity, ...receipts].slice(0, 3);
  const vtxos = liveVtxos.filter(v => !v.spent).slice(0, 3);

  return (
    <div>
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
            <span>{liveVtxos.filter(v => !v.spent).length} live</span>
          </div>
          {vtxos.length === 0 ? (
            <p className="rc-card-sub">No spendable VTXOs yet. Fund your wallet and your first VTXO is minted.</p>
          ) : (
            vtxos.map(v => (
              <div key={v.id} className="rc-vtxo-row">
                <span className="rc-row-icon" aria-hidden="true">₿</span>
                <div>
                  <strong>{formatSats(v.amountSats)}</strong>
                  <small>{truncate(v.id, 10, 6)} · {v.locked ? 'Locked' : 'Spendable'}</small>
                </div>
                <span className="rc-badges">
                  {v.locked ? (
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
        <div aria-label="Exit readiness">
          <ExitRing />
          <div className="rc-card" style={{ marginTop: 12 }} aria-label="Exit certificate">
            <button type="button" className="rc-linkrow" onClick={() => onOpen?.('certificate')}>
              Exit Readiness Certificate <span aria-hidden="true">→</span>
            </button>
          </div>
        </div>
      )}

      {/* One screen per purpose (2026-11-29 fit fix): the old home
          stacked the hero, actions, tabs, self-healing, five more-screen
          links and a Review card into one long scroll. The bottom three
          cards live on the More screen now, behind one link row. */}
      <div className="rc-card" aria-label="More screens">
        <button type="button" className="rc-linkrow" onClick={() => onOpen?.('more')}>
          More: self-healing, vault, Sentinel, faucet, docs <span aria-hidden="true">→</span>
        </button>
      </div>

      <ProofSheet receipt={selectedReceipt} onClose={() => setSelectedReceipt(null)} />
    </div>
  );
}
