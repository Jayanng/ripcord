import { useEffect, useState } from 'react';
import {
  assessOutstandingVtxos,
  describeOutstandingVtxos,
  hasKnownOutstanding,
  toCertificateLine,
  type OutstandingVtxosAssessment,
} from '@ripcord/core/vtxo-holders';
import type { OutstandingVtxosLine } from '@ripcord/core/exit-certificate';
import type { PaymentReceipt } from '@ripcord/core/types';

export interface OutstandingVtxosState {
  readonly assessment: OutstandingVtxosAssessment | null;
  readonly line: OutstandingVtxosLine | null;
  /** Plain-English line for the exit screen, empty until the check returns. */
  readonly description: string;
  readonly hasKnownOutstanding: boolean;
  readonly error: string;
  readonly loading: boolean;
}

const EMPTY: OutstandingVtxosState = {
  assessment: null,
  line: null,
  description: '',
  hasKnownOutstanding: false,
  error: '',
  loading: false,
};

/**
 * Outstanding-VTXO check for one vault (Fix 1, step 5). Read-only: one
 * daemon GET for the vault's locked VTXOs plus the wallet's local receipts.
 * A failed check reports an error and no data, never an empty "all clear".
 */
export function useOutstandingVtxos(args: {
  vaultAddress: string | undefined;
  ownerXOnly: string | undefined;
  baseUrl: string;
  receipts: readonly PaymentReceipt[];
  enabled: boolean;
}): OutstandingVtxosState {
  const { vaultAddress, ownerXOnly, baseUrl, receipts, enabled } = args;
  const [state, setState] = useState<OutstandingVtxosState>(EMPTY);

  useEffect(() => {
    if (!enabled || !vaultAddress || !ownerXOnly) {
      setState(EMPTY);
      return;
    }
    let cancelled = false;
    // Clear the previous assessment while the new one loads: showing the
    // old vault's line for a new vault would misattribute the amounts.
    setState({ ...EMPTY, loading: true });
    void (async () => {
      try {
        const assessment = await assessOutstandingVtxos({
          vaultAddress,
          ownerXOnly,
          baseUrl,
          receipts,
        });
        if (cancelled) return;
        setState({
          assessment,
          line: toCertificateLine(assessment),
          description: describeOutstandingVtxos(assessment),
          hasKnownOutstanding: hasKnownOutstanding(assessment),
          error: '',
          loading: false,
        });
      } catch (err) {
        if (cancelled) return;
        setState({
          ...EMPTY,
          error: err instanceof Error ? err.message : 'Outstanding-VTXO check failed.',
        });
      }
    })();
    return () => {
      cancelled = true;
    };
    // Receipts change after a send; re-check then so the note stays true.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, vaultAddress, ownerXOnly, baseUrl, receipts]);

  return state;
}
