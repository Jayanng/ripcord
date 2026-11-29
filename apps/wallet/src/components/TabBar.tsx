import { Icon } from './ui';

export type AppTab = 'wallet' | 'exit' | 'proofs' | 'activity';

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
  const tabs: AppTab[] = ['wallet', 'exit', 'proofs', 'activity'];
  return <nav className="tabbar" aria-label="Primary navigation">
    {tabs.map(tab => (
      <button
        key={tab}
        className={active === tab ? 'active' : ''}
        aria-current={active === tab ? 'page' : undefined}
        onClick={() => onChange(tab)}
      >
        <span className="tab-icon-pill"><Icon name={tab} /></span>
        {tab === 'wallet' ? 'Wallet' : tab === 'exit' ? 'Exit' : tab === 'proofs' ? 'Proofs' : 'Activity'}
      </button>
    ))}
  </nav>;
}
