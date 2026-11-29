import type { TachiNetwork } from '@ripcord/core';
import { setActiveNetwork } from '../lib/network-state';
import { scrollPhoneToTop } from '../lib/scroll';
import { SetupProgressStrip } from './SetupProgressStrip';

/**
 * Network selection — onboarding step 0 (user-mandated 2026-10-14): the user
 * picks TACHI REGTEST or TACHI SIGNET BEFORE any wallet, vault, or key exists.
 * The choice is stamped on the identity and every vault record at creation and
 * resolves every endpoint downstream (daemon, WSS, explorer, faucet, chain
 * guard). A wallet is bound to its network; the other network means a fresh
 * wallet ("Start over"), same as today's flows.
 *
 * Mockup presentation: one screen head, cards stacked vertically full width
 * (never side-by-side inside the 390px phone), one-line orange buttons,
 * Signet marked Recommended with a lime badge, Inter only.
 */
export function NetworkSelect({ onChoose, onBack }: { onChoose: (network: TachiNetwork) => void; onBack?: () => void }) {
  const choose = (network: TachiNetwork) => {
    setActiveNetwork(network);
    onChoose(network);
  };

  return (
    <section className="flow-screen netselect-screen">
      {/* Slim setup strip, not the tall 4-check card: same step number,
          orange bar and four step labels, so both network cards fit
          one phone screen with the mockup's 20px gaps. */}
      <SetupProgressStrip step={1} done={0} labels={false} />
      <div className="rc-screen-head">
        <p className="eyebrow">Step 1 · Network</p>
        <h2>Choose your network</h2>
      </div>

      <div className="netselect-grid">
        <article className="netselect-card">
          <div className="netselect-card-head">
            <h2>Tachi Signet</h2>
            <span className="rc-badge-rip">Recommended</span>
          </div>
          <ul>
            <li>Faucet: sign in with GitHub or X, 0.005 BTC per day</li>
            <li>Addresses look like <code>tb1…</code></li>
          </ul>
          <button type="button" className="test-pull" onClick={() => choose('signet')}>
            Use Tachi Signet
          </button>
        </article>

        <article className="netselect-card">
          <div className="netselect-card-head">
            <h2>Tachi Regtest</h2>
          </div>
          <ul>
            <li>Faucet: 0.5 BTC per address per day, no sign in</li>
            <li>Addresses look like <code>bcrt1…</code></li>
          </ul>
          <button type="button" className="test-pull" onClick={() => choose('regtest')}>
            Use Tachi Regtest
          </button>
        </article>
      </div>
      {/* There was no way back from this step. The link also pins to the
          bottom of the phone (see tokens.css), so the two cards no longer
          end 171px above the bottom on tall phones. */}
      {onBack && (
        <button type="button" className="link-action setup-back-link" onClick={() => { onBack(); scrollPhoneToTop(); }}>
          ← Back
        </button>
      )}
    </section>
  );
}
