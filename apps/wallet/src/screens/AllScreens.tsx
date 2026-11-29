import { useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { VtxoManagementCard } from '../components/VtxoManagementCard';
import { VaultStatusCard } from '../components/VaultStatusCard';
import { SentinelPanel } from '../components/SentinelPanel';
import { ConscienceSettings } from '../components/ConscienceSettings';
import { SearchDrawer } from '../components/SearchDrawer';
import { FaucetModal } from '../components/FaucetModal';
import { DocsScreen } from './DocsScreen';
import { loadConscienceSettings, saveConscienceSettings } from '../lib/conscience';
import type { AppTab } from '../components/TabBar';

export type ExtraScreen =
  | 'vtxos'
  | 'vault'
  | 'sentinel'
  | 'conscience'
  | 'search'
  | 'faucet'
  | 'docs'
  | 'screens';

const TITLES: Record<Exclude<ExtraScreen, 'screens'>, { title: string; sub: string }> = {
  vtxos: { title: 'VTXO management', sub: 'Every note your vault backs: spendable, locked and spent.' },
  vault: { title: 'Vault status', sub: 'Your 5-of-7 TAURUS vault: identity, funding and L1 anchors.' },
  sentinel: { title: 'Sentinel health', sub: 'Watch-only vault health: score, findings and alerts.' },
  conscience: { title: 'Spend conscience', sub: 'Your own rules for sends. A flagged send is logged, never blocked silently.' },
  search: { title: 'Search', sub: 'Find a transaction, block, VTXO or address on the Tachi chain.' },
  faucet: { title: 'Faucet', sub: 'Request test funds to your L1 settlement address.' },
  docs: { title: 'Docs', sub: 'Ripcord documentation.' },
};

function ScreenHead({ title, sub, onBack }: { title: string; sub: string; onBack: () => void }) {
  return (
    <div className="rc-screen-head">
      <button type="button" className="rc-back" aria-label="Back" onClick={onBack}>←</button>
      <h2>{title}</h2>
      <p>{sub}</p>
    </div>
  );
}

function ConscienceScreen() {
  const [settings, setSettings] = useState(() => loadConscienceSettings());
  return (
    <ConscienceSettings
      settings={settings}
      onChange={next => {
        setSettings(next);
        saveConscienceSettings(next);
      }}
    />
  );
}

function FaucetScreen({ onBack }: { onBack: () => void }) {
  const wallet = useWallet();
  if (!wallet.identity) {
    return <p className="rc-card-sub">Create an identity first, then the faucet can fund your L1 address.</p>;
  }
  return (
    <FaucetModal
      address={wallet.identity.l1Address}
      onClose={onBack}
      onConfirmed={() => onBack()}
    />
  );
}

const HUB_ITEMS: Array<{ id: ExtraScreen | AppTab; title: string; desc: string }> = [
  { id: 'wallet', title: 'Wallet home', desc: 'Balance, actions, VTXOs and exit readiness.' },
  { id: 'vtxos', title: 'VTXO management', desc: 'Spendable, locked and spent notes.' },
  { id: 'vault', title: 'Vault status', desc: '5-of-7 quorum, funding and L1 anchors.' },
  { id: 'sentinel', title: 'Sentinel health', desc: 'Vault health score and findings.' },
  { id: 'conscience', title: 'Spend conscience', desc: 'Your rules for sends.' },
  { id: 'search', title: 'Search', desc: 'Find any tx, block, VTXO or address.' },
  { id: 'faucet', title: 'Faucet', desc: 'Request test funds.' },
  { id: 'exit', title: 'Exit', desc: 'Refund or unilateral exit to L1.' },
  { id: 'proofs', title: 'Proofs', desc: 'HAT and RIP evidence for every payment.' },
  { id: 'activity', title: 'Activity', desc: 'Every movement, searchable and exportable.' },
  { id: 'docs', title: 'Docs', desc: 'Ripcord documentation.' },
];

/**
 * Mockup All Screens hub plus the extra screens that used to stack on
 * home: VTXOs, Vault, Sentinel, Conscience, Search, Faucet, Docs.
 * Each one reuses the existing function; only the layout is new.
 */
export function ExtraScreenView({
  screen,
  onBack,
  onOpen,
  onTab,
}: {
  screen: ExtraScreen;
  onBack: () => void;
  onOpen: (screen: ExtraScreen) => void;
  onTab: (tab: AppTab) => void;
}) {
  if (screen === 'screens') {
    return (
      <div>
        <ScreenHead title="All screens" sub="Every Ripcord screen in one place. Tap one to open it." onBack={onBack} />
        <div className="rc-hub-grid">
          {HUB_ITEMS.map(item => (
            <button
              key={item.id}
              type="button"
              className="rc-hub-item"
              onClick={() => {
                if (item.id === 'wallet' || item.id === 'exit' || item.id === 'proofs' || item.id === 'activity') {
                  onTab(item.id);
                } else {
                  onOpen(item.id as ExtraScreen);
                }
              }}
            >
              <strong>{item.title}</strong>
              <span>{item.desc}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  const meta = TITLES[screen];
  return (
    <div>
      <ScreenHead title={meta.title} sub={meta.sub} onBack={onBack} />
      {screen === 'vtxos' && <VtxoManagementCard />}
      {screen === 'vault' && <VaultStatusCard />}
      {screen === 'sentinel' && <SentinelPanel />}
      {screen === 'conscience' && <ConscienceScreen />}
      {screen === 'search' && (
        <>
          <SearchDrawer />
          <p className="rc-card-sub" style={{ marginTop: 12 }}>
            Tip: press Ctrl+K or / anywhere in the wallet to open search.
          </p>
        </>
      )}
      {screen === 'faucet' && <FaucetScreen onBack={onBack} />}
      {screen === 'docs' && <DocsScreen />}
    </div>
  );
}
