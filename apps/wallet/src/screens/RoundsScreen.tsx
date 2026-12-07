import { useCallback, useEffect, useRef, useState } from 'react';
import { useWallet, vaultRecordKey } from '../context/WalletContext';
import { deriveNextVaultRound } from '../lib/vaultRounds';
import { formatSats } from '../lib/format';
import { truncate, L1Txid, explorerVaultUrl } from '../components/ui';
import { composeFlowErrorMessage } from '@ripcord/core/lifecycle';
import type { ExitReadiness, VaultRecord } from '@ripcord/core/types';

/**
 * One screen for all vault rounds (fix 4, 2026-12-07).
 *
 * A "round" here is Ripcord's own term: one deposit is its own vault
 * record (vault_id = H(funding_txid || vout)). Tachi has no ASP rounds,
 * so this is a view over the local vault records, not a daemon round
 * list. Read-only, except for the existing round switching: tapping a
 * round calls the same selectVault the Vault status switcher uses, in
 * place, with no navigation. Exit cannot break from switching: the
 * exit vault is the funded record (resolveExitVault), not the selection.
 *
 * Per-round maturity comes from core's inspectExitMaturity, which is
 * read-only and needs no identity or signer. Each round's check runs
 * in its own try/catch: a failed check shows as "Could not check" for
 * that round only, never as a pass and never blanking the screen.
 */

type Maturity = ExitReadiness | null;

function maturityLabel(maturity: Maturity | undefined): string {
  if (maturity === undefined) return 'Checking…';
  if (maturity === null) return 'Could not check';
  switch (maturity.status) {
    case 'live':
      return 'Exit ready';
    case 'maturing': {
      const remaining = maturity.confirmationsRemaining;
      return `Exit matures in ${remaining} block${remaining === 1 ? '' : 's'} · ${maturity.confirmations} of ${maturity.requiredConfirmations} confirmations`;
    }
    case 'unfunded':
      return 'Awaiting deposit';
    case 'spent':
      return 'Spent';
    default:
      return 'Could not check';
  }
}

function recordState(vault: VaultRecord, maturity: Maturity | undefined): string {
  if (maturity && maturity.status === 'spent') return 'Spent';
  if (vault.registered) return 'Registered';
  if (vault.funding) return 'Funded';
  return 'Pending';
}

