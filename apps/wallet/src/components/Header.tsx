import type { AppTab } from './TabBar';
import { useWallet } from '../context/WalletContext';
import { truncate } from './ui';
import { networkLabel } from '../lib/network-state';

/**
 * Mockup topbar: account button with conic-gradient avatar, network pill,
 * search icon, and the amber testnet bar underneath. No wordmark, no
 * sats/BTC toggle, no GitHub link.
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

  return (
    <>
      <header className="rc-topbar">
        <button
          type="button"
          className="rc-account"
          aria-label="Main Vault account"
          onClick={() => onChange('wallet')}
        >
          <span className="rc-avatar" aria-hidden="true">R</span>
          <span>
            <span className="rc-account-name">Main Vault</span>
            <span className="rc-account-addr">
              {address ? truncate(address, 6, 4) : 'No identity yet'}
            </span>
          </span>
        </button>
        <span className="rc-netpill" title={`Network: ${net}`}>
          <i aria-hidden="true" />
          {net}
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
        Tachi {net}. Test funds only, not mainnet, not production custody.
      </div>
    </>
  );
}
