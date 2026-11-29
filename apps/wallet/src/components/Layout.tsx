import type { ReactNode } from 'react';
import { Header } from './Header';
import { TabBar, type AppTab } from './TabBar';
import { ToastStack } from './ToastStack';
import { useWallet } from '../context/WalletContext';

/**
 * Mockup phone shell: a single centred 390px phone frame on desktop,
 * full height max 480px on mobile. No side info panel on /app: the live
 * check showed the landing column next to the phone reads as a split
 * landing page, not a wallet. The landing lives only at /landing.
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
