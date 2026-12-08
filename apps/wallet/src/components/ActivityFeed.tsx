import { useState } from 'react';
import { getActiveNetwork, networkLabel } from '../lib/network-state';
import { readExitRecord } from '../lib/exitRecord';
import { readL1SendRecords } from '../lib/l1-send-record';
import { loadSpendLog } from '../lib/conscience';
import { vaultRecordKey } from '../context/WalletContext';
import type { PaymentReceipt } from '@ripcord/core/types';
import { useActivity } from '../hooks/useActivity';
import { alignSpentVtxoTimes, buildCreditedVtxoRows, dedupeActivityByHash, shouldShowResumeDepositRow } from '@ripcord/core/lifecycle';
import { DEFAULT_VAULT_DEPOSIT_SATS } from '@ripcord/core/deposit';
import { ActivityRow, type ActivityItem, type VaultDepositActivity, type FaucetActivity, type VtxoSpentActivity, type VtxoCreditedActivity, type ExitActivity, type L1SendActivity, type ConscienceActivity } from './ActivityRow';
import { ProofSheet } from './ProofSheet';
import { deriveVtxoProvenance } from '../lib/provenance';
import { verificationBadgeByTxHash, verificationBadgeByVtxoId, type VerificationBadge } from '../lib/verification';
import { activitiesToCsv, activitiesToJson, downloadText, toExportable } from '../lib/activityExport';
import { readSavedDepositTxid } from '../lib/depositResume';
import { Skeleton } from './Skeleton';
import { explorerBase } from './ui';

type ActivityFilter = 'all' | 'onchain' | 'offchain' | 'exit';

/** Bucket an item for the filter tabs (Phase 8, #15; mockup buckets
 * 2026-11-30: All, On-chain, Off-chain, Exit. Blocks are on-chain
 * events, so they sit under On-chain instead of having their own tab. */
function bucketOf(item: ActivityItem): Exclude<ActivityFilter, 'all'> {
  if (!('kind' in item)) return 'offchain'; // payment receipt
  if (item.kind === 'tx:exit') return 'exit';
  if (item.kind === 'block:new') return 'onchain';
  if (item.kind === 'tx:deposit' || item.kind === 'tx:faucet' || item.kind === 'tx:l1-send') return 'onchain';
  if ((item.kind === 'tx:pending' || item.kind === 'tx:committed') && 'type' in item) {
    return item.type === 'transfer' ? 'offchain' : 'onchain';
  }
  if (item.kind === 'vault:breach') return 'onchain';
  return 'offchain'; // vtxo:spent, vtxo:credited and tx:conscience are off-chain money movement
}

/** Wall-clock timestamp where the item carries one; receipts carry none. */
function timestampOf(item: ActivityItem): number | null {
  if ('receivedAt' in item && typeof item.receivedAt === 'number') return item.receivedAt;
  if ('createdAt' in item && typeof item.createdAt === 'number') return item.createdAt;
  return null;
}

function dayLabelOf(item: ActivityItem): string {
  const ts = timestampOf(item);
  return ts
    ? new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
    : 'Undated';
}

