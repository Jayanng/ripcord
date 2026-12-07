import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getActiveNetwork, networkLabel } from '../lib/network-state';
import { useWallet } from '../context/WalletContext';
import { Icon, truncate, explorerVtxoUrl, explorerBlockUrl, formatSats } from './ui';
import { deriveVtxoProvenance, type VtxoRecordItem, type VtxoProvenance } from '../lib/provenance';
import { joinDaemonUrl } from '@ripcord/core/net';
import { verifyReceivedVtxo, verificationOutcomeOf, type ReceivedVtxoVerification, type VerificationCheckResult } from '@ripcord/core/recipient-verification';

export interface VtxoDetailSheetProps {
  vtxo: VtxoRecordItem | null;
  onClose: () => void;
}

export function VtxoDetailSheet({ vtxo, onClose }: VtxoDetailSheetProps) {
  const panel = useRef<HTMLElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const { daemonUrl, vaults, receipts, liveVtxos, spentVtxos, lockedVtxos, identity, exitReadiness, verifications, saveVerification } = useWallet();

  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [enrichedVtxo, setEnrichedVtxo] = useState<VtxoRecordItem | null>(null);
  // Fix 2: recipient verification runs on demand from this sheet.
  const [checking, setChecking] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // Focus trap and escape key listener (ProofSheet pattern)
  useEffect(() => {
    if (!vtxo) return;
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();

    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panel.current) return;
      const nodes = [...panel.current.querySelectorAll<HTMLElement>(
        'button,[href],[tabindex]:not([tabindex="-1"])',
      )];
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      previous?.focus();
    };
  }, [vtxo, onClose]);

  // On open, optionally probe /tachi_vtxo?id= to enrich with any extra daemon fields (e.g. script, L1 anchor)
  useEffect(() => {
    if (!vtxo) {
      setEnrichedVtxo(null);
      return;
    }
    setEnrichedVtxo(vtxo);

    let cancelled = false;
    const probe = async () => {
      try {
        const url = `${joinDaemonUrl(daemonUrl, 'tachi_vtxo')}?id=${encodeURIComponent(vtxo.id)}`;
        const res = await fetch(url);
        if (!res.ok) return;
        const data = (await res.json()) as {
          id?: string;
          owner?: string;
          amount?: number;
          spent?: boolean;
          height?: number;
          script?: string;
          locked?: boolean;
          vault_address?: string;
          vaultAddress?: string;
          btc_height?: number;
          BTCHeight?: number;
          btc_timestamp?: number;
          BTCTimestamp?: number;
        };
        if (!cancelled && data && data.id) {
          setEnrichedVtxo(prev => ({
            ...(prev ?? vtxo),
            owner: data.owner ?? prev?.owner ?? vtxo.owner,
            script: data.script ?? prev?.script ?? vtxo.script,
            vaultAddress: data.vault_address ?? data.vaultAddress ?? prev?.vaultAddress ?? vtxo.vaultAddress,
            btcHeight: data.btc_height ?? data.BTCHeight ?? prev?.btcHeight ?? vtxo.btcHeight ?? 0,
            btcTimestamp: data.btc_timestamp ?? data.BTCTimestamp ?? prev?.btcTimestamp ?? vtxo.btcTimestamp ?? 0,
          }));
        }
      } catch {
        // Fallback gracefully to existing vtxo data
      }
    };
    void probe();
    return () => { cancelled = true; };
  }, [vtxo, daemonUrl]);

  if (!vtxo) return null;

  const current = enrichedVtxo ?? vtxo;
  const allVtxos = [...liveVtxos, ...spentVtxos, ...lockedVtxos];
  const provenance: VtxoProvenance = deriveVtxoProvenance(current, {
    vaults,
    receipts,
    allVtxos,
    userXOnly: identity?.xOnly,
  });

  // Exit honesty 2026-11-30: after an exit settles, the daemon still lists
  // the note as unspent, but its backing was swept to L1, so it is void,
  // never Spendable. Same signal as the home banner (exitReadiness spent).
  const voided = exitReadiness?.status === 'spent' && !current.spent && !current.locked;
  const stateLabel = voided
    ? 'Void after exit'
    : current.spent
    ? 'Spent'
    : current.locked
    ? 'Locked (cooperative escrow)'
    : 'Spendable';

  const stateChipClass = voided || current.spent
    ? 'chip-spent'
    : current.locked
    ? 'chip-locked'
    : 'chip-spendable';

  // Fix 2: recipient verification applies to live received VTXOs only.
  // Deposit notes are minted from the user's own L1 deposit, spent notes
  // are gone, locked notes sit in escrow, and void notes lost their
  // backing to an exit; none of them is a received VTXO to verify.
  const showVerify = provenance.type === 'received' && !current.spent && !current.locked && !voided;
  const verification: ReceivedVtxoVerification | undefined = showVerify
    ? verifications.find(record => typeof record?.vtxoId === 'string' && record.vtxoId.toLowerCase() === current.id.toLowerCase())
    : undefined;
  // The overall chip derives from the cached checks, never from the stored
  // outcome field, so a malformed record can never render as Verified.
  const verificationDerived = verification ? verificationOutcomeOf(verification) : null;
  // Malformed stored checks render as nothing, never as a crash: only
  // well-formed entries (string id, string status) reach the list.
  const displayChecks = verification && Array.isArray(verification.checks)
    ? verification.checks.filter(
      (check): check is VerificationCheckResult =>
        Boolean(check) && typeof check === 'object'
        && typeof check.id === 'string' && typeof check.status === 'string',
    )
    : [];
  const verificationOverall = verificationDerived === 'verified'
    ? { label: 'Verified', chipClass: 'chip-verified' }
    : verificationDerived === 'failed'
    ? { label: 'Check failed', chipClass: 'chip-failed' }
    : verification
    ? { label: 'Incomplete check', chipClass: 'chip-unverified' }
    : null;

  const runVerification = async () => {
    if (!showVerify || checking) return;
    setChecking(true);
    setVerifyError(null);
    try {
      const result = await verifyReceivedVtxo({
        vtxoId: current.id,
        amountSats: current.amountSats,
        epoch: current.height ?? 0,
        userXOnly: identity?.xOnly ?? '',
        receipts,
        baseUrl: daemonUrl,
      });
      await saveVerification(result);
    } catch (err) {
      // The runner never throws for a check outcome; reaching here is a
      // bug or a programming error. Say so plainly, never claim a result.
      setVerifyError(`Verification could not run: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setChecking(false);
    }
  };

  const copy = async (text: string, fieldId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(fieldId);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      setCopiedField(null);
    }
  };

  const hasL1Anchor = (current.btcHeight ?? 0) > 0 || (current.btcTimestamp ?? 0) > 0;
  const l1AnchorText = hasL1Anchor
    ? `Block ${current.btcHeight ?? 0}${current.btcTimestamp ? ` · ${new Date((current.btcTimestamp ?? 0) * 1000).toLocaleString()}` : ''}`
    : getActiveNetwork() === 'regtest' ? '0 (unanchored on regtest)' : '0 (unanchored)';

  const lockStatusText = voided
    ? 'Void after exit: backing swept to your L1 settlement address'
    : current.locked
    ? `Locked in cooperative escrow${current.vaultAddress ? ` to vault ${truncate(current.vaultAddress, 10, 8)}` : ''}`
    : current.spent
    ? 'Spent on ledger'
    : 'Unlocked (Spendable now)';

  return (
    <div
      className="sheet-backdrop"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={panel}
        className="proof-sheet vtxo-detail-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="vtxo-detail-title"
      >
        <header>
          <div>
            <p className="eyebrow">TAURUS VTXO Inspection</p>
            <h2 id="vtxo-detail-title">VTXO Details</h2>
          </div>
          <button ref={close} aria-label="Close details" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>

        <div className="proof-chain vtxo-detail-chain">
          {/* Amount & State */}
          <div className="vtxo-detail-hero">
            <div className="vtxo-detail-amount">
              <span>AMOUNT</span>
              <strong>{formatSats(current.amountSats)}</strong>
            </div>
            <span className={`vtxo-state-chip ${stateChipClass}`}>{stateLabel}</span>
          </div>

          {/* VTXO ID with Copy */}
          <div className="vtxo-detail-item">
            <div className="vtxo-detail-header">
              <span>VTXO ID</span>
              <button
                type="button"
                className="vtxo-inline-copy"
                onClick={() => void copy(current.id, 'id')}
                aria-label="Copy full VTXO ID"
              >
                {copiedField === 'id' ? <><Icon name="check" /> Copied</> : <><Icon name="copy" /> Copy ID</>}
              </button>
            </div>
            <code className="vtxo-mono-block">{current.id}</code>
          </div>

          {/* Provenance Origin Line */}
          <VtxoDetailStep
            label="Provenance"
            value={provenance.label}
            detail={provenance.detail}
          />

          {/* Recipient verification (fix 2, warn-only): on-demand checks
              for a received VTXO. An unverified VTXO stays spendable; this
              section only shows what was checked, never gates anything. */}
          {showVerify && (
            <section className="verify-section" aria-labelledby="verify-title">
              <div className="vtxo-detail-header">
                <span id="verify-title">Recipient verification</span>
                {verificationOverall && (
                  <span className={`vtxo-state-chip ${verificationOverall.chipClass}`}>
                    {verificationOverall.label}
                  </span>
                )}
              </div>
              <p className="verify-intro">
                Before you trust a VTXO someone sent you, check it against the daemon ledger and its transfer proofs.
                This does not block spending: an unverified VTXO stays spendable.
              </p>
              {verification ? (
                <>
                  <ul className="verify-checks">
                    {displayChecks.map(check => (
                      <li key={check.id} className={`verify-check verify-check-${check.status}`}>
                        <span className="verify-check-mark" aria-hidden="true">
                          {check.status === 'pass' ? '✓' : check.status === 'fail' ? '✗' : '?'}
                        </span>
                        <div className="verify-check-body">
                          <strong>{check.label}</strong>
                          <small>{check.detail}</small>
                          <small className="verify-check-status">
                            {check.status === 'pass' ? 'Passed' : check.status === 'fail' ? 'Failed' : 'Could not check'}
                          </small>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <p className="verify-checked-at">
                    Checked {new Date(verification.checkedAt).toLocaleString()}
                  </p>
                </>
              ) : (
                <p className="verify-not-checked">Not checked yet.</p>
              )}
              {verifyError && (
                <p className="inline-error" role="alert">{verifyError}</p>
              )}
              <button
                type="button"
                className="secondary-action-compact"
                onClick={() => void runVerification()}
                disabled={checking}
              >
                {checking ? 'Checking…' : verification ? 'Re-check' : 'Verify this VTXO'}
              </button>
              <p className="verify-caveat">
                What this cannot show: the L1 funding output behind a received VTXO cannot be traced from anything
                in this system. A VTXO record carries no parent or transaction link, so there is no traced L1 funding
                output to display. This check confirms the VTXO is listed unspent on the daemon ledger and its transfer
                proofs link against the epoch chain. It does not recompute the HAT commitment and does not verify the
                IPA proof.
              </p>
            </section>
          )}

          {/* Owner */}
          <div className="vtxo-detail-item">
            <div className="vtxo-detail-header">
              <span>Owner (x-only public key)</span>
              {current.owner && (
                <button
                  type="button"
                  className="vtxo-inline-copy"
                  onClick={() => void copy(current.owner!, 'owner')}
                  aria-label="Copy owner pubkey"
                >
                  {copiedField === 'owner' ? <><Icon name="check" /> Copied</> : <><Icon name="copy" /> Copy Key</>}
                </button>
              )}
            </div>
            <code className="vtxo-mono-block">{current.owner || identity?.xOnly || 'Unknown owner'}</code>
          </div>

          {/* Creation Epoch & Height */}
          <VtxoDetailStep
            label="Creation Epoch / Height"
            value={
              current.height && current.height > 0 ? (
                <a
                  href={explorerBlockUrl(current.height)}
                  target="_blank"
                  rel="noreferrer"
                  style={{ color: 'var(--primary)', textDecoration: 'none' }}
                >
                  Epoch {current.height} ↗
                </a>
              ) : (
                'Pending commit'
              )
            }
            detail={current.height && current.height > 0 ? `CometBFT block height ${current.height}` : 'Not committed to a block yet'}
          />

          {/* Lock Status */}
          <VtxoDetailStep
            label="Lock Status"
            value={lockStatusText}
            detail={voided ? 'The backing was swept to your L1 settlement address when the vault exited; this note cannot be spent.' : current.locked ? 'Requires cooperative quorum multisig or unilateral exit to reclaim' : 'Freely transferable off-chain with BIP-340 Schnorr signature'}
          />

          {/* Expiry: P0 UX 2026-11-30. The mockup shows "expires 28d", but
              no expiry date exists anywhere in the live data (no field on
              the VTXO, the daemon, or core), so no number is invented here.
              A note ends when it is spent, or when its backing is swept. */}
          <VtxoDetailStep
            label="Expiry"
            value="No expiry date"
            detail="VTXOs carry no expiry date in the live data. A note ends when it is spent, or when its backing is swept to L1 by an exit."
          />

          {/* Lock Script */}
          <div className="vtxo-detail-item">
            <div className="vtxo-detail-header">
              <span>Lock Script</span>
              {current.script ? (
                <button
                  type="button"
                  className="vtxo-inline-copy"
                  onClick={() => void copy(current.script!, 'script')}
                  aria-label="Copy lock script"
                >
                  {copiedField === 'script' ? <><Icon name="check" /> Copied</> : <><Icon name="copy" /> Copy Script</>}
                </button>
              ) : null}
            </div>
            {current.script ? (
              <code className="vtxo-mono-block">{current.script}</code>
            ) : (
              <small style={{ color: 'var(--text-lo)', fontSize: '13px' }}>None (standard P2TR user leaf)</small>
            )}
          </div>

          {/* L1 Anchor Info */}
          <VtxoDetailStep
            label="L1 Anchor (Bitcoin Deposit)"
            value={l1AnchorText}
            detail={
              hasL1Anchor
                ? `Bitcoin L1 block anchor per INTEGRATION.md VTXOResponse`
                : getActiveNetwork() === 'regtest'
                ? `Regtest epochs run unanchored; BTCHeight / BTCTimestamp are 0 (docs/01-VERIFIED-API.md §16.6)`
                : `BTCHeight / BTCTimestamp are 0 (unanchored). L1 anchoring on this network is not yet verified by RIPCORD (docs/01-VERIFIED-API.md §16.6).`
            }
          />

          {/* Explorer Link */}
          <div className="vtxo-detail-item" style={{ paddingTop: '8px' }}>
            <a
              href={explorerVtxoUrl(String(current.id))}
              target="_blank"
              rel="noreferrer"
              className="action-btn"
              style={{ textDecoration: 'none', justifyContent: 'center', minHeight: '44px' }}
            >
              <span>View in {networkLabel()} Explorer</span>
              <span>↗</span>
            </a>
          </div>
        </div>

        <div className="proof-caveats" style={{ marginTop: '16px' }}>
          <p>
            <strong>{networkLabel()} Environment:</strong> VTXO commitments are verified by the live CometBFT quorum.
            {getActiveNetwork() === 'regtest'
              ? ' L1 block anchoring is unpopulated on regtest per verified daemon contract.'
              : ' L1 block anchoring fields are 0 in the current daemon build; anchoring on this network is not yet verified.'}
          </p>
        </div>
      </aside>
    </div>
  );
}

function VtxoDetailStep({ label, value, detail }: { label: string; value: ReactNode; detail: string }) {
  return (
    <div className="proof-step">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}
