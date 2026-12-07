import type { VaultRecord } from '@ripcord/core/types';

/**
 * The vault an exit acts on (2026-12-07, exit-wrong-vault).
 *
 * The wallet can hold several records: one funded round plus a fresh
 * unfunded round started for the next deposit. The home totals aggregate
 * funding across ALL records, but the Exit screen reads a single vault,
 * so it must read the funded one: an unfunded round has no funding
 * outpoint to exit, and showing "Not funded" for it while another record
 * holds the backing is wrong. The user's money is safe in the funded
 * record; only the screen was looking at the wrong record.
 *
 * The active record wins when it is funded; otherwise the most recently
 * created funded record; otherwise the active record itself, so a
 * genuinely unfunded wallet still shows the honest "Not funded" state.
 * Pure function, no store or network access, so it is safe to unit-test
 * and safe to call from every exit consumer.
 */
export function resolveExitVault(
  vaults: readonly VaultRecord[],
  activeVault: VaultRecord | null,
): VaultRecord | null {
  if (activeVault?.funding) return activeVault;
  const funded = vaults
    .filter(v => v.funding)
    .sort((a, b) => b.createdAt - a.createdAt);
  return funded[0] ?? activeVault;
}
