import { Icon } from './ui';

// Bottom nav (2026-11-30): Exit, Proofs, Settings. Wallet used to be
// the first tab, but Johnson removed it 2026-11-30: the wallet home
// screen stays reachable by tapping the Ripcord logo / Main Vault
// account button in the topbar, which navigates to the wallet tab.
// Activity used to be the fourth tab, but it is already on wallet
// home as a pill tab, so the tab was a duplicate. Activity is an
// extra screen now, reached from the home pill tab and from
// "See all activity".
export type AppTab = 'wallet' | 'exit' | 'proofs' | 'settings';

export function TabBar({
  active,
  onChange,
  navVisible = true,
}: {
  active: AppTab;
  onChange: (tab: AppTab) => void;
  navVisible?: boolean;
}) {
  if (!navVisible) return null;
  const tabs: AppTab[] = ['exit', 'proofs', 'settings'];
  return <nav className="tabbar" aria-label="Primary navigation">
    {tabs.map(tab => (
      <button
        key={tab}
        className={active === tab ? 'active' : ''}
        aria-current={active === tab ? 'page' : undefined}
        onClick={() => onChange(tab)}
      >
        <span className="tab-icon-pill"><Icon name={tab} /></span>
        {tab === 'exit' ? 'Exit' : tab === 'proofs' ? 'Proofs' : 'Settings'}
      </button>
    ))}
  </nav>;
}
