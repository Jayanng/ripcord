import type { IndexerEvent } from '@ripcord/core/indexer';
import { networkLabel } from '../lib/network-state';
import type { PaymentReceipt } from '@ripcord/core/types';
import {
  formatSats,
  truncate,
  explorerTxUrl,
  explorerBlockUrl,
  explorerVtxoUrl,
  L1Txid,
} from './ui';
import { ConfirmationsBadge } from './ConfirmationsBadge';
import { HIDDEN_AMOUNT, useBalanceHidden } from '../lib/balancePrivacy';
import type { VerificationBadge } from '../lib/verification';

const VERIFICATION_BADGE_LABEL: Record<VerificationBadge, string> = {
  verified: 'Verified',
  failed: 'Check failed',
  unverified: 'Unverified',
};

const VERIFICATION_BADGE_CLASS: Record<VerificationBadge, string> = {
  verified: 'chip-verified',
  failed: 'chip-failed',
  unverified: 'chip-unverified',
};

export interface VaultDepositActivity {
  kind: 'tx:deposit';
  txHash: string;
  amountSats: bigint;
  vout: number;
  vaultAddress: string;
  committed: boolean;
  createdAt: number;
}

export interface FaucetActivity {
  kind: 'tx:faucet';
  txHash: string;
  amountSats: bigint;
  address: string;
  committed: boolean;
  createdAt: number;
}

export interface ExitActivity {
  kind: 'tx:exit';
  txHash: string;
  amountSats: bigint;
  vaultAddress: string;
  destination: string;
  committed: boolean;
  createdAt: number;
}

/**
 * An L1 send, journaled in localStorage at broadcast time (see
 * lib/l1-send-record.ts) and synthesized into the feed. It is an L1
 * on-chain event, not a VTXO payment: it carries no epoch and no
 * HAT/RIP proof, so it is not a PaymentReceipt and never renders as
 * one. The explorer link is its evidence.
 */
export interface L1SendActivity {
  kind: 'tx:l1-send';
  txHash: string;
  amountSats: bigint;
  feeSats: bigint;
  feeExact: boolean;
  recipient: string;
  createdAt: number;
}

export interface ConscienceActivity {
  kind: 'tx:conscience';
  amountSats: bigint;
  recipient: string;
  createdAt: number;
}

export interface VtxoSpentActivity {
  kind: 'vtxo:spent';
  id: string;
  amountSats: bigint;
  height?: number;
  owner?: string;
  createdAt?: number;
}

/**
 * Neutral per-VTXO credit row restored from history (the daemon indexes no
 * credit txs by address, so restored wallets journal credits by VTXO id,
 * exactly like vtxo:spent rows). Carries no sender claim and no fake tx hash.
 */
export interface VtxoCreditedActivity {
  kind: 'vtxo:credited';
  id: string;
  amountSats: bigint;
  height?: number;
  owner?: string;
  createdAt?: number;
}

export type ActivityItem = IndexerEvent | PaymentReceipt | VaultDepositActivity | FaucetActivity | VtxoSpentActivity | VtxoCreditedActivity | ExitActivity | L1SendActivity | ConscienceActivity;

