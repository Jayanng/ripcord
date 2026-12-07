import { useEffect, useState } from 'react';
import { getActiveNetwork, networkLabel } from '../lib/network-state';
import { useWallet, vaultRecordKey } from '../context/WalletContext';
import { useRipcord } from '../hooks/useRipcord';
import { useOutstandingVtxos } from '../hooks/useOutstandingVtxos';
import { describeDaemonFailure } from '@ripcord/core/net';
import { ExitSuccessModal } from './ExitSuccessModal';
import { writeExitRecord } from '../lib/exitRecord';
import { HoldToConfirmButton } from './HoldToConfirmButton';
import { ProofOfReservesBadge } from './ProofOfReservesBadge';
import { TapscriptInspector } from './TapscriptInspector';
import { truncate, L1Txid, explorerTxUrl } from './ui';
import { proveExitTree } from '@ripcord/core/exit';

export function RipcordPanel({ view = 'exit' }: { view?: 'exit' | 'details' }) {
  // Exit acts on the funded vault (exitVault), never on a merely selected
  // unfunded round: an unfunded round has no funding outpoint to exit, and
  // showing "Not funded" for it while another record holds the backing is
  // wrong (2026-12-07, exit-wrong-vault).
  const { exitVault: vault, identity, setExitReadiness, recordActivity, refresh, daemonUrl, receipts } = useWallet(); const { readiness, refreshMaturity, assess, execute } = useRipcord(); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [broadcastTxid, setBroadcastTxid] = useState(''); const [exitDone, setExitDone] = useState<{ txid: string } | null>(null);
  // Fix 1, step 5: surface what this exit does not settle before it is
  // offered. Read-only; the exit itself is unchanged.
  const outstanding = useOutstandingVtxos({
    vaultAddress: vault?.address,
    ownerXOnly: vault ? vault.userKeyDescriptor.publicKey.slice(2) : undefined,
    baseUrl: daemonUrl,
    receipts,
    enabled: Boolean(vault?.funding),
  });
  const status = readiness?.status ?? (vault?.funding ? 'maturing' : 'unfunded');
  // Mandate: tree-proof must pass before broadcast (review pass 4).
  const treeOk = Boolean(vault && proveExitTree(vault).verified);
  useEffect(() => {
    if (!vault?.funding) { if (vault) setExitReadiness(vaultRecordKey(vault), null); return; }
    let cancelled = false;
    const refresh = async () => {
      try { await refreshMaturity(vault); }
      catch (e) { if (!cancelled) setError(describeDaemonFailure(e)); }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [vault?.address, vault?.funding?.txid, vault?.funding?.vout]);
  const run = async () => { if (!vault || !identity) return; setBusy(true); setError(''); try { await assess(vault); } catch (e) { setError(describeDaemonFailure(e)); } finally { setBusy(false); } };
  const confirmations = readiness?.confirmations ?? 0;
  const csvBlocks = vault?.csvBlocks ?? 1;
  const confirmationLabel = (() => {
    if (!vault?.funding || status === 'unfunded') {
      return 'Not funded';
    }
    if (status === 'live') {
      return 'Mature, ready to pull';
    }
    if (status === 'maturing') {
      if (typeof readiness?.confirmations === 'number' && typeof vault?.csvBlocks === 'number') {
        return `${readiness.confirmations} of ${vault.csvBlocks} confirmations`;
      }
      return 'Waiting for confirmations';
    }
    if (status === 'spent') {
      return 'Spent';
    }
    return 'Not funded';
  })();
  const progressPercent = vault
    ? status === 'live'
      ? 100
      : status === 'maturing' && typeof readiness?.confirmations === 'number' && typeof vault.csvBlocks === 'number' && vault.csvBlocks > 0
        ? Math.min(100, Math.round((readiness.confirmations / vault.csvBlocks) * 100))
        : 0
    : 0;
  const statusLine = status === 'live'
    ? 'Ready to pull — the timelock has matured.'
    : status === 'maturing'
      ? 'Still maturing — locked until the timelock ends.'
      : status === 'spent'
        ? 'Already spent — this vault has exited.'
        : 'Not funded yet — fund a vault to use this exit.';

  if (view === 'details') return <section id="ripcord" className="ripcord-panel" aria-labelledby="ripcord-title">
    <header className="exit-head"><p className="eyebrow">User-signature exit path</p><h2 id="ripcord-title">Ripcord</h2><p className="exit-status-line">{statusLine}</p></header>
    <p className="ripcord-copy">{status === 'live' ? 'The funding output is mature. Your signature can move it to Bitcoin L1.' : status === 'maturing' ? `The exit needs ${readiness?.confirmationsRemaining ?? vault?.csvBlocks ?? 0} more confirmations. ${networkLabel()} advances with network activity, not time.` : status === 'spent' ? 'The recorded funding output has already been spent.' : 'Create and fund a vault before testing the unilateral exit path.'}</p>
    <dl className="ripcord-facts">
      <div><dt>Vault</dt><dd>{vault ? truncate(vault.address, 12, 8) : 'No vault loaded'}</dd></div>
      <div>
        <dt>Timelock</dt>
        <dd>
          {vault ? (
            <div className="timelock-progress-wrap">
              <div className="timelock-label">
                <span>{confirmationLabel}</span>
                <span className={`timelock-pct ${status === 'live' ? 'live' : ''}`}>{progressPercent}%</span>
              </div>
              <div className="timelock-bar" role="progressbar" aria-valuenow={status === 'live' ? csvBlocks : status === 'unfunded' || status === 'spent' ? 0 : confirmations} aria-valuemin={0} aria-valuemax={csvBlocks}>
                <div className={`timelock-fill ${status === 'live' ? 'live' : ''}`} style={{ width: `${progressPercent}%` }} />
              </div>
            </div>
          ) : 'Unavailable'}
        </dd>
      </div>
      <div><dt>Route</dt><dd>exit leaf · user CHECKSIG</dd></div>
      <div><dt>Reserve</dt><dd>{vault ? <ProofOfReservesBadge vault={vault} /> : 'Unavailable'}</dd></div>
    </dl>
    {readiness?.dryRun && <div className="dry-run"><strong>Exit path verified (dry run)</strong><dl><div><dt>txid</dt><dd>{truncate(readiness.dryRun.txid, 12, 10)}</dd></div><div><dt>Destination</dt><dd title={readiness.dryRun.destination}>{truncate(readiness.dryRun.destination, 14, 10)}</dd></div><div><dt>vsize</dt><dd>{readiness.dryRun.vsize} vB</dd></div><div><dt>nSequence</dt><dd>{readiness.dryRun.sequence}</dd></div></dl><p>Nothing was broadcast. No sats moved.</p></div>}
    {readiness?.dryRun && status !== 'spent' && <p className="flow-note" role="status">Exit transaction verified. Ready to broadcast when the timelock matures.</p>}
    {vault && <TapscriptInspector vault={vault} />}
  </section>;

  return <section id="ripcord" className="ripcord-panel" aria-labelledby="ripcord-title">
    <header className="exit-head"><p className="eyebrow">User-signature exit path</p><h2 id="ripcord-title">Ripcord</h2><p className="exit-status-line">{statusLine}</p></header>
    <p className="ripcord-copy">{status === 'live' ? 'The funding output is mature. Your signature can move it to Bitcoin L1.' : status === 'maturing' ? `The exit needs ${readiness?.confirmationsRemaining ?? vault?.csvBlocks ?? 0} more confirmations. ${networkLabel()} advances with network activity, not time.` : status === 'spent' ? 'The recorded funding output has already been spent.' : 'Create and fund a vault before testing the unilateral exit path.'}</p>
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
        The outstanding-VTXO check could not run just now, so this screen cannot say whether any VTXOs are outstanding. The exit itself is unchanged.
      </p>
    )}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {broadcastTxid && <p className="flow-note" role="status">The exit is broadcast to Bitcoin L1. Copy the txid below to track it.<br /><L1Txid txid={broadcastTxid} /></p>}
    <div className="ripcord-actions"><button className="test-pull" disabled={!vault || !identity || busy} onClick={() => void run()}>{busy ? 'Verifying exit path…' : readiness?.dryRun ? 'Verify Exit Path (Dry Run) again' : 'Verify Exit Path (Dry Run)'}</button><HoldToConfirmButton disabled={status !== 'live' || !readiness?.dryRun || busy || !treeOk} onConfirm={async () => { if (!vault || !identity) return; setBusy(true); setError(''); setBroadcastTxid(''); try { const { makeSigner } = await import('@ripcord/core/keys'); const signer = makeSigner(identity.mnemonic, getActiveNetwork(), vault.userKeyIndex); const result = await execute(vault, signer); setBroadcastTxid(result.txid);void import('../lib/toasts').then(({ pushToast }) => pushToast({title: 'Sovereign exit broadcast',body: 'The exit is on Bitcoin L1. Track it on the explorer.',href: explorerTxUrl(result.txid), hrefLabel: 'View transaction ↗', tone: 'success' })); writeExitRecord(vaultRecordKey(vault), { txid: result.txid, amountSats: String((vault.funding?.valueSats ?? 0n) - 200n), createdAt: Date.now() }); setExitDone({ txid: result.txid }); await refreshMaturity(vault); await refresh(); } catch (e) { setError(describeDaemonFailure(e)); } finally { setBusy(false); } }} /></div>
    {exitDone && <ExitSuccessModal txid={exitDone.txid} amountSats={vault?.funding?.valueSats ? Number(vault.funding.valueSats) : 0} destination={readiness?.dryRun?.destination} onClose={() => setExitDone(null)} />}
  </section>;
}
