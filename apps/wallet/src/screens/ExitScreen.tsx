import { useState } from 'react';
import { ExitRing } from '../components/ExitRing';
import { RipcordPanel } from '../components/RipcordPanel';
import { RefundPanel } from '../components/RefundPanel';

/**
 * Mockup Exit screen, one screen per exit path (2026-11-29 fit fix).
 * The old screen stacked the head, amber warning, ring, both exit
 * panels and the certificate into one long scroll. Now it is three
 * pill-tab screens: Refund, Unilateral exit (ring + dry-run + hold
 * to exit), and Certificate. All exit logic lives in the panels,
 * untouched; only which panel is on screen changed.
 */
export function ExitScreen() {
  const [view, setView] = useState<'refund' | 'ripcord' | 'cert'>('refund');
  const [ripcordTab, setRipcordTab] = useState<'exit' | 'details'>('exit');
  return (
    <section className="exit-section">
      <div className="rc-screen-head">
        <h2>Exit to Bitcoin L1</h2>
        <p>
          Two ways out. Both are yours. The fast refund asks the 5-of-7
          quorum to co-sign and settles now. The sovereign exit needs
          nobody, just the timelock to mature.
        </p>
      </div>
      <div className="rc-pilltabs" role="tablist" aria-label="Exit options">
        {([['refund', 'Refund'], ['ripcord', 'Unilateral exit'], ['cert', 'Certificate']] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            className={`rc-pilltab ${view === id ? 'active' : ''}`}
            onClick={() => setView(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {view === 'refund' && (
        <div className="rc-amber" role="note">
          <strong>Test funds only</strong>
          This exit moves real testnet sats on Tachi. Nothing here touches
          mainnet, and the exit is final once it is broadcast.
        </div>
      )}
      {view === 'refund' && (
        <div className="exit-console">
          <RefundPanel />
        </div>
      )}
      {view === 'ripcord' && (
        <>
          {ripcordTab === 'exit' && (
            <div style={{ marginBottom: '12px' }}>
              <ExitRing />
            </div>
          )}
          <div className="rc-pilltabs" role="tablist" aria-label="Unilateral exit sections" style={{ marginBottom: 12 }}>
            {([['exit', 'Exit'], ['details', 'Details']] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={ripcordTab === id} className={`rc-pilltab ${ripcordTab === id ? 'active' : ''}`} onClick={() => setRipcordTab(id)}>{label}</button>
            ))}
          </div>
          <div className="exit-console">
            <RipcordPanel view={ripcordTab} />
          </div>
        </>
      )}
      {view === 'cert' && (
        <div className="rc-card" aria-label="Exit certificate">
          <button type="button" className="rc-linkrow" onClick={() => { window.location.hash = '#/certificate'; }}>
            Exit Readiness Certificate <span aria-hidden="true">→</span>
          </button>
        </div>
      )}
    </section>
  );
}
