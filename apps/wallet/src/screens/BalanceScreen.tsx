import { useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { SentinelAlertBanner } from '../components/WatchtowerPanel';
import { L1Txid, formatSats, truncate } from '../components/ui';
import { BalanceHero } from '../components/BalanceHero';
import { ExitRing } from '../components/ExitRing';
import { ExitCertificateCard } from '../components/ExitCertificateCard';
import { ActivityRow, type ActivityItem } from '../components/ActivityRow';
import { ProofSheet } from '../components/ProofSheet';
import type { PaymentReceipt } from '@ripcord/core/types';
import type { ExtraScreen } from './AllScreens';

type HomeTab = 'vtxos' | 'activity' | 'exit';

/**
 * Mockup home: hero, five actions, pill tabs (VTXOs / Activity /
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
  const { identity, exitReadiness, liveVtxos, activity, receipts, refresh } = useWallet();
  const [tab, setTab] = useState<HomeTab>('vtxos');
  const [selectedReceipt, setSelectedReceipt] = useState<PaymentReceipt | null>(null);
  const [checking, setChecking] = useState(false);

  const ownerKeys = identity
    ? [identity.xOnly.toLowerCase(), identity.userKeyDescriptor.publicKey.toLowerCase()]
    : [];
  const recentItems: ActivityItem[] = [...activity, ...receipts].slice(0, 4);
  const vtxos = liveVtxos.filter(v => !v.spent).slice(0, 5);

  const runHealthCheck = () => {
    setChecking(true);
    void Promise.resolve(refresh()).finally(() => setChecking(false));
  };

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
        onRipcord={onExit}
        onProofs={onProofs}
        onActivity={onActivity}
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
          <div style={{ height: 12 }} />
          <ExitCertificateCard />
        </div>
      )}

      <div className="rc-card flat" aria-label="Self-healing">
        <div className="rc-card-head">
          <h3>Self-healing</h3>
          <span className="live-dot"><i aria-hidden="true" />Live</span>
        </div>
        <p className="rc-card-sub">
          Ripcord checks its own state on every launch and repairs stale
          caches and stuck sessions, so a bad deploy never strands your
          wallet.
        </p>
        <button type="button" className="rc-btn-secondary" onClick={runHealthCheck} disabled={checking}>
          {checking ? 'Checking…' : 'Check now'}
        </button>
      </div>

      <div className="rc-card" aria-label="More screens">
        <button type="button" className="rc-linkrow" onClick={() => onOpen?.('vault')}>
          Vault status <span aria-hidden="true">→</span>
        </button>
        <button type="button" className="rc-linkrow" onClick={() => onOpen?.('sentinel')}>
          Sentinel health <span aria-hidden="true">→</span>
        </button>
        <button type="button" className="rc-linkrow" onClick={() => onOpen?.('conscience')}>
          Spend conscience <span aria-hidden="true">→</span>
        </button>
        <button type="button" className="rc-linkrow" onClick={() => onOpen?.('faucet')}>
          Faucet <span aria-hidden="true">→</span>
        </button>
        <button type="button" className="rc-linkrow" onClick={() => onOpen?.('docs')}>
          Docs <span aria-hidden="true">→</span>
        </button>
      </div>

      <div className="rc-card" aria-label="Review all screens">
        <div className="rc-card-head">
          <h3>Review all screens</h3>
        </div>
        <p className="rc-card-sub">
          Every Ripcord screen in one place: wallet, send, receive, exit,
          proofs, activity, vault, VTXOs, Sentinel, conscience, faucet,
          search and docs.
        </p>
        <button type="button" className="rc-btn-primary" onClick={() => onOpen?.('screens')}>
          Review all screens
        </button>
      </div>

      <ProofSheet receipt={selectedReceipt} onClose={() => setSelectedReceipt(null)} />
    </div>
  );
}
