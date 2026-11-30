import { useEffect, useState } from 'react';
import { OnboardingScreen } from './OnboardingScreen';
import { RecoveryScreen } from './RecoveryScreen';
import { wipeAllAppData } from '../lib/selfHeal';
import { scrollPhoneToTop } from '../lib/scroll';
import { useWallet } from '../context/WalletContext';

export type SetupTab = 'create' | 'recover';

/**
 * SetupGate, mockup style. The first screen a new user sees is the
 * mockup Onboarding screen: 64px logo, 27px headline, three lime check
 * rows, one orange primary button, one secondary button. No duplicated
 * header, no "SETUP GATE · LOCAL CUSTODY" eyebrow, no monospace labels,
 * no black primary button. The network picker and the create form live
 * behind "Create a new vault"; recovery lives behind "Recover from
 * mnemonic". Nothing about the create / recover logic changed.
 */
export function SetupGate({ initialTab, skipIntro, onBackToUnlock, onEnterWallet }: { initialTab?: SetupTab; skipIntro?: boolean; onBackToUnlock?: () => void; onEnterWallet?: () => void }) {
  const wallet = useWallet();
  const [tab, setTab] = useState<SetupTab>(() => {
    if (initialTab) return initialTab;
    if (typeof window !== 'undefined' && window.location.hash.toLowerCase().includes('recover')) {
      return 'recover';
    }
    return 'create';
  });
  // Mockup onboarding intro first; skip it when an identity already exists
  // (funding flow) so a returning user is never bounced back to marketing.
  // The intro is two screens (2026-11-29 fit fix): the headline screen,
  // then the three checks on their own screen. The checks card alone is
  // 253px, and stacking it on the intro pushed the intro 128px past one
  // phone height. Nothing was shrunk; the checks just moved.
  // skipIntro (P0 UX 2026-11-30): the locked-wallet Recover route opens
  // SetupGate straight at the recovery flow, never at the intro, because
  // a locked user already has a wallet and needs recovery, not marketing.
  const [step, setStep] = useState<'intro' | 'why' | 'flow'>(() => (skipIntro || wallet.identity ? 'flow' : 'intro'));

  useEffect(() => {
    const handleHash = () => {
      const h = window.location.hash.toLowerCase();
      if (h.includes('recover')) setTab('recover');
      else if (h.includes('create')) setTab('create');
    };
    window.addEventListener('hashchange', handleHash);
    return () => window.removeEventListener('hashchange', handleHash);
  }, []);

  const selectTab = (nextTab: SetupTab) => {
    setTab(nextTab);
    if (nextTab === 'create') setStep('intro');
    // A new step starts at its top: the phone's scroll area keeps the old
    // scrollTop otherwise, and the next screen lands mid-page.
    scrollPhoneToTop();
    window.location.hash = `#/${nextTab}`;
  };

  const [wiping, setWiping] = useState(false);
  const startFresh = async () => {
    const confirmed = window.confirm(
      'Start fresh? This deletes local wallets and app data on this device. Recovery phrases restore any wallet.',
    );
    if (!confirmed) return;
    setWiping(true);
    try {
      await wipeAllAppData();
    } finally {
      window.location.reload();
    }
  };

  const startFreshRow = (
    <p className="setup-fresh">
      Trouble with an old install?{' '}
      <button type="button" className="link-action" onClick={() => void startFresh()} disabled={wiping}>
        {wiping ? 'Wiping local data…' : 'Start fresh'}
      </button>
    </p>
  );

  if (tab === 'create' && step === 'intro') {
    return (
      <div className="setup-gate setup-intro">
        <img className="rc-logo-img" src="/ripcord-mark-light.svg" alt="" width="64" height="64" aria-hidden="true" />
        <h2 className="rc-headline">Your Bitcoin vault.<br />Your exit, always open.</h2>
        <p className="setup-intro-sub">
          Ripcord is a self-custodial 5-of-7 Taproot vault on Tachi and TAURUS.
          Five signers guard normal spending. Nobody can block your unilateral exit.
        </p>
        <button type="button" className="rc-btn-primary" onClick={() => { setStep('why'); scrollPhoneToTop(); }}>
          Create a new vault
        </button>
        <button type="button" className="rc-btn-secondary" onClick={() => selectTab('recover')}>
          Recover from mnemonic
        </button>
        <div className="setup-intro-footer">
          <p className="setup-intro-note">Runs on Tachi regtest and signet. Not mainnet, not production custody.</p>
          {startFreshRow}
        </div>
      </div>
    );
  }

  if (tab === 'create' && step === 'why') {
    return (
      <div className="setup-gate setup-intro">
        <div className="flow-heading">
          <p className="eyebrow">Why Ripcord</p>
          <h2>Three things that never change</h2>
          <p>Your keys, your proofs, and your way out, checked before you need them.</p>
        </div>
        <div className="rc-card">
          <div className="rc-checkrow"><span className="rc-check" aria-hidden="true">✓</span><span><strong>Keys never stored</strong><small>Your keys are derived when you sign, then gone</small></span></div>
          <div className="rc-checkrow"><span className="rc-check" aria-hidden="true">✓</span><span><strong>Proof before promise</strong><small>Every transfer carries HAT and RIP proofs</small></span></div>
          <div className="rc-checkrow"><span className="rc-check" aria-hidden="true">✓</span><span><strong>Exit checked in advance</strong><small>An Exit Readiness Certificate proves the way out works</small></span></div>
        </div>
        <div className="rc-stepnav">
          <button type="button" className="rc-btn-primary" onClick={() => { setStep('flow'); scrollPhoneToTop(); }}>
            Continue to choose a network
          </button>
          <button type="button" className="link-action setup-back-link" onClick={() => { setStep('intro'); scrollPhoneToTop(); }}>
            ← Back
          </button>
        </div>
      </div>
    );
  }

  // One screen per step (2026-11-29 fit fix): the create flow is its
  // own screens now, each with its own Back and its own Recover link,
  // so the subnav tabs, switch banner, Back link and start-fresh row
  // no longer stack underneath every step and push content off screen.
  // Recovery keeps the subnav, because its screens do not carry one.
  if (tab === 'create') {
    return <div className="setup-gate auth-container">
      <div className="setup-pane">
        <div className="setup-subpage">
          <OnboardingScreen
            onEnterWallet={onEnterWallet}
            onBackToIntro={() => { setStep('intro'); scrollPhoneToTop(); }}
            onRecover={() => selectTab('recover')}
          />
        </div>
      </div>
    </div>;
  }

  return <div className="setup-gate auth-container">
    {onBackToUnlock && (
      <div style={{ marginBottom: '12px' }}>
        <button type="button" className="link-action setup-back-link" onClick={onBackToUnlock}>
          ← Back to unlock
        </button>
      </div>
    )}
    {!onBackToUnlock && (
    <div className="subnav" role="tablist" aria-label="Setup mode">
      <button
        type="button"
        role="tab"
        aria-selected={false}
        className="subnav-btn"
        onClick={() => selectTab('create')}
      >
        Create wallet
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={true}
        className="subnav-btn active"
        onClick={() => selectTab('recover')}
      >
        Recover wallet
      </button>
    </div>
    )}
    <div className="setup-pane">
      <div className="setup-subpage">
        <RecoveryScreen onBack={onBackToUnlock ?? (() => selectTab('create'))} />
        {!onBackToUnlock && (
        <div className="setup-switch-banner">
          <span>Need to generate a fresh sovereign identity?</span>
          <button type="button" className="link-action" onClick={() => selectTab('create')}>
            ← Create new wallet
          </button>
        </div>
        )}
        {startFreshRow}
      </div>
    </div>
  </div>;
}
