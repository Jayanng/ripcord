import { verificationBadgeFor, type ReceivedVtxoVerification } from '@ripcord/core/recipient-verification';
import type { PaymentReceipt } from '@ripcord/core/types';
import type { VtxoRecordItem } from './provenance';

export type VerificationBadge = 'verified' | 'failed' | 'unverified';

/** Badge state for one VTXO id from the cached verification records. */
export function verificationBadgeByVtxoId(
  records: readonly ReceivedVtxoVerification[],
  vtxoId: string,
): VerificationBadge {
  const record = records.find(item => item.vtxoId.toLowerCase() === vtxoId.toLowerCase());
  return verificationBadgeFor(record);
}

/** Badge state for one transfer tx hash (the Activity receipt row carries
 *  no VTXO id; the verification record keeps the tx hash it checked). */
export function verificationBadgeByTxHash(
  records: readonly ReceivedVtxoVerification[],
  txHash: string,
): VerificationBadge {
  const record = records.find(item => item.txHash?.toLowerCase() === txHash.toLowerCase());
  return verificationBadgeFor(record);
}

/**
 * The live VTXO a receipt delivered, if it is still listed: same amount at
 * the receipt's epoch. A receipt whose VTXO has since been spent has no
 * live row, so the Activity receipt row falls back to no badge rather than
 * guessing.
 */
export function findLiveVtxoForReceipt(
  receipt: PaymentReceipt,
  liveVtxos: readonly VtxoRecordItem[],
): VtxoRecordItem | undefined {
  if (receipt.epoch <= 0) return undefined;
  return liveVtxos.find(
    vtxo => vtxo.amountSats === receipt.amountSats && (vtxo.height ?? 0) === receipt.epoch,
  );
}