function createdLabel(createdAt: number): string {
  // createdAt is milliseconds (createVault stamps Date.now()). A finite
  // positive value outside the Date range still yields an Invalid Date,
  // which formats as the literal "Invalid Date", so guard that too.
  const date = new Date(createdAt);
  if (!Number.isFinite(createdAt) || createdAt <= 0 || Number.isNaN(date.getTime())) return 'Unknown';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function RoundsScreen() {
  const wallet = useWallet();
  const [maturityByKey, setMaturityByKey] = useState<Record<string, Maturity>>({});
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checkTick, setCheckTick] = useState(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Signature of the fields inspectExitMaturity reads (audit fix): the
  // record key alone does not change when funding or csvBlocks change
  // in place, so the check callback must depend on the values, not
  // just the keys.
  const maturitySig = wallet.vaults
    .map(v => [vaultRecordKey(v), v.funding?.txid ?? '', v.funding?.vout ?? '', v.funding?.valueSats.toString() ?? '', v.csvBlocks].join(':'))
    .join(',');

  const checkAll = useCallback(async () => {
    const vaults = wallet.vaults;
    if (vaults.length === 0) return;
    setChecking(true);
    try {
      const { inspectExitMaturity } = await import('@ripcord/core/exit');
      const results = await Promise.all(
        vaults.map(async vault => {
          try {
            const maturity = await inspectExitMaturity(vault, wallet.baseUrl);
            return [vaultRecordKey(vault), maturity] as const;
          } catch {
            // One round's failed check must not take down the others,
            // and must never read as a pass: null means "could not check".
            return [vaultRecordKey(vault), null] as const;
          }
        }),
      );
      if (!mountedRef.current) return;
      setMaturityByKey(Object.fromEntries(results));
    } finally {
      if (mountedRef.current) setChecking(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maturitySig, wallet.baseUrl]);

  useEffect(() => {
    void checkAll();
  }, [checkAll, checkTick]);

  // Live confirmations move: re-check every 30 s while open, the same
  // cadence as the context maturity poller for the exit vault.
  useEffect(() => {
    const timer = window.setInterval(() => setCheckTick(tick => tick + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Start another deposit round: the same helper and the same selection
  // the Vault status switcher uses. Funding still starts from the
  // Vault/Fund flow; nothing auto-starts here.
  const startRound = async () => {
    if (!wallet.identity) return;
    setBusy(true);
    setError('');
    try {
      const { record, created } = await deriveNextVaultRound(wallet);
      wallet.selectVault(vaultRecordKey(record));
      if (!created) {
        setError('A deposit round at this vault is already waiting for funding. Fund the selected round first, then start the next one.');
      }
    } catch (e) {
      setError(composeFlowErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!wallet.identity) return null;

  const funded = wallet.vaults.filter(v => v.funding);
  // A spent funding output is no longer locked (audit fix): exclude
  // rounds known spent from the locked total. A round whose maturity
  // could not be checked stays counted, and its card says so.
  const totalLockedSats = funded
    .filter(v => maturityByKey[vaultRecordKey(v)]?.status !== 'spent')
    .reduce((sum, v) => sum + (v.funding?.valueSats ?? 0n), 0n);

  return (
    <section className="flow-screen">
      <p className="rc-card-sub">
        Each deposit is its own round: one vault record per deposit. These
        are Ripcord&apos;s own deposit rounds, not Tachi rounds. The funding
        amount is the value locked in the round on L1, not a spendable
        balance: notes minted from a round can be sent on while its funding
        stays locked until exit.
      </p>
      <div className="rc-card" aria-label="Rounds total">
        <div className="rc-card-head">
          <h3>All rounds</h3>
          <span>
            {wallet.vaults.length} {wallet.vaults.length === 1 ? 'round' : 'rounds'} · {funded.length} funded
          </span>
        </div>
        <p className="rc-card-sub">
          Total locked across funded rounds: <strong>{formatSats(totalLockedSats)}</strong>
        </p>
        <button
          type="button"
          className="rc-btn-secondary"
          disabled={checking}
          onClick={() => setCheckTick(tick => tick + 1)}
        >
          {checking ? 'Checking…' : 'Refresh maturity'}
        </button>
      </div>

      {wallet.vaults.length === 0 && (
        <p className="rc-card-sub">No vault rounds yet. Fund the vault to start the first round.</p>
      )}

      {wallet.vaults.map((vault, index) => {
        const key = vaultRecordKey(vault);
        const maturity = maturityByKey[key];
        const isActive = wallet.activeVault ? vaultRecordKey(wallet.activeVault) === key : false;
        const state = recordState(vault, maturity);
        const spentBy = maturity && maturity.status === 'spent' ? maturity.spentBy : null;
        return (
          <article key={key} className="rc-card" aria-label={`Vault round ${index + 1}`}>
            <div className="round-head">
              <h3>Round {index + 1}</h3>
              {isActive ? (
                <span className="round-active">Active round</span>
              ) : (
                <button
                  type="button"
                  className="secondary-action-compact"
                  onClick={() => wallet.selectVault(key)}
                >
                  Make active
                </button>
              )}
            </div>
            <dl className="round-rows">
              <div>
                <dt>State</dt>
                <dd>{state}</dd>
              </div>
              <div>
                <dt>{maturity?.status === 'spent' ? 'Spent funding' : 'Funding locked'}</dt>
                <dd>{vault.funding ? formatSats(vault.funding.valueSats) : 'Awaiting deposit'}</dd>
              </div>
              <div>
                <dt>Exit maturity</dt>
                <dd>{maturityLabel(maturity)}</dd>
              </div>
              {spentBy && (
                <div>
                  <dt>Spent by</dt>
                  <dd>
                    <L1Txid txid={spentBy.txid} />
                  </dd>
                </div>
              )}
              {spentBy?.destination && (
                <div>
                  <dt>Spent to</dt>
                  <dd title={spentBy.destination}>{truncate(spentBy.destination, 14, 10)}</dd>
                </div>
              )}
              <div>
                <dt>Vault address</dt>
                <dd title={vault.address}>{truncate(vault.address, 14, 10)}</dd>
              </div>
              <div>
                <dt>Vault ID</dt>
                <dd title={vault.vaultIdHex || undefined}>
                  {vault.vaultIdHex ? (
                    <a className="explorer-link" href={explorerVaultUrl(vault.vaultIdHex)} target="_blank" rel="noreferrer">
                      {truncate(vault.vaultIdHex, 14, 10)}
                    </a>
                  ) : (
                    'Pending funding'
                  )}
                </dd>
              </div>
              <div>
                <dt>Started</dt>
                <dd>{createdLabel(vault.createdAt)}</dd>
              </div>
            </dl>
          </article>
        );
      })}

      <div className="rc-stepnav">
        <button type="button" className="rc-btn-secondary" style={{ width: '100%' }} disabled={busy} onClick={() => void startRound()}>
          + Start another deposit round
        </button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
