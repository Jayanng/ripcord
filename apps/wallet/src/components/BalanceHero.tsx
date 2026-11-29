import { useEffect, useState } from 'react';
import { useBalance } from '../hooks/useBalance';
import { useWallet } from '../context/WalletContext';
import { formatSats, Icon } from './ui';
import { Skeleton } from './Skeleton';
import { satsToBtcString } from '@ripcord/core/units';

export interface BalanceHeroProps {
  onSend?: () => void;
  onReceive?: () => void;
  onRipcord?: () => void;
  onProofs?: () => void;
  onActivity?: () => void;
  onSentinel?: () => void;
}

/**
 * Mockup hero: centred total vault balance, 48px Inter amount, five
 * circular actions (Send, Receive, Exit, Proofs, Activity), and a
 * Sentinel chip carrying the real L1 reserve cross-check state.
 * No fiat figure is shown: the wallet has no price feed, so no price
 * is invented.
 */
export function BalanceHero({ onSend, onReceive, onRipcord, onProofs, onActivity, onSentinel }: BalanceHeroProps = {}) {
  const balance = useBalance();
  const { bootState, refresh, lastRefreshedAt, vtxoSnapshotLoaded, balanceCrossCheck, l1BalanceSats } = useWallet();
  const [refreshing, setRefreshing] = useState(false);
  const [waitExpired, setWaitExpired] = useState(false);
  useEffect(() => {
    if (vtxoSnapshotLoaded && balanceCrossCheck) return;
    const timer = window.setTimeout(() => setWaitExpired(true), 8000);
    return () => window.clearTimeout(timer);
  }, [vtxoSnapshotLoaded, balanceCrossCheck]);
  const firstLoad = !vtxoSnapshotLoaded && !waitExpired;
  const snapshotStale = !vtxoSnapshotLoaded && waitExpired;
  const updatedAt = lastRefreshedAt ? new Date(lastRefreshedAt).toLocaleTimeString() : null;
  const runRefresh = () => {
    setRefreshing(true);
    void Promise.resolve(refresh()).finally(() => setRefreshing(false));
  };

  const totalSats = balance.exited && l1BalanceSats !== null
    ? l1BalanceSats
    : balance.offChainSats + balance.onChainSats;
  const sentinelLabel = balance.exited
    ? 'Vault exited to L1'
    : balanceCrossCheck
      ? balanceCrossCheck.chainReachable
        ? balanceCrossCheck.matches === true
          ? 'Reserves verified'
          : balanceCrossCheck.matches === false
            ? 'Reserves mismatch'
            : 'Reserves indeterminate'
        : 'Chain unreachable'
      : waitExpired
        ? 'Reserve check unavailable'
        : 'Checking reserves';

  return (
    <section className="rc-hero" aria-labelledby="balance-title">
      <p className="rc-hero-label" id="balance-title">
        Total vault balance
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg>
      </p>
      {firstLoad ? (
        <Skeleton width="58%" height={48} radius={8} />
      ) : (
        <div className="rc-hero-amount">{satsToBtcString(totalSats)} <span className="rc-unit">BTC</span></div>
      )}
      <div className="rc-hero-fiat">
        <span>
          {balance.exited
            ? 'Your exit settled. Funds are at your L1 address.'
            : `${formatSats(balance.offChainSats)} spendable · ${formatSats(balance.onChainSats)} in vault`}
        </span>
      </div>
      <div>
        <button type="button" className="rc-sentinel-chip" onClick={() => onSentinel?.()} aria-label={`Sentinel vault health: ${sentinelLabel}. Open Sentinel health.`}>
          <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
            <circle cx="15" cy="15" r="13" fill="none" stroke="#E4E6E8" strokeWidth="3" />
            <circle cx="15" cy="15" r="13" fill="none" stroke="#B9F302" strokeWidth="3" strokeLinecap="round" strokeDasharray="61.3 81.7" transform="rotate(-90 15 15)" />
            <path d="M15 8.5 10 10.5v4c0 3.4 2.1 5.8 5 7 2.9-1.2 5-3.6 5-7v-4l-5-2Z" fill="#FA4B00" />
          </svg>
          Sentinel · {sentinelLabel}
        </button>
      </div>
      {snapshotStale && (
        <p className="rc-hero-sub" role="status">Amounts shown are from your last known state and may be out of date.</p>
      )}
      {totalSats === 0n && !firstLoad && (
        <p className="rc-hero-sub">Nothing here yet. Fund your wallet to get started.</p>
      )}

      <div className="rc-actions">
        {onSend && (
          <button type="button" className="rc-action rc-action-primary" onClick={onSend}>
            <span className="rc-action-circle"><Icon name="send" /></span>
            Send
          </button>
        )}
        {onReceive && (
          <button type="button" className="rc-action" onClick={onReceive}>
            <span className="rc-action-circle"><Icon name="receive" /></span>
            Receive
          </button>
        )}
        {onRipcord && (
          <button type="button" className="rc-action rc-action-soft" onClick={onRipcord}>
            <span className="rc-action-circle"><Icon name="ripcord" /></span>
            Exit
          </button>
        )}
        {onProofs && (
          <button type="button" className="rc-action" onClick={onProofs}>
            <span className="rc-action-circle"><Icon name="proofs" /></span>
            Proofs
          </button>
        )}
        {onActivity && (
          <button type="button" className="rc-action" onClick={onActivity}>
            <span className="rc-action-circle"><Icon name="activity" /></span>
            Activity
          </button>
        )}
      </div>

      <button type="button" className="rc-hero-sub" style={{ border: 0, background: 'transparent', cursor: 'pointer', font: 'inherit' }} onClick={runRefresh} disabled={refreshing || bootState === 'checking'}>
        {updatedAt ? `Updated ${updatedAt}` : 'Not checked yet'} · {refreshing ? 'Refreshing…' : 'Tap to refresh'}
      </button>
    </section>
  );
}
