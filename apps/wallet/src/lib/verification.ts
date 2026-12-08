import { verificationBadgeFor, type ReceivedVtxoVerification } from '@ripcord/core/recipient-verification';

export type VerificationBadge = 'verified' | 'failed' | 'unverified';

/** Badge state for one VTXO id from the cached verification records. */
export function verificationBadgeByVtxoId(
  records: readonly ReceivedVtxoVerification[],
  vtxoId: string,
): VerificationBadge {
  const record = records.find(item =>
    Boolean(item) && typeof item.vtxoId === 'string'
    && item.vtxoId.toLowerCase() === vtxoId.toLowerCase(),
  );
  return verificationBadgeFor(record);
}

/** Badge state for one transfer tx hash (the Activity receipt row carries
 *  no VTXO id; the verification record keeps the tx hash it checked). */
export function verificationBadgeByTxHash(
  records: readonly ReceivedVtxoVerification[],
  txHash: string,
): VerificationBadge {
  const record = records.find(item =>
    Boolean(item) && typeof item.txHash === 'string'
    && item.txHash.toLowerCase() === txHash.toLowerCase(),
  );
  return verificationBadgeFor(record);
}
