import type { AppTab } from './TabBar';
import { useWallet } from '../context/WalletContext';
import { truncate } from './ui';
import { networkLabel, networkShortLabel } from '../lib/network-state';

/**
 * Mockup topbar: account button with the real Ripcord mark (34px, from
 * /ripcord-mark-light.svg, the white-tile version of the mark so the
 * orange cord shows clearly, never a placeholder letter), short network pill
 * ("Signet", not "Tachi Signet"), search icon. No wordmark, no sats/BTC
 * toggle, no GitHub link. The amber testnet warning bar was removed
 * totally on Johnson's order 2026-11-30: it appears on no screen at
 * all. The Signet pill stays. Before an identity exists the account
 * line reads "No wallet yet" in Inter, never a monospace "No identity
 * yet".
 */
export function Header({
  active,
  onChange,
  navVisible = true,
  onSearch,
  locked = false,
}: {
  active: AppTab;
  onChange: (tab: AppTab) => void;
  navVisible?: boolean;
  onSearch?: () => void;
  /** Vault records exist but the keys are gone: the wallet is locked, not missing. */
  locked?: boolean;
}) {
  const wallet = useWallet();
  // While locked there is no identity, but the stored vault's own user
  // address is still known, so the header names the locked wallet
  // instead of saying "No wallet yet" for a wallet that already exists.
  const lockedAddress = wallet.activeVault?.userKeyDescriptor.address
    ?? wallet.vaults[0]?.userKeyDescriptor.address
    ?? '';
  const address = wallet.identity?.userAddress ?? lockedAddress;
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
          <img className="rc-avatar-img" src="/ripcord-mark-light.svg" alt="" width="34" height="34" aria-hidden="true" />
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
        {/* Search is not live while the wallet is locked: there is no
            loaded wallet to search. It stays available during setup. */}
        {!locked && (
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
    </>
  );
}
