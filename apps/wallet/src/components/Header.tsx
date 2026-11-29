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
        </span>
        {navVisible && (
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
        )}
      </header>
      <div className="rc-testnet" role="note">
        {net} — test funds only, not mainnet.
      </div>
    </>
  );
}
