import { useState } from 'react';
import { SendForm } from '../components/SendForm';

type SendRail = 'vtxo' | 'l1';

const RAILS: Array<{ id: SendRail; label: string; fullLabel: string }> = [
  { id: 'vtxo', label: 'VTXO', fullLabel: 'Send VTXO sats (instant, off-chain)' },
  { id: 'l1', label: 'L1', fullLabel: 'Send L1 sats (on-chain Bitcoin)' },
];

const RAIL_COPY: Record<SendRail, { title: string; guidance: string }> = {
  vtxo: {
    title: 'Send VTXO sats',
    guidance: 'Inputs are selected from the live daemon. Change returns to your own user key, never the vault address.',
  },
  l1: {
    title: 'Send L1 sats',
    guidance: 'Send plain Bitcoin on-chain to a native SegWit (bc1q) address, such as another Ripcord wallet’s L1 address. No vault needed, only an unlocked identity with an L1 balance. The fee is read live from the node.',
  },
};

export function SendScreen({ onBack }: { onBack?: () => void }) {
  // Default rail is VTXO, so the existing send behavior is preserved.
  const [rail, setRail] = useState<SendRail>('vtxo');
  const copy = RAIL_COPY[rail];
  return (
    <section className="flow-screen send-screen">
      {onBack && (
        <button
        type="button"
        className="rc-back"
        onClick={onBack}
        aria-label="Back to wallet"
      >
        ←
      </button>
      )}
      <div className="rc-screen-head">
        <h2>{copy.title}</h2>
        <p>{copy.guidance}</p>
      </div>
      <div className="receive-mode-tabs" role="tablist" aria-label="Send rail">
        {RAILS.map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={rail === item.id}
            className={`receive-mode-tab ${rail === item.id ? 'active' : ''}`}
            title={item.fullLabel}
            onClick={() => setRail(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <SendForm rail={rail} />
    </section>
  );
}