export function ActivityFeed() {
  const { activity, receipts, indexerStatus, identity, activeVault, liveVtxos, spentVtxos, vtxoSnapshotLoaded, verifications, vaults } = useActivity();
  const [selected, setSelected] = useState<PaymentReceipt | null>(null);
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const [search, setSearch] = useState('');

  const receiptByHash = new Map(receipts.map(receipt => [receipt.txHash.toLowerCase(), receipt]));

  // Synthesize on-chain activity entries for L1 deposit and faucet testnet funding
  const onChainItems: (VaultDepositActivity | FaucetActivity | ExitActivity | L1SendActivity | ConscienceActivity)[] = [];

  if (activeVault?.funding?.txid) {
    onChainItems.push({
      kind: 'tx:deposit',
      txHash: activeVault.funding.txid,
      amountSats: activeVault.funding.valueSats,
      vout: activeVault.funding.vout,
      vaultAddress: activeVault.address,
      committed: true,
      createdAt: activeVault.createdAt ?? Date.now(),
    });
  }

  if (activeVault) {
    const savedDeposit = readSavedDepositTxid(activeVault);
    // The resume row exists only to keep a pre-registration deposit visible.
    // Once the real funding txid is known it is a phantom second deposit
    // (activity fix 2026-10-03); the rule lives in shouldShowResumeDepositRow.
    if (savedDeposit && shouldShowResumeDepositRow(savedDeposit, activeVault.funding?.txid)) {
      onChainItems.push({
        kind: 'tx:deposit',
        txHash: savedDeposit,
        amountSats: DEFAULT_VAULT_DEPOSIT_SATS,
        vout: 0,
        vaultAddress: activeVault.address,
        committed: false,
        createdAt: Date.now(),
      });
    }
  }

  // Exit visibility: the exit record (written at broadcast time or derived
  // from the chain) makes 'Exited to Bitcoin L1' show in Activity across
  // reloads, including exits that predate any local record.
  if (activeVault) {
    const exitRecord = readExitRecord(vaultRecordKey(activeVault));
    if (exitRecord) {
      onChainItems.push({
        kind: 'tx:exit',
        txHash: exitRecord.txid,
        amountSats: BigInt(exitRecord.amountSats),
        vaultAddress: activeVault.address,
        destination: identity?.l1Address ?? '',
        committed: true,
        createdAt: exitRecord.createdAt,
      });
    }
  }

  // L1 sends (fix 1, 2026-12-08): journaled in localStorage at broadcast
  // time, read back here per wallet. Each send is its own row, newest
  // first by createdAt; the feed's txHash dedupe keeps a retry from
  // rendering twice.
  if (identity) {
    for (const record of readL1SendRecords(identity.l1Address, getActiveNetwork())) {
      onChainItems.push({
        kind: 'tx:l1-send',
        txHash: record.txid,
        amountSats: BigInt(record.amountSats),
        feeSats: BigInt(record.feeSats),
        feeExact: record.feeExact,
        recipient: record.recipient,
        createdAt: record.createdAt,
      });
    }
  }

  // Spend Conscience outcomes land in Activity when rules flagged a send the
  // user then chose to make (the plan's "outcomes logged to activity notes").
  for (const entry of loadSpendLog()) {
    if (entry.rulesRun > 0 && !entry.allPassed) {
      onChainItems.push({
        kind: 'tx:conscience',
        amountSats: BigInt(entry.amountSats),
        recipient: entry.recipient,
        createdAt: entry.at,
      });
    }
  }

  if (identity) {
    const savedFaucet = localStorage.getItem(`ripcord:faucet:${identity.l1Address}`);
    if (savedFaucet && /^[0-9a-f]{64}$/i.test(savedFaucet)) {
      onChainItems.push({
        kind: 'tx:faucet',
        txHash: savedFaucet,
        // P0 UX 2026-11-30: this was hardcoded to 50,000,000 sats, the
        // regtest claim, on both networks. Signet claims are 0.005 BTC.
        // The amount now derives from the active network, like the
        // faucet modal's summary card.
        amountSats: getActiveNetwork() === 'signet' ? 500_000n : 50_000_000n,
        address: identity.l1Address,
        committed: true,
        createdAt: (activeVault?.createdAt ?? Date.now()) - 1000,
      });
    }
  }

  const knownTxHashes = new Set(activity.flatMap(item => 'txHash' in item ? [item.txHash.toLowerCase()] : []));
  const dedupedReceipts = receipts.filter(receipt => !knownTxHashes.has(receipt.txHash.toLowerCase()));
  for (const r of dedupedReceipts) knownTxHashes.add(r.txHash.toLowerCase());
  const dedupedOnChain = onChainItems.filter(item => !('txHash' in item) || !knownTxHashes.has(item.txHash.toLowerCase()));

  const spentItems: VtxoSpentActivity[] = (spentVtxos ?? []).map(v => ({
    kind: 'vtxo:spent',
    id: v.id,
    amountSats: v.amountSats,
    height: v.height,
    owner: v.owner,
  }));

  const ownerKeys = identity ? [identity.xOnly.toLowerCase(), identity.userKeyDescriptor.publicKey.toLowerCase()] : [];

  // Restored-wallet credits (polish 2026-10-16): the daemon keeps no tx index
  // by address, so credits that predate this device's receipts are journaled
  // as neutral per-VTXO rows, suppressed wherever the live pipeline already
  // journaled the same (height, amount) credit.
  const creditedItems: VtxoCreditedActivity[] = buildCreditedVtxoRows(
    [...(liveVtxos ?? []), ...(spentVtxos ?? [])],
    [...activity, ...dedupedReceipts, ...dedupedOnChain],
    ownerKeys,
  ) as VtxoCreditedActivity[];

  // Fix 2: the verification badge marks a live received VTXO wherever it
  // is listed. A receipt row shows it only when the VTXO it delivered is
  // still live and received; a credited row shows it for its live received
  // VTXO. Anything else (self-payments, deposits, spent notes) shows none.
  const allVtxosForProvenance = [...(liveVtxos ?? []), ...(spentVtxos ?? [])];
  const verificationBadgeForItem = (item: ActivityItem): VerificationBadge | undefined => {
    if ('epoch' in item && 'txHash' in item) {
      const toSelf = item.fromXOnly === item.toXOnly
        || ownerKeys.some(key => key.toLowerCase() === item.toXOnly.toLowerCase());
      if (toSelf) return undefined;
      // The verification record itself carries the receipt/VTXO association
      // (the tx hash it checked plus the VTXO id it checked). Gate on that
      // record's VTXO being live and received, instead of re-inferring the
      // link from amount and epoch, which collides when two receipts share
      // both (audit fix 2).
      const record = verifications.find(entry => typeof entry?.txHash === 'string' && entry.txHash.toLowerCase() === item.txHash.toLowerCase());
      // A malformed stored record (missing or non-string vtxoId) must never
      // break Activity rendering; it simply carries no badge (re-audit fix).
      if (!record || typeof record.vtxoId !== 'string') return undefined;
      const vtxo = (liveVtxos ?? []).find(v => v.id.toLowerCase() === record.vtxoId.toLowerCase());
      if (!vtxo || vtxo.spent) return undefined;
      const provenance = deriveVtxoProvenance(vtxo, {
        vaults, receipts, allVtxos: allVtxosForProvenance, userXOnly: identity?.xOnly,
      });
      if (provenance.type !== 'received') return undefined;
      return verificationBadgeByTxHash(verifications, item.txHash);
    }
    if ('kind' in item && item.kind === 'vtxo:credited') {
      const vtxo = (liveVtxos ?? []).find(v => v.id === item.id);
      if (!vtxo || vtxo.spent) return undefined;
      const provenance = deriveVtxoProvenance(vtxo, {
        vaults, receipts, allVtxos: allVtxosForProvenance, userXOnly: identity?.xOnly,
      });
      if (provenance.type !== 'received') return undefined;
      return verificationBadgeByVtxoId(verifications, item.id);
    }
    return undefined;
  };

  // One hash, one row; spent VTXOs sort with their own block (activity fixes
  // 2026-10-03): pending rows collapse once committed, and spends stop
  // floating into the Undated bucket.
  const items: ActivityItem[] = dedupeActivityByHash(alignSpentVtxoTimes([
    ...activity,
    ...dedupedReceipts,
    ...dedupedOnChain,
    ...spentItems,
    ...creditedItems,
  ]) as ActivityItem[]);

  // Phase 8 (#15): filter tabs + search over the evidence stream.
  const query = search.trim().toLowerCase();
  const filteredItems = items.filter(item => {
    if (filter !== 'all' && bucketOf(item) !== filter) return false;
    if (!query) return true;
    const exported = toExportable(item);
    return `${exported.kind} ${exported.reference} ${exported.detail} ${exported.amountSats}`.toLowerCase().includes(query);
  }).sort((a, b) => {
    // Read as a timeline: dated entries newest first, undated ledger rows
    // (payments and spent VTXOs carry no wall-clock) grouped at the end.
    const ta = timestampOf(a) ?? 0;
    const tb = timestampOf(b) ?? 0;
    return tb - ta;
  });

  const exportItems = () => filteredItems;
  const exportStem = `ripcord-activity-${new Date().toISOString().slice(0, 10)}`;
  if (!vtxoSnapshotLoaded) {
    return (
      <section id="activity" className="instrument activity-card" aria-busy="true" aria-label="Loading activity">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <Skeleton width={120} height={24} radius={999} />
        </div>
        <div style={{ display: 'grid', gap: '16px', padding: '24px' }}>
          <Skeleton width="100%" height={42} radius={8} />
          <div style={{ display: 'grid', gap: '10px', marginTop: '8px' }}>
            <Skeleton width="100%" height={68} radius={12} />
            <Skeleton width="100%" height={68} radius={12} />
            <Skeleton width="100%" height={68} radius={12} />
          </div>
        </div>
      </section>
    );
  }

  return (
    <section id="activity" className="instrument activity-card">
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: 4 }}>
        <a
          className="explorer-link"
          href={explorerBase()}
          target="_blank"
          rel="noreferrer"
          style={{ fontSize: '11px' }}
        >
          {networkLabel()} Explorer ↗
        </a>
        <span className={`connection ${indexerStatus.state}`}>{indexerStatus.state === 'closed' ? 'Live updates: polling' : `Indexer ${indexerStatus.state}`}</span>
      </div>
      <div className="activity-toolbar" role="search">
        <div className="activity-filter-tabs" role="tablist" aria-label="Activity filter">
          {([['all', 'All'], ['onchain', 'On-chain'], ['offchain', 'Off-chain'], ['exit', 'Exit']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              className={`activity-filter-tab ${filter === id ? 'active' : ''}`}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="activity-search-input"
          placeholder="Search hashes, types, amounts"
          value={search}
          onChange={event => setSearch(event.target.value)}
          aria-label="Search activity"
        />
      </div>
      {filteredItems.length ? (
        <div className="activity-list">
          {filteredItems.map((item, index) => {
            const receipt = 'txHash' in item ? receiptByHash.get(item.txHash.toLowerCase()) : undefined;
            const key = 'epoch' in item
              ? `receipt:${item.txHash.toLowerCase()}`
              : 'kind' in item && item.kind === 'block:new'
              ? `block:${item.height}:${item.receivedAt}`
              : 'kind' in item && (item.kind === 'vtxo:spent' || item.kind === 'vtxo:credited')
              ? `${item.kind === 'vtxo:spent' ? 'spent' : 'credited'}:${item.id}`
              : 'kind' in item && item.kind === 'vault:breach'
              ? `breach:${item.spendTxid}:${item.detectedHeight}`
              : 'kind' in item && 'txHash' in item
              ? `tx:${item.txHash.toLowerCase()}:${item.kind}`
              : `item:${index}`;
            const day = dayLabelOf(item);
            const previousDay = index > 0 ? dayLabelOf(filteredItems[index - 1]) : null;
            return (
              <div key={key} className="activity-day-group">
                {day !== previousDay && (
                  <p className="activity-date-sep" role="separator">
                    {day}
                  </p>
                )}
                <ActivityRow
                  item={item}
                  receipt={receipt}
                  ownerKeys={ownerKeys}
                  onProof={setSelected}
                  verificationBadge={verificationBadgeForItem(item)}
                />
              </div>
            );
          })}
        </div>
      ) : (
        <div className="empty-state">
          <span className="empty-glyph">⌁</span>
          <strong>{items.length ? 'Nothing matches this filter' : 'No activity yet'}</strong>
          <p>
            {items.length
              ? 'Clear the search or switch the filter tab to see the rest of the evidence stream.'
              : 'No activity yet. Your transfers and deposits will appear here.'}
          </p>
        </div>
      )}
      <div className="activity-export-row" style={{ marginTop: 16 }}>
        <button type="button" className="secondary-action-compact" disabled={filteredItems.length === 0} onClick={() => downloadText(`${exportStem}.csv`, activitiesToCsv(exportItems()), 'text/csv')}>Export CSV</button>
        <button type="button" className="secondary-action-compact" disabled={filteredItems.length === 0} onClick={() => downloadText(`${exportStem}.json`, activitiesToJson(exportItems()), 'application/json')}>Export JSON</button>
      </div>
      <ProofSheet receipt={selected} onClose={() => setSelected(null)} />
    </section>
  );
}
