import { useEffect, useState, useTransition } from 'react';
import { useWallet } from './context/WalletContext';
import { Layout } from './components/Layout';
import type { AppTab } from './components/TabBar';
import { SetupGate } from './screens/SetupGate';
import { UnlockScreen } from './screens/UnlockScreen';
import { WalletScreen } from './screens/WalletScreen';
import { ExitScreen } from './screens/ExitScreen';
import { ProofsScreen } from './screens/ProofsScreen';
import { ExtraScreenView, SettingsScreen, type ExtraScreen } from './screens/AllScreens';
import { WalletSkeleton } from './components/Skeleton';
import { scrollPhoneToTop } from './lib/scroll';

const EXTRA_SCREENS: ExtraScreen[] = ['vtxos', 'vault', 'rounds', 'requests', 'sentinel', 'conscience', 'search', 'faucet', 'more', 'certificate', 'status', 'activity', 'security'];

export function App() {
  const wallet = useWallet();
  const [tab, setTab] = useState<AppTab>('wallet');
  const [extra, setExtra] = useState<ExtraScreen | null>(null);
  const [, startTransition] = useTransition();
  const isBooting = wallet.bootState === 'checking';

  useEffect(() => {
    // 1. While the wallet state is booting, do not normalize routes or rewrite hash
    if (wallet.bootState === 'checking') {
      return;
    }

    const handleHash = () => {
      // Every route change starts at the top of the phone: the scroll
      // area keeps the previous screen's scrollTop otherwise, and the
      // next screen lands mid-page.
      scrollPhoneToTop();
      if (wallet.bootState === 'checking') return;

      const hash = window.location.hash.toLowerCase().replace('#/', '').replace('#', '');
      // Docs, custody and the all-screens hub were removed from the
      // app 2026-11-30 (Johnson's order); a stale #/docs, #/custody or
      // #/screens hash falls through to the wallet below. The full
      // docs still live at /docs, linked from the landing page.

      // 2. Only AFTER boot completes: if zero vaults -> gate (preserve #/recover in recovery flow)
      if (!wallet.hasVault) {
        if (hash === 'recover' || hash.startsWith('recover')) {
          setTab('wallet');
          return;
        }
        if (
          hash === 'activity' ||
          hash === 'proofs' ||
          hash === 'exit' ||
          hash === 'settings' ||
          hash === 'wallet' ||
          hash === 'send' ||
          hash === 'receive' ||
          hash === 'fund' ||
          hash === 'balance' ||
          hash === ''
        ) {
          window.location.hash = '#/create';
        }
        setTab('wallet');
        return;
      }

      // 3. Vault exists -> restore intended route or wallet default
      // Activity is an extra screen now, not a tab: it is reached from
      // the home pill tab and "See all activity", via the EXTRA_SCREENS
      // branch below. Settings is the fourth bottom tab.
      if (hash === 'settings') {
        setTab('settings');
        setExtra(null);
      } else if (hash === 'proofs') {
        setTab('proofs');
        setExtra(null);
      } else if (hash === 'exit') {
        setTab('exit');
        setExtra(null);
      } else if (
        // Every WalletScreen subview route must be listed here: an
        // unlisted hash falls into the else below, which rewrites it to
        // #/wallet and yanks the subview back to home. That is the
        // 2026-12-07 Fund flicker: 'fund' was missing, so tapping Fund
        // flashed the Fund screen and snapped back to home.
        hash === 'wallet' ||
        hash === 'send' ||
        hash === 'receive' ||
        hash === 'fund' ||
        hash === 'balance'
      ) {
        setTab('wallet');
        setExtra(null);
      } else if ((EXTRA_SCREENS as string[]).includes(hash)) {
        setTab('wallet');
        setExtra(hash as ExtraScreen);
      } else if (hash === 'create' || hash === 'recover' || hash === '') {
        setTab('wallet');
        setExtra(null);
        window.location.hash = '#/wallet';
      } else {
        setTab('wallet');
        setExtra(null);
        window.location.hash = '#/wallet';
      }
    };

    handleHash();
    window.addEventListener('hashchange', handleHash);
    return () => window.removeEventListener('hashchange', handleHash);
  }, [wallet.bootState, wallet.hasVault]);

  const handleTabChange = (nextTab: AppTab) => {
    if (!wallet.hasVault) {
      setTab('wallet');
      setExtra(null);
      window.location.hash = '#/create';
      return;
    }
    startTransition(() => {
      setTab(nextTab);
      setExtra(null);
    });
    window.location.hash = `#/${nextTab}`;
  };

  const openExtra = (screen: ExtraScreen) => {
    setTab('wallet');
    setExtra(screen);
    window.location.hash = `#/${screen}`;
  };

  const closeExtra = () => {
    setExtra(null);
    window.location.hash = '#/wallet';
  };

  const navVisible = !isBooting && wallet.hasVault;
  // Locked: vault records exist but the in-memory keys are gone (page
  // reloaded / browser restarted). Show the lock screen instead of a
  // zero-balance wallet; unlocking re-derives the identity.
  const locked = wallet.hasVault && !wallet.identity;
  // P0 UX 2026-11-30: Unlock had no route to recovery, so a locked user
  // with the wrong phrase had nowhere to go. The Recover link opens the
  // recovery flow straight past the intro.
  const [unlockRecover, setUnlockRecover] = useState(false);

  return (
    <Layout tab={tab} onTabChange={handleTabChange} navVisible={navVisible && !locked} onSearch={() => openExtra('search')}>
      {isBooting ? (
        <WalletSkeleton />
      ) : locked ? (
        unlockRecover ? (
          <SetupGate
            initialTab="recover"
            skipIntro
            onBackToUnlock={() => setUnlockRecover(false)}
            onEnterWallet={() => { setUnlockRecover(false); handleTabChange('wallet'); }}
          />
        ) : (
          <UnlockScreen onRecover={() => setUnlockRecover(true)} />
        )
      ) : navVisible ? (
        extra ? (
          <ExtraScreenView screen={extra} onBack={closeExtra} onOpen={openExtra} onTab={handleTabChange} />
        ) : tab === 'settings' ? (
          <SettingsScreen onOpen={openExtra} />
        ) : tab === 'proofs' ? (
          <ProofsScreen />
        ) : tab === 'exit' ? (
          <ExitScreen />
        ) : (
          <WalletScreen
            onExit={() => handleTabChange('exit')}
            onProofs={() => handleTabChange('proofs')}
            onActivity={() => openExtra('activity')}
            onOpen={openExtra}
          />
        )
      ) : extra === 'search' ? (
        // Mockup topbar always shows the search button, even before a
        // vault exists, so the search screen must open from SetupGate too.
        <ExtraScreenView screen="search" onBack={closeExtra} onOpen={openExtra} onTab={handleTabChange} />
      ) : (
        <SetupGate onEnterWallet={() => handleTabChange('wallet')} />
      )}
    </Layout>
  );
}
