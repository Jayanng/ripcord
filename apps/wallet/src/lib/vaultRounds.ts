import { getActiveNetwork } from './network-state';
import { vaultRecordKey } from '../context/WalletContext';
import type { useWallet } from '../context/WalletContext';
import type { VaultRecord } from '@ripcord/core/types';

/**
 * Derive the next vault round for a manual deposit (2026-12-07 manual
 * funding: each deposit is its own vault round, vault_id = H(funding_txid
 * || vout), so a funded vault cannot take a second deposit). Extracted from
 * VaultStatusCard.addVaultRound so the Fund screen and the Vault screen
 * start a round the same way, with one implementation.
 *
 * Returns the record to fund, plus whether it was freshly created. When a
 * still-pending (unfunded) record already sits at this address, the round
 * was already started: the existing record is returned, not a duplicate.
 */
export async function deriveNextVaultRound(
  wallet: ReturnType<typeof useWallet>,
): Promise<{ record: VaultRecord; created: boolean }> {
  if (!wallet.identity) throw new Error('Create an identity first, then fund the vault.');
  const [{ createVault }, { getQuorum }] = await Promise.all([
    import('@ripcord/core/vault'),
    import('@ripcord/core/quorum'),
  ]);
  const quorum = await getQuorum(wallet.daemonUrl, {
    allowInsecureHttp: wallet.daemonUrl.startsWith('http://127.0.0.1:') || wallet.daemonUrl.startsWith('http://localhost:'),
  });
  const derived = await createVault({
    network: getActiveNetwork(),
    nodePubkeys: quorum.nodePubkeys,
    csvBlocks: wallet.activeVault?.csvBlocks ?? 2,
    userKeyDescriptor: wallet.identity.userKeyDescriptor,
    threshold: quorum.threshold,
  });
  // Audit fix: the SAME address legitimately carries one record per funding
  // round (vault_id = H(funding outpoint)). A funded sibling is a previous
  // round - the new derived record IS the next round. Only a still-PENDING
  // (unfunded) record at this address means the round was already started.
  const pending = wallet.vaults.find(v => v.address === derived.address && !v.vaultIdHex);
  if (pending) return { record: pending, created: false };
  await wallet.addVault(derived);
  return { record: derived, created: true };
}

/** True when the record is already funded and registered, so a new deposit needs a fresh round. */
export function isVaultRoundFunded(vault: VaultRecord | null | undefined): boolean {
  return Boolean(vault && (vault.funding || vault.vaultIdHex) && (vault.registered || vault.vaultIdHex));
}
