import type { TachiNetwork } from '@ripcord/core';
import { setActiveNetwork } from '../lib/network-state';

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
export function NetworkSelect({ onChoose }: { onChoose: (network: TachiNetwork) => void }) {
  const choose = (network: TachiNetwork) => {
    setActiveNetwork(network);
    onChoose(network);
  };

  return (
    <section className="flow-screen netselect-screen">
      {/* Mockup SetupGate progress, compact so the whole step fits one
          phone screen: orange bar plus the 4 real checks as a step
          strip (full labels live on the create screen, which reads
          1 of 4 once the network is chosen). Nothing is done yet at
          this step, so it reads Step 1 of 4. */}
      <div className="rc-card rc-setup-progress rc-setup-progress-compact">
        <div className="rc-card-head"><h3>Setup progress</h3><span className="rc-badge-rip">Step 1 of 4</span></div>
        <div className="rc-progress-track" aria-label="Setup progress, step 1 of 4"><div className="rc-progress-fill" style={{ width: '25%' }} /></div>
        <div className="rc-setup-steps" aria-label="Setup steps">
          <span className="rc-setup-step current" aria-label="Network confirmed, current step"><i>1</i>Network</span>
          <span className="rc-setup-step" aria-label="Backup phrase written down"><i>2</i>Backup</span>
          <span className="rc-setup-step" aria-label="Backup phrase confirmed"><i>3</i>Confirm</span>
          <span className="rc-setup-step" aria-label="Vault created"><i>4</i>Vault</span>
        </div>
      </div>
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
    </section>
  );
}
