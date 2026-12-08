import { useState, type ReactNode, type CSSProperties, type MouseEvent, type KeyboardEvent } from 'react';

export { formatSats } from '../lib/format';
export const truncate = (value: string, start = 8, end = 6) => value.length > start + end ? `${value.slice(0, start)}…${value.slice(-end)}` : value;
import { networkConfig, type TachiNetwork } from '@ripcord/core';
import { getActiveNetwork } from '../lib/network-state';

// Tachi-ledger explorer base for the ACTIVE wallet network (regtest and signet
// explorers are the same SPA on different hosts). Was a regtest constant; now
// derived so a signet wallet's links are signet links. Routing per id kind
// (tx hash / vtxo id / vault id / epoch) is identical on both explorers.
export const explorerBase = () => networkConfig(getActiveNetwork()).explorerBase;
export const explorerTxUrl = (txid: string, network?: TachiNetwork) =>
  `${network ? networkConfig(network).explorerBase : explorerBase()}/tx/${txid.toLowerCase()}`;
export const explorerBlockUrl = (heightOrHash: string | number) => `${explorerBase()}/epoch/${typeof heightOrHash === 'string' ? heightOrHash.toLowerCase() : heightOrHash}`;
export const explorerVaultUrl = (vaultId: string) => `${explorerBase()}/vaults/${vaultId}`;
export const explorerVtxoUrl = (vtxoId: string) => `${explorerBase()}/vtxo/${vtxoId}`;

export function L1Txid({
  txid,
  className = 'tx-link',
  children,
}: {
  txid: string;
  className?: string;
  children?: ReactNode;
}) {
  const [copied, setCopied] = useState(false);

  const handleClick = (e: MouseEvent<HTMLSpanElement>) => {
    e.stopPropagation();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(txid).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
    }, 1500);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(txid).catch(() => {});
      }
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
      }, 1500);
    }
  };

  return (
    <span
      role="button"
      tabIndex={0}
      className={className}
      style={{ cursor: 'pointer' }}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      title="Click to copy transaction id"
    >
      {copied ? (
        'copied!'
      ) : (
        children ?? (
          <>
            {truncate(txid, 14, 10)} <Icon name="copy" style={{ width: 14, height: 14 }} />
          </>
        )
      )}
    </span>
  );
}

export function Icon({
  name,
  className = 'icon',
  style,
}: {
  name: 'balance' | 'send' | 'receive' | 'fund' | 'activity' | 'ripcord' | 'shield' | 'close' | 'wallet' | 'exit' | 'proofs' | 'docs' | 'copy' | 'check' | 'settings';
  className?: string;
  style?: CSSProperties;
}) {
  const paths: Record<typeof name, ReactNode> = {
    wallet: <><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/></>,
    balance: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M16 10h5v4h-5a2 2 0 0 1 0-4Z"/></>,
    send: <><path d="M12 19V5M5 12l7-7 7 7"/></>,
    receive: <><path d="M12 5v14M19 12l-7 7-7-7"/></>,
    // Fund: an arrow down into a tray, the L1 balance moving into the vault.
    fund: <><path d="M12 3v10M7.5 8.5 12 13l4.5-4.5"/><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></>,
    exit: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></>,
    proofs: <><path d="M12 22s8-3.6 8-10V5l-8-3-8 3v7c0 6.4 8 10 8 10Z"/><path d="m9 11.5 2 2 4-4.5"/></>,
    activity: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3.5 2"/></>,
    docs: <><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5Z"/><path d="M6 6h10M6 10h10M6 14h6"/></>,
    ripcord: <><path d="M12 3v8M8 7l4 4 4-4"/><path d="M5 14h14v6H5z"/></>,
    shield: <><path d="M12 3 5 6v5c0 4.7 2.8 8 7 10 4.2-2 7-5.3 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/></>,
    close: <><path d="m6 6 12 12M18 6 6 18"/></>,
    copy: <><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></>,
    check: <><path d="M20 6 9 17l-5-5"/></>,
    settings: <><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></>,
  };
  return <svg className={className} style={style} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}
