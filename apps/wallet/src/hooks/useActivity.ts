import { useWallet } from '../context/WalletContext';
export function useActivity() {
  const { activity, receipts, indexerStatus, identity, activeVault, liveVtxos, spentVtxos, vtxoSnapshotLoaded, verifications, vaults } = useWallet();
  return { activity, receipts, indexerStatus, identity, activeVault, liveVtxos, spentVtxos, vtxoSnapshotLoaded, verifications, vaults };
}
