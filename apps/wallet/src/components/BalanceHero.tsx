import { useEffect, useRef, useState } from 'react';
import { useBalance } from '../hooks/useBalance';
import { useWallet } from '../context/WalletContext';
import { formatSats, Icon } from './ui';
import { HIDDEN_AMOUNT, useBalanceHidden } from '../lib/balancePrivacy';
import { Skeleton } from './Skeleton';
import { satsToBtcString } from '@ripcord/core/units';
import {
  formatLastChecked,
  loadCachedHomeBalance,
  saveCachedHomeBalance,
  type CachedHomeBalance,
} from '../lib/home-balance-cache';

export interface BalanceHeroProps {
  onSend?: () => void;
  onReceive?: () => void;
  onFund?: () => void;
  onSentinel?: () => void;
}

/**
 * Mockup hero: centred total vault balance, 48px Inter amount, three
 * circular actions (Send, Receive, Fund) only. Exit, Proofs and Activity
 * are already in the bottom nav and the home pill tabs, so they are
 * not repeated here. A Sentinel chip carries the real L1 reserve
 * cross-check state. No fiat figure is shown: the wallet has no price
 * feed, so no price is invented.
 */
export function BalanceHero({ onSend, onReceive, onFund, onSentinel }: BalanceHeroProps = {}) {
  const balance = useBalance();
  const { bootState, refresh, lastRefreshedAt, vtxoSnapshotLoaded, balanceCrossCheck, l1BalanceSats, identity, network } = useWallet();
  const [refreshing, setRefreshing] = useState(false);
  const [waitExpired, setWaitExpired] = useState(false);
  // Last known home balances, shown immediately on unlock while the
  // fresh sync runs. Display-only: never feeds any decision.
  const [cachedHome, setCachedHome] = useState<CachedHomeBalance | null>(null);
  const [cachedHomeAddress, setCachedHomeAddress] = useState<string | null>(null);
  const lastSavedHomeRef = useRef<string | null>(null);
  // Load this wallet's cached snapshot on identity change; a previous
  // wallet's figures must never render on the new wallet's home.
  useEffect(() => {
    setCachedHome(identity?.l1Address ? loadCachedHomeBalance(identity.l1Address, network) : null);
    setCachedHomeAddress(identity?.l1Address ?? null);
  }, [identity?.l1Address, network]);
  // Save the live snapshot whenever it is fully known (VTXO snapshot
  // loaded and the L1 scan returned). Partial figures are never saved,
  // and identical snapshots are not written twice.
  useEffect(() => {
    if (!identity?.l1Address) return;
    if (!vtxoSnapshotLoaded || l1BalanceSats === null) return;
    const snapshot = {
      onChainSats: balance.onChainSats,
      receivedSats: balance.receivedSats,
      offChainSats: balance.offChainSats,
      l1Sats: balance.exited ? 0n : l1BalanceSats,
      exited: balance.exited,
    };
    const key = `${snapshot.onChainSats}/${snapshot.receivedSats}/${snapshot.offChainSats}/${snapshot.l1Sats}/${snapshot.exited}`;
    if (lastSavedHomeRef.current === key) return;
    lastSavedHomeRef.current = key;
    saveCachedHomeBalance(identity.l1Address, network, snapshot);
  }, [identity?.l1Address, network, vtxoSnapshotLoaded, l1BalanceSats, balance]);
  // Eye toggle: hides every money amount on the home screen behind
  // •••••• until tapped again. The choice persists in localStorage.
  const [balanceHidden, setBalanceHidden] = useBalanceHidden();
  useEffect(() => {
    if (vtxoSnapshotLoaded && balanceCrossCheck) return;
    const timer = window.setTimeout(() => setWaitExpired(true), 8000);
    return () => window.clearTimeout(timer);
  }, [vtxoSnapshotLoaded, balanceCrossCheck]);
  // Only a cached snapshot belonging to the wallet on screen may render:
  // state from a previous wallet can survive one render after a switch.
  const cachedShown = cachedHome && cachedHomeAddress === identity?.l1Address ? cachedHome : null;
  const firstLoad = !vtxoSnapshotLoaded && !waitExpired && !cachedShown;
  const snapshotStale = !vtxoSnapshotLoaded && waitExpired;
  const updatedAt = lastRefreshedAt ? new Date(lastRefreshedAt).toLocaleTimeString() : null;
  const runRefresh = () => {
    setRefreshing(true);
    void Promise.resolve(refresh()).finally(() => setRefreshing(false));
  };

  // Which figures the hero shows. The live figures are known only when
  // both legs have landed (VTXO snapshot and the L1 scan). Until then the
  // cached snapshot, as a whole, is what shows; the legs are never mixed
  // across times. With no cache either, the live (possibly still zero)
  // figures show, exactly as today.
  //
  // Balance bug 2026-11-30: confirmed funds at the L1 settlement address
  // were scanned (l1BalanceSats) but never counted here unless the vault had
  // exited, so a funded wallet showed 0.00000000 BTC and "Nothing here yet"
  // while 500,000 sats sat confirmed onchain (tx
  // 5e731196fc1a93a1509048accdcbb960daa530b57f3324b1aecfbd7106addd93).
  // Hero double-count, verified live 2026-11-30 on Regtest (fresh wallet,
  // faucet 50,000,000 sats, 10,000 moved in): the hero then read
  // 0.50009717 BTC, 9,999 spendable + 10,000 in vault + 49,989,718 on L1
  // = 50,009,717 sats, but the true total was 49,999,718 (faucet minus
  // 282 deposit fee). The excess was exactly the VTXO amount: the notes
  // are minted FROM the funding UTXO, so adding spendable notes to the
  // funding counts the same sats twice. The total is therefore the
  // funding UTXO (the backing) plus received notes (backed by the
  // sender's vault, not ours) plus unmoved L1. The funding is shown
  // below as backing, not as a second balance, and the spendable notes
  // are a view of that backing, not an addition to it.
  const liveKnown = vtxoSnapshotLoaded && l1BalanceSats !== null;
  const l1Live = l1BalanceSats ?? 0n;
  const display = liveKnown
    ? {
        total: balance.exited ? l1Live : balance.onChainSats + balance.receivedSats + l1Live,
        spendable: balance.offChainSats,
        backing: balance.onChainSats,
        onL1: balance.exited ? 0n : l1Live,
        exited: balance.exited,
      }
    : cachedShown
      ? {
          total: cachedShown.exited
            ? cachedShown.l1Sats
            : cachedShown.onChainSats + cachedShown.receivedSats + cachedShown.l1Sats,
          spendable: cachedShown.offChainSats,
          backing: cachedShown.onChainSats,
          onL1: cachedShown.exited ? 0n : cachedShown.l1Sats,
          exited: cachedShown.exited,
        }
      : {
          total: balance.onChainSats + balance.receivedSats + (balance.exited ? 0n : l1Live),
          spendable: balance.offChainSats,
          backing: balance.onChainSats,
          onL1: balance.exited ? 0n : l1Live,
          exited: balance.exited,
        };
  const showingCached = !liveKnown && cachedShown !== null;
  const totalSats = display.total;
  // The L1 scan is slow (a full scantxoutset) and lands after the VTXO
  // snapshot: until it returns, a zero total is "not checked yet", never
  // proof of no funds. Only a completed scan returning 0 earns the
  // "Nothing here yet" line.
  const l1ScanPending = !balance.exited && l1BalanceSats === null;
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
        <button
          type="button"
          className="rc-eye-toggle"
          onClick={() => setBalanceHidden(!balanceHidden)}
          aria-pressed={balanceHidden}
          aria-label={balanceHidden ? 'Show balances' : 'Hide balances'}
          title={balanceHidden ? 'Show balances' : 'Hide balances'}
        >
          {balanceHidden ? (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-6.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><line x1="1" y1="1" x2="23" y2="23" /></svg>
          ) : (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg>
          )}
        </button>
      </p>
      {firstLoad ? (
        <Skeleton width="58%" height={48} radius={8} />
      ) : (
        <div className="rc-hero-amount">{balanceHidden ? HIDDEN_AMOUNT : satsToBtcString(totalSats)} <span className="rc-unit">BTC</span></div>
      )}
      {display.exited ? (
        <div className="rc-hero-fiat">
          <span>Your exit settled. Funds are at your L1 address.</span>
        </div>
      ) : (
        <dl className="rc-hero-breakdown">
          <div className="rc-hero-row">
            <dt>Spendable</dt>
            <dd>{balanceHidden ? HIDDEN_AMOUNT : formatSats(display.spendable)}</dd>
          </div>
          <div className="rc-hero-row">
            <dt>Backing in vault</dt>
            <dd>{balanceHidden ? HIDDEN_AMOUNT : formatSats(display.backing)}</dd>
          </div>
          <div className="rc-hero-row">
            <dt>On L1</dt>
            <dd>{balanceHidden ? HIDDEN_AMOUNT : formatSats(display.onL1)}</dd>
          </div>
        </dl>
      )}
      {!display.exited && display.backing > 0n && display.spendable > 0n && (
        <p className="rc-hero-sub" role="note">
          Spendable notes are backed by the vault funding, so they are counted once, as part of the vault total.
        </p>
      )}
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
      {totalSats === 0n && !firstLoad && l1ScanPending && (
        <p className="rc-hero-sub" role="status">Checking Bitcoin L1 for deposits…</p>
      )}
      {totalSats === 0n && !firstLoad && !l1ScanPending && (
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
        {onFund && (
          <button type="button" className="rc-action rc-action-lime" onClick={onFund}>
            <span className="rc-action-circle"><Icon name="fund" /></span>
            Fund
          </button>
        )}
      </div>

      <button type="button" className="rc-hero-sub" style={{ border: 0, background: 'transparent', cursor: 'pointer', font: 'inherit' }} onClick={runRefresh} disabled={refreshing || bootState === 'checking'}>
        {showingCached && cachedShown ? `Last checked ${formatLastChecked(cachedShown.checkedAt)}` : updatedAt ? `Updated ${updatedAt}` : 'Not checked yet'} · {refreshing ? 'Refreshing…' : 'Tap to refresh'}
      </button>
    </section>
  );
}
