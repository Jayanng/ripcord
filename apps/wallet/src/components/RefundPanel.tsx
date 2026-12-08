import { useEffect, useRef, useState } from 'react';
import { useWallet, identityForVault } from '../context/WalletContext';
import { useRefund, type RefundReadiness, type ClaimReadiness } from '../hooks/useRefund';
import { useOutstandingVtxos } from '../hooks/useOutstandingVtxos';
import { composeFlowErrorMessage } from '@ripcord/core/lifecycle';
import { describeDaemonFailure } from '@ripcord/core/net';
import { DEFAULT_REFUND_FEE_SATS, DEFAULT_CLAIM_FEE_SATS } from '@ripcord/core/refund';
import { ExitCostSummary } from './ExitCostSummary';
import { HoldToConfirmButton } from './HoldToConfirmButton';
import { truncate, formatSats, L1Txid } from './ui';

type Phase = 'idle' | 'assessing' | 'assessed' | 'broadcasting' | 'broadcast' | 'claiming' | 'claimed';

/**
 * Cooperative refund path: the fast half of the dual-path exit console.
 * Needs the 5-of-7 quorum's signature but no timelock. Every broadcast is
 * gated behind the app's HoldToConfirmButton; assessment is a pure dry run.
 */
export function RefundPanel() {
  const wallet = useWallet();
  const { runAssess, runExecute, runAssessClaim, runClaim } = useRefund();
  const [phase, setPhase] = useState<Phase>('idle');
  const [refundReadiness, setRefundReadiness] = useState<RefundReadiness | null>(null);
  const [claimReadiness, setClaimReadiness] = useState<ClaimReadiness | null>(null);
  const [refundTxid, setRefundTxid] = useState('');
  const [claimTxid, setClaimTxid] = useState('');
  const [error, setError] = useState('');
  const refundValueRef = useRef<bigint>(0n);

  // The refund, like the unilateral exit, can only ever act on a funded
  // vault: it refunds the funding outpoint. Follow the exit vault, never
  // a merely selected unfunded round (2026-12-07, exit-wrong-vault).
  const vault = wallet.exitVault;
  // Core enforces identity.userKeyDescriptor.index === vault.userKeyIndex for
  // money operations, so act with the vault-matching identity (re-derived from
  // the in-memory mnemonic when the vault lives at a different key index).
  const identity = identityForVault(wallet.identity, wallet.exitVault);

  // Fix 1, step 5: surface what this exit does not settle before it is
  // offered. Read-only; the refund itself is unchanged.
  const outstanding = useOutstandingVtxos({
    vaultAddress: vault?.address,
    ownerXOnly: vault ? vault.userKeyDescriptor.publicKey.slice(2) : undefined,
    baseUrl: wallet.daemonUrl,
    receipts: wallet.receipts,
    enabled: Boolean(vault?.funding),
  });

  const describeError = (e: unknown) => composeFlowErrorMessage(e) || describeDaemonFailure(e);

  // After a refund broadcast, poll the to_local payout maturity like the
  // funding flow polls confirmations.
  useEffect(() => {
    if (phase !== 'broadcast' || !refundTxid || !refundReadiness?.toLocal || !identity) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const result = await runAssessClaim(refundReadiness.toLocal!, { txid: refundTxid, valueSats: refundValueRef.current }, identity, wallet.baseUrl);
        if (!cancelled) { setClaimReadiness(result); setError(''); }
      } catch (e) {
        if (!cancelled) setError(describeError(e));
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 15_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [phase, refundTxid, refundReadiness, identity, wallet.baseUrl]);

  const assess = async () => {
    if (!vault || !identity) return;
    setPhase('assessing'); setError(''); setRefundReadiness(null);
    try {
      const result = await runAssess(vault, identity, wallet.baseUrl);
      setRefundReadiness(result);
      setPhase('assessed');
    } catch (e) {
      setError(describeError(e));
      setPhase('idle');
    }
  };

  const broadcast = async () => {
    if (!vault || !identity) return;
    setPhase('broadcasting'); setError('');
    try {
      const result = await runExecute(vault, identity, wallet.baseUrl, refundReadiness?.feeSats, refundReadiness?.userValueSats);
      refundValueRef.current = result.userValueSats;
      setRefundReadiness(prev => (prev ? { ...prev, toLocal: result.toLocal } : prev));
      setRefundTxid(String(result.txid));
      setPhase('broadcast');
    } catch (e) {
      setError(describeError(e));
      setPhase('assessed');
    }
  };

  const claim = async () => {
    if (!identity || !refundReadiness?.toLocal || !refundTxid) return;
    setPhase('claiming'); setError('');
    try {
      const result = await runClaim(refundReadiness.toLocal, { txid: refundTxid, valueSats: refundValueRef.current }, identity, wallet.baseUrl);
      setClaimTxid(String(result.txid));
      setPhase('claimed');
    } catch (e) {
      setError(describeError(e));
      setPhase('broadcast');
    }
  };

  const claimStatus = claimReadiness?.status ?? (refundTxid ? 'maturing' : 'unfunded');
  const canBroadcast = phase === 'assessed' && refundReadiness?.status === 'ready' && Boolean(refundReadiness?.dryRun);
  const canClaim = phase === 'broadcast' && claimStatus === 'live';

  // Fix 6: what this exit costs and when the payout matures, shown BEFORE
  // the user commits, not only after assessment. The fees are core's fixed
  // defaults, the exact fees this path charges: the refund charges
  // DEFAULT_REFUND_FEE_SATS, and the later claim sweep charges
  // DEFAULT_CLAIM_FEE_SATS. Once assessed, the assessed fee wins over the
  // default, so the box can never show a fee the dry run disagrees with.
  // The refund itself has no timelock (it settles now on quorum co-sign);
  // the timelock belongs to the payout, claimable after csvBlocks.
  const fundingValue = vault?.funding?.valueSats;
  const refundFee = refundReadiness?.feeSats ?? DEFAULT_REFUND_FEE_SATS;
  const claimFee = DEFAULT_CLAIM_FEE_SATS;
  const refundTooSmall = fundingValue !== undefined && fundingValue <= refundFee + claimFee;
  const refundCostRows = fundingValue === undefined
    ? []
    : refundTooSmall
      ? [
        { label: 'Refund fee', value: `${formatSats(refundFee)} (fixed)` },
        { label: 'Claim sweep fee', value: `${formatSats(claimFee)} (fixed, paid later)` },
        { label: 'Total exit cost', value: formatSats(refundFee + claimFee) },
      ]
      : [
        { label: 'Refund fee', value: refundReadiness?.feeSats !== undefined ? `${formatSats(refundFee)} (dry run)` : `${formatSats(refundFee)} (fixed)` },
        { label: 'Claim sweep fee', value: `${formatSats(claimFee)} (fixed, paid later)` },
        { label: 'Total exit cost', value: formatSats(refundFee + claimFee) },
        { label: 'Into claim output', value: formatSats(fundingValue - refundFee) },
        { label: 'Net to L1 after claim', value: formatSats(fundingValue - refundFee - claimFee) },
        { label: 'Maturity', value: `Settles now · payout claimable after ${vault?.csvBlocks ?? '?'} blocks` },
      ];

  const statusLine = phase === 'claimed'
    ? 'Refunded — the payout has been claimed.'
    : refundReadiness?.status === 'ready'
      ? 'Quorum ready — you can broadcast the refund.'
      : refundTxid
        ? 'Payout pending — waiting for the claim to mature.'
        : 'Dry run first — nothing is broadcast yet.';

  return (
    <section id="refund" className="ripcord-panel" aria-labelledby="refund-title">
      <header className="exit-head">
        <p className="eyebrow">Cooperative refund path</p>
        <h2 id="refund-title">Fast refund</h2>
        <p className="exit-status-line">{statusLine}</p>
      </header>

      <p className="ripcord-copy">
        The quorum co-signs a refund of your current balance. No timelock to wait
        out, but 5 of the 7 validators must answer first. The payout lands in a
        timelocked claim output, then sweeps to your L1 address once it matures.
      </p>

      {outstanding.hasKnownOutstanding && (
        <p className="rc-amber" role="note">
          <strong>Does not settle VTXO holders</strong><br />
          {outstanding.description}
        </p>
      )}
      {outstanding.loading && (
        <p className="flow-note" role="status">
          Checking for known outstanding VTXOs. This check is incomplete and does not settle holders.
        </p>
      )}
      {outstanding.error && (
        <p className="flow-note" role="status">
          The outstanding-VTXO check could not run just now, so this screen cannot say whether any VTXOs are outstanding. The refund itself is unchanged.
        </p>
      )}
      {fundingValue !== undefined && !refundTxid && (
        <ExitCostSummary
          title="What this refund costs"
          rows={refundCostRows}
          note={refundTooSmall
            ? 'This vault holds no more than the refund and claim fees combined, so there is nothing left to pay out.'
            : 'Fixed fees the wallet charges for this exit. The refund settles now, once the quorum co-signs; the payout is claimable after the delay above, then swept to your L1 address.'}
        />
      )}

      {!refundReadiness && (
        <p className="exit-hint">Assess first to see the live amount, fee, payout address and claim status.</p>
      )}
      {refundReadiness && (
      <dl className="ripcord-facts">
        <div>
          <dt>Refund value</dt>
          <dd>{refundReadiness?.userValueSats !== undefined ? formatSats(refundReadiness.userValueSats) : refundReadiness ? (refundReadiness.status === 'ready' ? 'Not reported' : 'Nothing to refund') : 'Assess to see the live amount'}</dd>
        </div>
        <div>
          <dt>Network fee</dt>
          <dd>{refundReadiness?.feeSats !== undefined ? `${formatSats(refundReadiness.feeSats)}` : refundReadiness ? (refundReadiness.status === 'ready' ? 'Not reported' : 'n/a') : 'Shown after assessment'}</dd>
        </div>
        <div>
          <dt>Payout address</dt>
          <dd>{refundReadiness?.dryRun ? truncate(refundReadiness.dryRun.toLocalAddress, 10, 8) : identity ? truncate(identity.l1Address, 10, 8) : 'No identity loaded'}</dd>
        </div>
        <div>
          <dt>Claim status</dt>
          <dd>
            {!refundTxid
              ? 'Not broadcast yet'
              : claimStatus === 'live'
                ? 'Mature, ready to claim'
                : claimStatus === 'maturing'
                  ? `Claimable in ${claimReadiness?.confirmationsRemaining ?? '?'} confirmations`
                  : claimStatus === 'spent'
                    ? 'Already claimed'
                    : 'Waiting for the payout output'}
          </dd>
        </div>
      </dl>
      )}

      {refundReadiness?.reason && (
        <p className="flow-note" role="status">{refundReadiness.reason}</p>
      )}

      <div className="ripcord-actions">
        <button className="test-pull" disabled={!vault || !identity || phase === 'assessing' || phase === 'broadcasting' || phase === 'claiming'} onClick={() => void assess()}>
          {phase === 'assessing' ? 'Assessing refund…' : refundReadiness ? 'Re-assess refund' : 'Assess refund (dry run)'}
        </button>
        {canBroadcast && (
          <HoldToConfirmButton disabled={false} label="HOLD TO BROADCAST REFUND" disabledHint="Assess the refund first" onConfirm={() => void broadcast()} />
        )}
        {canClaim && (
          <HoldToConfirmButton disabled={false} label="HOLD TO CLAIM PAYOUT" disabledHint="Payout must be mature before claiming" onConfirm={() => void claim()} />
        )}
      </div>

      {phase === 'broadcasting' && <p className="flow-note" role="status">Contacting the quorum and broadcasting the refund…</p>}
      {phase === 'claiming' && <p className="flow-note" role="status">Sweeping the payout to your L1 address…</p>}
      {refundTxid && phase !== 'claimed' && (
        <p className="flow-note" role="status">
          Refund broadcast: <L1Txid txid={refundTxid} />
          {claimStatus === 'live' ? ' · payout mature, hold the claim button to sweep it.' : ' · tracking payout maturity.'}
        </p>
      )}
      {phase === 'claimed' && claimTxid && (
        <p className="flow-note" role="status">Payout claimed: <L1Txid txid={claimTxid} /> · funds sent to your L1 settlement address.</p>
      )}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </section>
  );
}
