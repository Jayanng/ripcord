import type { ReactNode } from 'react';
import { Header } from './Header';
import { TabBar, type AppTab } from './TabBar';
import { ToastStack } from './ToastStack';
import { useWallet } from '../context/WalletContext';

/**
 * Mockup phone shell: on desktop a left info panel plus a centred 390px
 * phone frame (radius 44px); on mobile the phone is full height, max 480px.
 * Header, scroll area and bottom nav all live inside the phone.
 */
export function Layout({
  children,
  tab,
  onTabChange,
  navVisible,
  onSearch,
}: {
  children: ReactNode;
  tab: AppTab;
  onTabChange: (tab: AppTab) => void;
  navVisible?: boolean;
  onSearch?: () => void;
}) {
  const wallet = useWallet();
  const showNav = navVisible ?? wallet.hasVault;

  return (
    <div className="rc-stage">
      <aside className="rc-info" aria-label="About Ripcord">
        <div className="rc-info-mark" aria-hidden="true">R</div>
        <h1>Proof before promise.</h1>
        <p>
          Ripcord is a self-custodial Bitcoin vault wallet for Tachi and
          TAURUS. Your keys never leave this device, and every balance and
          transfer carries cryptographic proof.
        </p>
        <ul>
          <li>5-of-7 vault, spendable VTXOs, instant off-chain transfers</li>
          <li>Unilateral exit back to Bitcoin L1, no one can stop it</li>
          <li>HAT and RIP proofs for every payment, verifiable on chain</li>
        </ul>
        <p className="rc-info-note">
          Tachi Signet. Test funds only, not mainnet, not production custody.
        </p>
      </aside>
      <div className="rc-phone">
        <Header active={tab} onChange={onTabChange} navVisible={showNav} onSearch={onSearch} />
        <main id="main" className="rc-scroll">
          {children}
        </main>
        <ToastStack />
        {showNav && <TabBar active={tab} onChange={onTabChange} navVisible={showNav} />}
      </div>
    </div>
  );
}
