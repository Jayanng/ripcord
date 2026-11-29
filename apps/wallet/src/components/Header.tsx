import { useEffect, useState } from 'react';
import type { AppTab } from './TabBar';
import { useWallet } from '../context/WalletContext';
import { truncate } from './ui';
import { networkLabel, networkShortLabel } from '../lib/network-state';

/**
 * Mockup topbar: account button with conic-gradient avatar (white inner
 * disc, orange R, as in the mockup), short network pill ("Signet", not
 * "Tachi Signet"), search icon, and a single-line amber testnet bar.
 * No wordmark, no sats/BTC toggle, no GitHub link. Before an identity
 * exists the account line reads "No wallet yet" in Inter, never a
 * monospace "No identity yet".
 */
export function Header({
  active,
  onChange,
  navVisible = true,
  onSearch,
}: {
  active: AppTab;
  onChange: (tab: AppTab) => void;
  navVisible?: boolean;
  onSearch?: () => void;
}) {
  const wallet = useWallet();
  const address = wallet.identity?.userAddress ?? '';
  const net = networkLabel();
  const short = networkShortLabel();
  // The amber testnet bar shows ONLY on the wallet home screen. The
  // network pill above already says Signet on every screen, so the bar
  // everywhere else was duplicated noise that also ate 40-60px of every
  // screen. Wallet home is exactly hash #/wallet with an identity: the
  // setup screens have no identity, Send/Receive are #/send and
  // #/receive, and every extra screen carries its own hash.
  const [hash, setHash] = useState(() => window.location.hash.toLowerCase());
  useEffect(() => {
    const onHash = () => setHash(window.location.hash.toLowerCase());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const showTestnet = Boolean(wallet.identity) && hash === '#/wallet';

  return (
    <>
      <header className="rc-topbar">
        <button
          type="button"
          className="rc-account"
          aria-label="Main Vault account"
          onClick={() => onChange('wallet')}
        >
          <span className="rc-avatar" aria-hidden="true"><span>R</span></span>
          <span>
            <span className="rc-account-name">Main Vault</span>
            <span className={address ? 'rc-account-addr' : 'rc-account-addr rc-account-addr-empty'}>
              {address ? truncate(address, 6, 4) : 'No wallet yet'}
            </span>
          </span>
        </button>
        <span className="rc-netpill" title={`Network: ${net}`}>
          <i aria-hidden="true" />
          {short}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </span>
        <button
          type="button"
          className="rc-iconbtn"
          aria-label="Search"
          onClick={() => onSearch?.()}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </button>
      </header>
      {showTestnet && (
        <div className="rc-testnet" role="note">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /></svg>
          <span>{net} — test funds only, not mainnet.</span>
        </div>
      )}
    </>
  );
}
