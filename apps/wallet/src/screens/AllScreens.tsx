import { useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { VtxoManagementCard } from '../components/VtxoManagementCard';
import { VaultStatusCard } from '../components/VaultStatusCard';
import { SentinelPanel } from '../components/SentinelPanel';
import { ConscienceSettings } from '../components/ConscienceSettings';
import { SearchDrawer } from '../components/SearchDrawer';
import { FaucetModal } from '../components/FaucetModal';
import { DocsScreen } from './DocsScreen';
import { ActivityScreen } from './ActivityScreen';
import { ExitCertificateCard } from '../components/ExitCertificateCard';
import { TruthRail } from '../components/TruthRail';
import { WhatYouDontManage } from '../components/WhatYouDontManage';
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
  | 'more'
  | 'certificate'
  | 'status'
  | 'custody'
  | 'screens'
  | 'activity';

const TITLES: Record<Exclude<ExtraScreen, 'screens'>, { title: string; sub: string }> = {
  vtxos: { title: 'VTXO management', sub: 'Every note your vault backs: spendable, locked and spent.' },
  vault: { title: 'Vault status', sub: 'Your 5-of-7 TAURUS vault: identity, funding and L1 anchors.' },
  sentinel: { title: 'Sentinel health', sub: 'Watch-only vault health: score, findings and alerts.' },
  conscience: { title: 'Spend conscience', sub: 'Your own rules for sends. A flagged send is logged, never blocked silently.' },
  search: { title: 'Search', sub: 'Find a transaction, block, VTXO or address on the Tachi chain.' },
  faucet: { title: 'Faucet', sub: 'Request test funds to your L1 settlement address.' },
  docs: { title: 'Docs', sub: 'Ripcord documentation.' },
  // The old "More" screen is the Settings screen now: the bottom nav
  // Settings tab and the home "More screens" card open the same content.
  more: { title: 'Settings', sub: 'Self-healing, display, vault tools and every screen.' },
  activity: { title: 'Activity', sub: 'Every movement, searchable and exportable.' },
  certificate: { title: 'Exit Readiness Certificate', sub: 'Four checks proving the unilateral exit works.' },
  status: { title: 'Live status', sub: 'Daemon, indexer and watchtower, checked live.' },
  custody: { title: 'Not your problem', sub: 'What Ripcord removes from custody.' },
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
  { id: 'settings', title: 'Settings', desc: 'Self-healing, display, vault tools and more.' },
  { id: 'status', title: 'Live status', desc: 'Daemon, indexer and watchtower, checked live.' },
  { id: 'custody', title: 'Not your problem', desc: 'What Ripcord removes from custody.' },
  { id: 'docs', title: 'Docs', desc: 'Ripcord documentation.' },
];

/**
 * Settings screen (2026-11-30): the old More screen, grouped with
 * section heads and one-line descriptions in the mockup hub style.
 * Same destinations as before, nothing invented, nothing removed.
 * Rendered by the bottom nav Settings tab and by the home
 * "More screens" card (extra screen 'more').
 */
export function SettingsScreen({ onOpen }: { onOpen: (screen: ExtraScreen) => void }) {
  const wallet = useWallet();
  const [checking, setChecking] = useState(false);
  const runHealthCheck = () => {
    setChecking(true);
    void Promise.resolve(wallet.refresh()).finally(() => setChecking(false));
  };
  const groups: Array<{ head: string; rows: Array<{ id: ExtraScreen; title: string; desc: string }> }> = [
    {
      head: 'Your vault',
      rows: [
        { id: 'vault', title: 'Vault status', desc: '5-of-7 quorum, funding and L1 anchors.' },
        { id: 'sentinel', title: 'Sentinel health', desc: 'Vault health score and findings.' },
        { id: 'status', title: 'Live status', desc: 'Daemon, indexer and watchtower, checked live.' },
      ],
    },
    {
      head: 'Your rules',
      rows: [
        { id: 'conscience', title: 'Spend conscience', desc: 'Your rules for sends.' },
        { id: 'custody', title: 'Not your problem', desc: 'What Ripcord removes from custody.' },
      ],
    },
    {
      head: 'Tools',
      rows: [
        { id: 'faucet', title: 'Faucet', desc: 'Request test funds.' },
        { id: 'docs', title: 'Docs', desc: 'Ripcord documentation.' },
        { id: 'screens', title: 'Review all screens', desc: 'Every Ripcord screen in one place.' },
      ],
    },
  ];
  return (
    <div>
      <div className="rc-card flat" aria-label="Self-healing">
        <div className="rc-card-head">
          <h3>Self-healing</h3>
          <span className="live-dot"><i aria-hidden="true" />Live</span>
        </div>
        <p className="rc-card-sub">
          Ripcord checks its own state on every launch and repairs stale
          caches and stuck sessions, so a bad deploy never strands your
          wallet.
        </p>
        <button type="button" className="rc-btn-secondary" onClick={runHealthCheck} disabled={checking}>
          {checking ? 'Checking…' : 'Check now'}
        </button>
      </div>

      <div className="rc-card" aria-label="Display unit">
        <div className="rc-card-head">
          <h3>Display unit</h3>
        </div>
        <p className="rc-card-sub">
          Display only. Data and sends stay in sats.
        </p>
        <div className="rc-pilltabs" role="group" aria-label="Display unit">
          <button
            type="button"
            className={`rc-pilltab ${wallet.displayUnit === 'sats' ? 'active' : ''}`}
            aria-pressed={wallet.displayUnit === 'sats'}
            onClick={() => wallet.setDisplayUnit('sats')}
          >
            sats
          </button>
          <button
            type="button"
            className={`rc-pilltab ${wallet.displayUnit === 'btc' ? 'active' : ''}`}
            aria-pressed={wallet.displayUnit === 'btc'}
            onClick={() => wallet.setDisplayUnit('btc')}
          >
            BTC
          </button>
        </div>
      </div>

      {groups.map(group => (
        <div key={group.head}>
          <h3 className="rc-settings-head">{group.head}</h3>
          <div className="rc-settings-list">
            {group.rows.map(row => (
              <button
                key={row.id}
                type="button"
                className="rc-hub-item"
                onClick={() => onOpen(row.id)}
              >
                <strong>{row.title}</strong>
                <span>{row.desc}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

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
                if (item.id === 'wallet' || item.id === 'exit' || item.id === 'proofs' || item.id === 'settings') {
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

  // Activity carries its own screen head, so it renders directly,
  // without the generic ScreenHead above it.
  if (screen === 'activity') {
    return <ActivityScreen />;
  }

  const meta = TITLES[screen];
  return (
    <div>
      <ScreenHead title={meta.title} sub={meta.sub} onBack={onBack} />
      {screen === 'vtxos' && (
        <VtxoManagementCard
          onSendSelected={amountSats => {
            // P0 UX: "Send selected" prefills Send with the chosen total
            // (Send restores this draft on mount); coin selection itself
            // stays automatic in core. Open Send via the wallet tab.
            try {
              sessionStorage.setItem('ripcord:send-draft', JSON.stringify({ amount: amountSats.toString() }));
            } catch {
              // Storage failing must not block navigation.
            }
            onTab('wallet');
            window.location.hash = '#/send';
          }}
        />
      )}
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
      {screen === 'more' && <SettingsScreen onOpen={onOpen} />}
      {screen === 'certificate' && <ExitCertificateCard />}
      {screen === 'status' && <TruthRail />}
      {screen === 'custody' && <WhatYouDontManage />}
      {screen === 'docs' && <DocsScreen />}
    </div>
  );
}