export function ActivityRow({
  item,
  receipt,
  ownerKeys,
  onProof,
  verificationBadge,
}: {
  item: ActivityItem;
  receipt?: PaymentReceipt;
  ownerKeys: readonly string[];
  onProof: (receipt: PaymentReceipt) => void;
  /**
   * Fix 2: recipient-verification state for the live received VTXO this
   * row lists. The feed computes it; rows that are not a live received
   * VTXO pass none.
   */
  verificationBadge?: VerificationBadge;
}) {
  // Eye toggle (BalanceHero): when balances are hidden, every money
  // amount on home shows as ••••••. Signed rows show the mask with no
  // sign, so the mask leaks neither the amount nor the direction.
  const [balanceHidden] = useBalanceHidden();
  const showAmount = (value: bigint) => (balanceHidden ? HIDDEN_AMOUNT : formatSats(value));
  const showSignedAmount = (sign: string, value: bigint) =>
    balanceHidden ? HIDDEN_AMOUNT : `${sign}${formatSats(value)}`;
  if ('epoch' in item && 'txHash' in item) {
    // A payment whose recipient is one of our own keys is a self-transfer
    // (a test move or consolidation), not a payment to someone else.
    const toSelf = item.fromXOnly === item.toXOnly
      || ownerKeys.some(key => key.toLowerCase() === item.toXOnly.toLowerCase());
    return (
      <article className="activity-row committed">
        <div>
          <div className="activity-title-group">
            <strong>{showAmount(item.amountSats)}</strong>
            <span className="activity-tag vtxo">{toSelf ? 'Payment to yourself' : 'VTXO Payment'}</span>
            {!toSelf && verificationBadge && (
              <span className={`vtxo-state-chip ${VERIFICATION_BADGE_CLASS[verificationBadge]}`}>
                {VERIFICATION_BADGE_LABEL[verificationBadge]}
              </span>
            )}
          </div>
          <a
            className="tx-link"
            href={explorerTxUrl(item.txHash)}
            target="_blank"
            rel="noreferrer"
            title={`View payment transaction ${item.txHash} on the ${networkLabel()} explorer`}
          >
            {truncate(item.txHash, 14, 10)} ↗
          </a>
        </div>
        <div>
          <span>{toSelf ? `Moved within your own balance · Epoch ${item.epoch}` : `Epoch ${item.epoch} · To: ${truncate(item.toXOnly, 10, 8)}`}</span>
          <div className="activity-actions">
            <a
              className="explorer-btn"
              href={explorerTxUrl(item.txHash)}
              target="_blank"
              rel="noreferrer"
            >
              Explorer ↗
            </a>
            <button
              type="button"
              onClick={() => onProof(item)}
            >
              {item.hat ? 'View proof' : 'Fetch proof'}
            </button>
          </div>
        </div>
      </article>
    );
  }

  if (item.kind === 'tx:deposit') {
    return (
      <article className={`activity-row ${item.committed ? 'committed' : 'pending'}`}>
        <div>
          <div className="activity-title-group">
            <strong>{showAmount(item.amountSats)}</strong>
            <span className="activity-tag l1">L1 Vault Deposit</span>
          </div>
          <L1Txid txid={item.txHash} />
        </div>
        <div>
          <span>{item.committed ? `Confirmed on L1 · outpoint vout ${item.vout}` : 'Broadcasting / Confirming on L1'}</span>
          <ConfirmationsBadge txid={item.txHash} vout={item.vout} />
          <div className="activity-actions">
            <L1Txid txid={item.txHash} className="explorer-btn">
              Copy deposit txid
            </L1Txid>
          </div>
        </div>
      </article>
    );
  }

  if (item.kind === 'tx:conscience') {
    return (
      <article className="activity-row committed">
        <div>
          <div className="activity-title-group">
            <strong>{showAmount(item.amountSats)}</strong>
            <span className="activity-tag" style={{ background: 'rgba(217, 119, 6, 0.14)', color: '#B45309' }}>Conscience flagged</span>
          </div>
          <span className="tx-link">{truncate(item.recipient, 14, 10)}</span>
        </div>
        <div>
          <span>Your rules flagged this send and you sent it after reviewing them.</span>
        </div>
      </article>
    );
  }

  if (item.kind === 'tx:exit') {
    return (
      <article className={`activity-row ${item.committed ? 'committed' : 'pending'}`}>
        <div>
          <div className="activity-title-group">
            <strong>{showAmount(item.amountSats)}</strong>
            <span className="activity-tag l1">L1 Exit</span>
          </div>
          <L1Txid txid={item.txHash} />
        </div>
        <div>
          <span>Exited to Bitcoin L1 · funds at your settlement address</span>
          <ConfirmationsBadge txid={item.txHash} vout={0} />
          <div className="activity-actions">
            <L1Txid txid={item.txHash} className="explorer-btn">
              Copy txid
            </L1Txid>
          </div>
        </div>
      </article>
    );
  }

  if (item.kind === 'tx:l1-send') {
    return (
      <article className="activity-row committed">
        <div>
          <div className="activity-title-group">
            <strong>{showSignedAmount('-', item.amountSats)}</strong>
            <span className="activity-tag l1">L1 Send</span>
          </div>
          <L1Txid txid={item.txHash} />
        </div>
        <div>
          <span>
            Sent on L1 · fee {formatSats(item.feeSats)}
            {item.feeExact ? '' : ' (estimated)'} · To: {truncate(item.recipient, 12, 10)}
          </span>
          <div className="activity-actions">
            <a
              className="explorer-btn"
              href={explorerTxUrl(item.txHash)}
              target="_blank"
              rel="noreferrer"
            >
              Explorer ↗
            </a>
            <L1Txid txid={item.txHash} className="explorer-btn">
              Copy txid
            </L1Txid>
          </div>
        </div>
      </article>
    );
  }

  if (item.kind === 'tx:faucet') {
    return (
      <article className="activity-row committed">
        <div>
          <div className="activity-title-group">
            <strong>{showAmount(item.amountSats)}</strong>
            <span className="activity-tag l1">L1 Faucet</span>
          </div>
          <L1Txid txid={item.txHash} />
        </div>
        <div>
          <span>Faucet settlement to L1 address</span>
          <div className="activity-actions">
            <L1Txid txid={item.txHash} className="explorer-btn">
              Copy faucet txid
            </L1Txid>
          </div>
        </div>
      </article>
    );
  }

  if (item.kind === 'block:new') {
    return (
      <article className="activity-row block">
        <div>
          <div className="activity-title-group">
            <strong>Block {item.height}</strong>
            <span className="activity-tag">Block</span>
          </div>
          <a
            className="tx-link"
            href={explorerBlockUrl(item.height)}
            target="_blank"
            rel="noreferrer"
            title={`View block #${item.height} on the ${networkLabel()} explorer`}
          >
            Block #{item.height} ↗
          </a>
        </div>
        <div>
          <span>
            {item.txCount} committed transactions
            {item.epochClosed !== undefined ? ` · epoch ${item.epochClosed} closed` : ' · chain event'}
          </span>
          <div className="activity-actions">
            <a
              className="explorer-btn"
              href={explorerBlockUrl(item.height)}
              target="_blank"
              rel="noreferrer"
            >
              Explorer ↗
            </a>
          </div>
        </div>
      </article>
    );
  }

  if (item.kind === 'vtxo:spent') {
    const [txHash] = item.id.split(':');
    return (
      <article className="activity-row spent" style={{ opacity: 0.85 }}>
        <div>
          <div className="activity-title-group">
            <strong style={{ color: 'var(--text-lo)' }}>{showSignedAmount('-', item.amountSats)}</strong>
            <span className="activity-tag" style={{ background: '#F1F5F9', color: '#64748B' }}>VTXO used as input</span>
          </div>
          {txHash ? (
            <a
              className="tx-link"
              href={explorerVtxoUrl(item.id)}
              target="_blank"
              rel="noreferrer"
              title={`View spent VTXO ${item.id} on the ${networkLabel()} explorer`}
            >
              {truncate(txHash, 14, 10)} ↗
            </a>
          ) : (
            <span className="tx-link">{truncate(item.id, 14, 10)}</span>
          )}
        </div>
        <div>
          <span>{item.height ? `Used as input in a payment, not a loss · height ${item.height}` : 'Used as input in a payment, not a loss'}</span>
          <div className="activity-actions">
            {txHash && (
              <a
                className="explorer-btn"
                href={explorerVtxoUrl(item.id)}
                target="_blank"
                rel="noreferrer"
              >
                Explorer ↗
              </a>
            )}
          </div>
        </div>
      </article>
    );
  }

  if (item.kind === 'vtxo:credited') {
    return (
      <article className="activity-row spent" style={{ opacity: 0.85 }}>
        <div>
          <div className="activity-title-group">
            <strong style={{ color: 'var(--text-lo)' }}>{showSignedAmount('+', item.amountSats)}</strong>
            <span className="activity-tag" style={{ background: '#F1F5F9', color: '#64748B' }}>VTXO credited</span>
            {verificationBadge && (
              <span className={`vtxo-state-chip ${VERIFICATION_BADGE_CLASS[verificationBadge]}`}>
                {VERIFICATION_BADGE_LABEL[verificationBadge]}
              </span>
            )}
          </div>
          <a
            className="tx-link"
            href={explorerVtxoUrl(item.id)}
            target="_blank"
            rel="noreferrer"
            title={`View credited VTXO ${item.id} on the ${networkLabel()} explorer`}
          >
            {truncate(item.id, 14, 10)} ↗
          </a>
        </div>
        <div>
          <span>{item.height ? `Credited to your key · height ${item.height}` : 'Credited to your key'}</span>
          <div className="activity-actions">
            <a
              className="explorer-btn"
              href={explorerVtxoUrl(item.id)}
              target="_blank"
              rel="noreferrer"
            >
              Explorer ↗
            </a>
          </div>
        </div>
      </article>
    );
  }

  if (item.kind === 'vault:breach') {
    return (
      <article className="activity-row committed" style={{ borderLeft: '3px solid #DC2626' }}>
        <div>
          <div className="activity-title-group">
            <strong>Watchtower breach</strong>
            <span className="activity-tag l1">{item.classification}</span>
          </div>
          <L1Txid txid={item.spendTxid} />
        </div>
        <div>
          <span>
            Vault funding spent at L1 block {item.detectedHeight} · states {item.broadcastState}/{item.latestState}
          </span>
          <div className="activity-actions">
            <L1Txid txid={item.spendTxid} className="explorer-btn">Copy breach txid</L1Txid>
          </div>
        </div>
      </article>
    );
  }

  const txEvent = item;
  const ownedAmount = txEvent.vout
    .filter(out => ownerKeys.includes(out.owner.toLowerCase()))
    .reduce((sum, out) => sum + out.amountSats, 0n);
  const amount = receipt?.amountSats ?? (ownedAmount > 0n ? ownedAmount : txEvent.vout.reduce((sum, out) => sum + out.amountSats, 0n));
  const proof = receipt?.hat ? (
    <button type="button" onClick={() => onProof(receipt)}>View proof</button>
  ) : txEvent.kind === 'tx:pending' ? (
    <button type="button" disabled title="Transaction is in consensus mempool awaiting block commit">Awaiting commit</button>
  ) : (
    <button
      type="button"
      onClick={() => {
        if (receipt) onProof(receipt);
      }}
    >
      Fetch proof
    </button>
  );

  return (
    <article className={`activity-row ${txEvent.committed ? 'committed' : 'pending'}`}>
      <div>
        <div className="activity-title-group">
          <strong>{showAmount(amount)}</strong>
          <span className={`activity-tag ${txEvent.committed ? 'vtxo' : ''}`}>
            {txEvent.committed ? 'Committed' : 'Pending'}
          </span>
        </div>
        <a
          className="tx-link"
          href={explorerTxUrl(txEvent.txHash)}
          target="_blank"
          rel="noreferrer"
          title={`View transaction ${txEvent.txHash} on the ${networkLabel()} explorer`}
        >
          {truncate(txEvent.txHash, 14, 10)} ↗
        </a>
      </div>
      <div>
        <span>{txEvent.kind === 'tx:pending' ? 'Pending consensus commit' : `Height ${txEvent.height}`}</span>
        <div className="activity-actions">
          <a
            className="explorer-btn"
            href={explorerTxUrl(txEvent.txHash)}
            target="_blank"
            rel="noreferrer"
          >
            Explorer ↗
          </a>
          {proof}
        </div>
      </div>
    </article>
  );
}
