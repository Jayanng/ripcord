import { useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { ProofSheet } from '../components/ProofSheet';
import { ProofOfReservesBadge } from '../components/ProofOfReservesBadge';
import { formatSats, truncate, Icon, explorerTxUrl, L1Txid } from '../components/ui';
import { downloadText } from '../lib/activityExport';
import type { PaymentReceipt } from '@ripcord/core/types';

/**
 * Mockup Proofs screen: HAT to RIP diagram, Verified / Anchored badges,
 * Verify all (fetches missing HAT and RIP attestations from the daemon,
 * exactly as the proof sheet does) and Export bundle (downloads the
 * receipts as JSON). No proof is ever invented: everything shown is
 * what the daemon returned.
 */
export function ProofsScreen() {
  const { receipts, activeVault, vaults, exitReadiness, identity, daemonUrl, saveReceipt } = useWallet();
  const spentBy = exitReadiness?.spentBy ?? null;
  // Only call it the user's own exit when the node-verified payout lands on
  // THEIR L1 address; otherwise stay neutral (review round 1).
  const sovereignSweep = Boolean(
    spentBy?.txid &&
    identity?.l1Address &&
    spentBy.destination === identity.l1Address &&
    (spentBy.confirmations ?? 0) > 0,
  );
  const [selectedReceipt, setSelectedReceipt] = useState<PaymentReceipt | null>(null);
  const [tab, setTab] = useState<'overview' | 'reserves' | 'receipts'>('overview');
  const [verifying, setVerifying] = useState(false);
  const [verifyNote, setVerifyNote] = useState('');

  const verifyAll = async () => {
    const missing = receipts.filter(r => !r.hat || !r.rip);
    if (missing.length === 0) {
      setVerifyNote('Every receipt already has its HAT and RIP proofs.');
      return;
    }
    setVerifying(true);
    setVerifyNote('');
    let fetched = 0;
    try {
      const { buildPaymentReceipt } = await import('@ripcord/core');
      for (const receipt of missing) {
        try {
          const next = await buildPaymentReceipt({
            txHash: receipt.txHash,
            epoch: receipt.epoch,
            code: receipt.code,
            fromXOnly: receipt.fromXOnly,
            toXOnly: receipt.toXOnly,
            amountSats: receipt.amountSats,
            feeSats: receipt.feeSats,
            baseUrl: daemonUrl,
            window: 0,
          });
          saveReceipt(next);
          fetched += 1;
        } catch {
          // One receipt failing does not stop the rest.
        }
      }
    } finally {
      setVerifying(false);
    }
    setVerifyNote(
      fetched === missing.length
        ? `Verified ${fetched} receipt${fetched === 1 ? '' : 's'}. HAT and RIP proofs fetched from the daemon.`
        : `Fetched proofs for ${fetched} of ${missing.length} receipts. The rest did not answer; try again.`,
    );
  };

  const exportBundle = () => {
    const json = JSON.stringify(receipts, (_key, value) => (typeof value === 'bigint' ? value.toString() : value), 2);
    downloadText(`ripcord-proofs-${new Date().toISOString().slice(0, 10)}.json`, json, 'application/json');
  };

  return <section className="proofs-container" aria-labelledby="proofs-title">
    {exitReadiness?.status === 'spent' && (
      <p className="flow-note" role="status">
        {sovereignSweep
          ? 'Your exit to L1 is a Bitcoin transaction, not an off-chain transfer, so it carries no HAT or RIP chain proof to fetch here. Its proof is the transaction itself: '
          : spentBy?.txid && (spentBy.confirmations ?? 0) === 0
            ? 'An exit transaction is waiting for confirmation in the mempool. Treat funds as swept only once it confirms: '
            : "This vault's funding outpoint has been spent on Bitcoin L1. Inspect the transaction to verify the recipient: "}
        {spentBy?.txid ? (
          <L1Txid txid={spentBy.txid} />
        ) : (
          <>open it from Activity or the Exit screen.</>
        )}
      </p>
    )}
    <div className="rc-screen-head">
      <h2 id="proofs-title">Proof before promise</h2>
      <p>Every balance and transfer is backed by explicit cryptographic proofs. Inspect vault reserves and transaction inclusion proofs below.</p>
    </div>

    <div className="rc-pilltabs" role="tablist" aria-label="Proof sections">
      {([['overview', 'Overview'], ['reserves', 'Reserves'], ['receipts', 'Receipts']] as const).map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={tab === id} className={`rc-pilltab ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>{label}</button>
      ))}
    </div>

    {tab === 'overview' && (<>
    <div className="proof-diagram" aria-label="How a payment is proved">
      <div className="proof-diagram-row">
        <div className="proof-step">
          <span className="rc-badge-hat">HAT</span>
          <div className="proof-step-label">Payment committed</div>
        </div>
        <span className="proof-arrow" aria-hidden="true">→</span>
        <div className="proof-step">
          <span className="rc-badge-rip">RIP</span>
          <div className="proof-step-label">Inclusion chained</div>
        </div>
        <span className="proof-arrow" aria-hidden="true">→</span>
        <div className="proof-step">
          <span className="rc-badge-ok">Verified</span>
          <div className="proof-step-label">Anchored on L1</div>
        </div>
      </div>
      <p style={{ margin: '12px 0 0', fontSize: 13, color: 'var(--text-lo)', lineHeight: 1.55 }}>
        A HAT commits the payment to an epoch. The RIP chain ties that epoch
        to Bitcoin L1, so anyone can verify the payment without trusting
        Ripcord.
      </p>
    </div>

    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
      <button type="button" className="rc-btn-primary" onClick={() => void verifyAll()} disabled={verifying || receipts.length === 0}>
        {verifying ? 'Verifying…' : 'Verify all'}
      </button>
      <button type="button" className="rc-btn-secondary" onClick={exportBundle} disabled={receipts.length === 0}>
        Export bundle
      </button>
    </div>
    {receipts.length === 0 && (
      <p className="flow-note" role="status">
        No receipts yet. Make or receive a payment and its HAT and RIP proofs will appear here. Verify all and Export bundle switch on once there is a receipt to check.
      </p>
    )}
    {verifyNote && <p className="flow-note" role="status">{verifyNote}</p>}
    </>)}

    {tab === 'reserves' && (
    <div className="proofs-card">
      <div className="section-heading">
        <div>
          <p className="eyebrow">TAURUS On-Chain Custody</p>
          <h3>Proof of TAURUS Reserves</h3>
        </div>
        <Icon name="shield" />
      </div>
      {exitReadiness?.status === 'spent' && (
        <p className="flow-note" role="status">
          This vault is spent. The funding outpoint below was consumed by the
          exit, so these values are the historical record, not live holdings.
        </p>
      )}
      {activeVault ? (
        <dl className="docs-facts" style={{ marginTop: '14px' }}>
          <div><dt>Vault Address</dt><dd>{activeVault.address}</dd></div>
          <div><dt>Script Binding</dt><dd><ProofOfReservesBadge vault={activeVault} /></dd></div>
          <div><dt>Quorum</dt><dd>{activeVault.quorumFingerprint}</dd></div>
          <div><dt>Funding Outpoint</dt><dd>{activeVault.funding ? <><L1Txid txid={activeVault.funding.txid} />:{activeVault.funding.vout}</> : 'Unfunded'}</dd></div>
          <div><dt>Known Vaults</dt><dd>{vaults.length} recorded in local database</dd></div>
        </dl>
      ) : (
        <p style={{ marginTop: '14px', color: 'var(--text-lo)' }}>No active vault loaded. Create or recover an identity to view proof of reserves.</p>
      )}
    </div>
    )}

    {tab === 'receipts' && (
    <div className="proofs-card">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Payment Verification</p>
          <h3>Inclusion Receipts</h3>
        </div>
        <Icon name="proofs" />
      </div>
      {receipts.length > 0 ? (
        <div className="proofs-list">
          {receipts.map((receipt) => (
            <div key={receipt.txHash} className="proof-item">
              <div className="proof-item-info">
                <strong>{formatSats(receipt.amountSats)}</strong>
                <span>Tx: <a className="explorer-link" href={explorerTxUrl(receipt.txHash)} target="_blank" rel="noreferrer">{truncate(receipt.txHash, 14, 10)} ↗</a> · Epoch {receipt.epoch}</span>
                <span>{receipt.hat ? '✓ HAT proof committed' : 'Awaiting HAT'} · {receipt.rip ? `${receipt.rip.chainLength} epoch RIP chain` : 'Not fetched yet'}</span>
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                <span className={`proof-badge ${receipt.hat ? '' : 'muted'}`}>{receipt.hat ? 'Verified' : 'HAT pending'}</span>
                <span className={`proof-badge ${receipt.rip ? '' : 'muted'}`}>{receipt.rip ? 'Anchored' : 'RIP pending'}</span>
                <button
                  type="button"
                  className="secondary-action"
                  style={{ minHeight: '38px', padding: '0 14px', marginLeft: 'auto' }}
                  onClick={() => setSelectedReceipt(receipt)}
                >
                  Inspect Proof
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-state" style={{ minHeight: '180px' }}>
          <span className="empty-glyph">⌁</span>
          <strong>No payment receipts yet</strong>
          <p>When you send or receive off-chain VTXO transfers, their cryptographic inclusion proofs will appear here.</p>
        </div>
      )}
    </div>
    )}

    <ProofSheet receipt={selectedReceipt} onClose={() => setSelectedReceipt(null)} />
  </section>;
}
