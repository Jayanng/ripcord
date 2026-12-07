import { useState, type MouseEvent } from 'react';
import { truncate, formatSats, Icon } from './ui';
import type { VtxoRecordItem, VtxoProvenance } from '../lib/provenance';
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

export interface VtxoRowProps {
  vtxo: VtxoRecordItem;
  provenance: VtxoProvenance;
  onSelect: (vtxo: VtxoRecordItem) => void;
  /** True when the vault has exited: the note's backing was swept to L1, so
   * it is void, never Spendable, even though the daemon still lists it. */
  voided?: boolean;
  /** Multi-select for "Send selected": only spendable rows are selectable. */
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (vtxo: VtxoRecordItem) => void;
  /**
   * Fix 2: recipient-verification state. Shown only for received, live
   * VTXOs (the caller decides); deposit notes and spent notes carry none.
   */
  verificationBadge?: VerificationBadge;
}

export function VtxoRow({ vtxo, provenance, onSelect, voided, selectable, selected, onToggleSelect, verificationBadge }: VtxoRowProps) {
  const [copied, setCopied] = useState(false);

  const stateLabel = voided
    ? 'Void'
    : vtxo.spent
    ? 'Spent'
    : vtxo.locked
    ? 'Locked'
    : 'Spendable';

  const stateClass = voided || vtxo.spent
    ? 'chip-spent'
    : vtxo.locked
    ? 'chip-locked'
    : 'chip-spendable';

  const handleCopy = async (e: MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(vtxo.id);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      className={`vtxo-row ${voided || vtxo.spent ? 'spent' : vtxo.locked ? 'locked' : 'spendable'}`}
      onClick={() => onSelect(vtxo)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(vtxo);
        }
      }}
      aria-label={`VTXO ${truncate(vtxo.id, 8, 6)}, ${formatSats(vtxo.amountSats)}, ${stateLabel}, ${provenance.label}`}
    >
      {selectable && (
        <input
          type="checkbox"
          checked={Boolean(selected)}
          onChange={() => onToggleSelect?.(vtxo)}
          onClick={e => e.stopPropagation()}
          onKeyDown={e => e.stopPropagation()}
          aria-label={`Select VTXO ${truncate(vtxo.id, 8, 6)} for sending`}
          style={{ width: 20, height: 20, accentColor: 'var(--primary, #FA4B00)', flexShrink: 0, cursor: 'pointer' }}
        />
      )}
      <span className="rc-row-icon" aria-hidden="true">₿</span>
      <div className="vtxo-row-main">
        {/* Top row: Truncated ID with copy + Amount */}
        <div className="vtxo-row-top">
          <div className="vtxo-id-group">
            <span className="vtxo-id-text" title={vtxo.id}>
              {truncate(vtxo.id, 8, 6)}
            </span>
            <button
              type="button"
              className="vtxo-copy-btn"
              onClick={handleCopy}
              aria-label={`Copy VTXO ID ${vtxo.id}`}
              title="Copy full VTXO ID"
            >
              {copied ? <Icon name="check" /> : <Icon name="copy" />}
            </button>
          </div>
          <strong className="vtxo-amount">{formatSats(vtxo.amountSats)}</strong>
        </div>

        {/* Bottom row: Provenance line + State chip */}
        <div className="vtxo-row-bottom">
          <span className="vtxo-provenance-text" title={provenance.detail}>
            {provenance.label}
          </span>
          <span className="vtxo-row-chips">
            {verificationBadge && (
              <span className={`vtxo-state-chip ${VERIFICATION_BADGE_CLASS[verificationBadge]}`}>
                {VERIFICATION_BADGE_LABEL[verificationBadge]}
              </span>
            )}
            <span className={`vtxo-state-chip ${stateClass}`}>{stateLabel}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
