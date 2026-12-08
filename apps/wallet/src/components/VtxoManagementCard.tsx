import { useMemo, useState } from 'react';
import { useWallet } from '../context/WalletContext';
import { Icon, formatSats } from './ui';
import { VtxoRow } from './VtxoRow';
import { VtxoDetailSheet } from './VtxoDetailSheet';
import { deriveVtxoProvenance, type VtxoRecordItem } from '../lib/provenance';
import { verificationBadgeByVtxoId, type VerificationBadge } from '../lib/verification';
import { useBalance } from '../hooks/useBalance';

export type VtxoFilter = 'all' | 'spendable' | 'locked' | 'spent';

export interface VtxoManagementCardProps {
  onFund?: () => void;
  /** "Send selected": the total of the chosen spendable notes, prefilled
   * into Send. Coin selection itself stays automatic in core; the amount
   * is what the selection carries over. */
  onSendSelected?: (amountSats: bigint) => void;
}

export function VtxoManagementCard({ onFund: _onFund, onSendSelected }: VtxoManagementCardProps = {}) {
  const {liveVtxos, spentVtxos, lockedVtxos, vaults, receipts, identity, exitReadiness, verifications } = useWallet();
  // L1 reconciliation: unbacked credits must be labelled, never hidden and
  // never counted as spendable (audit fix 2026-10-02).
  const { unbackedSats } = useBalance();
  const [filter, setFilter] = useState<VtxoFilter>('spendable');
  const [selectedVtxo, setSelectedVtxo] = useState<VtxoRecordItem | null>(null);
  // P0 UX 2026-11-30: search and multi-select, as in the mockup. Expiry
  // is deliberately NOT shown: no expiry date exists anywhere in the live
  // data (no field on the VTXO, the daemon, or core), so the mockup's
  // "expires 28d" would be invented. The note below says so plainly.
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const toggleSelect = (vtxo: VtxoRecordItem) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(vtxo.id)) next.delete(vtxo.id);
      else next.add(vtxo.id);
      return next;
    });
  };

  // Exit honesty 2026-11-30: after an exit settles, the daemon still lists
  // the vault's notes as unspent, but their backing was swept to L1, so they
  // are void, not spendable. useBalance already zeroes them; this list read
  // liveVtxos directly and kept counting them Spendable after Johnson's exit
  // (tx 926f087a0646323626b8612e26d7fed92db92b6ac714a783ed66179df0122a03).
  // Void notes stay as public history under their own group, never as
  // Spendable, and Send is already safe: it reads useBalance, which is 0.
  const exited = exitReadiness?.status === 'spent';
  const voidVtxos = useMemo(() => {
    return exited ? liveVtxos.filter(v => !v.spent) : [];
  }, [exited, liveVtxos]);

  // Spendable: live and not locked
  const spendableVtxos = useMemo(() => {
    return exited ? [] : liveVtxos.filter(v => !v.spent && !v.locked);
  }, [exited, liveVtxos]);

  // Locked: cooperative escrow
  const lockedItems = useMemo(() => {
    if (exited) return [];
    // Merge locked from liveVtxos and lockedVtxos without duplicates
    const map = new Map<string, VtxoRecordItem>();
    for (const v of lockedVtxos) map.set(v.id, v);
    for (const v of liveVtxos) {
      if (v.locked && !v.spent) map.set(v.id, v);
    }
    return Array.from(map.values());
  }, [exited, liveVtxos, lockedVtxos]);

  // Spent
  const spentItems = useMemo(() => {
    return spentVtxos;
  }, [spentVtxos]);

  // Full inventory combined
  const allVtxos = useMemo(() => {
    const map = new Map<string, VtxoRecordItem>();
    for (const v of spendableVtxos) map.set(v.id, v);
    for (const v of lockedItems) map.set(v.id, v);
    for (const v of spentItems) map.set(v.id, v);
    for (const v of voidVtxos) map.set(v.id, v);
    return Array.from(map.values());
  }, [spendableVtxos, lockedItems, spentItems, voidVtxos]);

  const totalCount = allVtxos.length;
  const spendableCount = spendableVtxos.length;
  const lockedCount = lockedItems.length;
  const spentCount = spentItems.length;
  // Headline counts LIVE (unspent) VTXOs only: the daemon re-issues a VTXO
  // during registration (one per epoch), so including spent history in the
  // title made a single funding read as "Your VTXOs (2)".
  const liveCount = spendableCount + lockedCount;

  // Search filters every group by id or amount; selection totals only
  // spendable notes, since locked, spent and void notes cannot be sent.
  const query = search.trim().toLowerCase();
  const matchesSearch = (v: VtxoRecordItem) =>
    !query || v.id.toLowerCase().includes(query) || v.amountSats.toString().includes(query);
  const selectedTotal = spendableVtxos
    .filter(v => selectedIds.has(v.id))
    .reduce((sum, v) => sum + v.amountSats, 0n);

  // Pre-calculate provenance mapping for all VTXOs
  const provenanceMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof deriveVtxoProvenance>>();
    for (const v of allVtxos) {
      map.set(
        v.id,
        deriveVtxoProvenance(v, {
          vaults,
          receipts,
          allVtxos,
          userXOnly: identity?.xOnly,
        }),
      );
    }
    return map;
  }, [allVtxos, vaults, receipts, identity?.xOnly]);

  // Fix 2: the verification badge marks live received VTXOs only. Deposit
  // notes, locked notes, spent notes and void notes carry no badge.
  const verificationBadgeForRow = (v: VtxoRecordItem): VerificationBadge | undefined => {
    if (v.spent || v.locked || exited) return undefined;
    if (provenanceMap.get(v.id)?.type !== 'received') return undefined;
    return verificationBadgeByVtxoId(verifications, v.id);
  };

  return (
    <>
      {unbackedSats > 0n && (
        <p className="inline-error" role="alert">
          {formatSats(unbackedSats)} sats in this list exceed verified Bitcoin L1
          vault reserves. They are excluded from your spendable balance. If this
          vault has exited, the real coins are at your L1 settlement address.
        </p>
      )}
      <details className="instrument vtxo-management-card" open>
        <summary className="section-heading vtxo-summary" aria-label="Toggle VTXO Inventory">
          <div>
            <p className="eyebrow">TAURUS INVENTORY</p>
            <h2 id="vtxo-section-title">Your VTXOs ({liveCount})</h2>
          </div>
          <div className="vtxo-summary-right">
            <span className="vtxo-total-pill">{totalCount} total</span>
            <span className="vtxo-chevron" aria-hidden="true">▾</span>
          </div>
        </summary>

        <div className="vtxo-content">
          {exitReadiness?.status === 'spent' && (
            <p className="flow-note" role="status">
              Vault exited to Bitcoin L1. These VTXOs are void: their backing left
              the vault and the funds are at your settlement address. The rows stay
              as public history.
            </p>
          )}
          {totalCount === 0 ? (
            <div className="empty-state vtxo-empty-state">
              <span className="empty-glyph">⌁</span>
              <strong>No VTXOs yet</strong>
              <p>Deposit funds into a TAURUS vault and register the deposit to mint your first spendable VTXO.</p>
            </div>
          ) : (
            <>
              <p className="flow-note" role="note">
                VTXOs carry no expiry date in the live data, so none is shown here. A note ends when it is
                spent, or when its backing is swept to L1 by an exit.
              </p>
              <input
                type="search"
                className="activity-search-input"
                placeholder="Search VTXOs by id or amount"
                value={search}
                onChange={event => setSearch(event.target.value)}
                aria-label="Search VTXOs"
                style={{ marginBottom: '12px' }}
              />
              {selectedTotal > 0n && (
                <button
                  type="button"
                  className="test-pull"
                  style={{ width: '100%', marginBottom: '12px' }}
                  onClick={() => onSendSelected?.(selectedTotal)}
                  disabled={!onSendSelected}
                >
                  Send selected · {formatSats(selectedTotal)}
                </button>
              )}
              {/* Filter Tabs */}
              <div className="vtxo-filter-tabs" role="tablist" aria-label="Filter VTXOs by state">
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'all'}
                  className={`vtxo-tab-btn ${filter === 'all' ? 'active' : ''}`}
                  onClick={() => setFilter('all')}
                >
                  All ({totalCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'spendable'}
                  className={`vtxo-tab-btn ${filter === 'spendable' ? 'active' : ''}`}
                  onClick={() => setFilter('spendable')}
                >
                  Spendable ({spendableCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'locked'}
                  className={`vtxo-tab-btn ${filter === 'locked' ? 'active' : ''}`}
                  onClick={() => setFilter('locked')}
                >
                  Locked ({lockedCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'spent'}
                  className={`vtxo-tab-btn ${filter === 'spent' ? 'active' : ''}`}
                  onClick={() => setFilter('spent')}
                >
                  Spent ({spentCount})
                </button>
              </div>

              {/* Grouped lists */}
              <div className="vtxo-groups-container">
                {/* Spendable Group */}
                {(filter === 'all' || filter === 'spendable') && (
                  <section className="vtxo-group" aria-labelledby="group-spendable-title">
                    <div className="vtxo-group-header">
                      <h3 id="group-spendable-title">
                         Spendable <span className="vtxo-group-count">({spendableCount})</span>
                       </h3>
                      <small>Available for immediate transfer</small>
                    </div>
                    {spendableCount === 0 ? (
                      <p className="vtxo-group-empty">No spendable VTXOs available</p>
                    ) : (
                      <div className="vtxo-list">
                        {spendableVtxos.filter(matchesSearch).map(v => (
                          <VtxoRow
                            key={v.id}
                            vtxo={v}
                            provenance={provenanceMap.get(v.id)!}
                            onSelect={setSelectedVtxo}
                            selectable
                            selected={selectedIds.has(v.id)}
                            onToggleSelect={toggleSelect}
                            verificationBadge={verificationBadgeForRow(v)}
                          />
                        ))}
                        {spendableVtxos.filter(matchesSearch).length === 0 && (
                          <p className="vtxo-group-empty">No spendable VTXOs match this search.</p>
                        )}
                      </div>
                    )}
                  </section>
                )}

                {/* Void after exit Group: never under the Spendable filter.
                    Void notes are not spendable, listing them there was the
                    same contradiction as the exit bug (2026-11-30). */}
                {exited && voidVtxos.length > 0 && filter === 'all' && (
                  <section className="vtxo-group" aria-labelledby="group-void-title">
                    <div className="vtxo-group-header">
                      <h3 id="group-void-title">
                        Void after exit <span className="vtxo-group-count">({voidVtxos.length})</span>
                      </h3>
                      <small>Backing swept to your L1 settlement address; not spendable</small>
                    </div>
                    <div className="vtxo-list">
                      {voidVtxos.filter(matchesSearch).map(v => (
                        <VtxoRow
                          key={v.id}
                          vtxo={v}
                          provenance={provenanceMap.get(v.id)!}
                          onSelect={setSelectedVtxo}
                          voided
                        />
                      ))}
                    </div>
                  </section>
                )}

                {/* Locked Group */}
                {(filter === 'all' || filter === 'locked') && (
                  <section className="vtxo-group" aria-labelledby="group-locked-title">
                    <div className="vtxo-group-header">
                      <h3 id="group-locked-title">
                        Locked (cooperative escrow) <span className="vtxo-group-count">({lockedCount})</span>
                      </h3>
                      <small>Escrowed in vault consensus; not spendable</small>
                    </div>
                    {lockedCount === 0 ? (
                      <p className="vtxo-group-empty">0 locked VTXOs</p>
                    ) : (
                      <div className="vtxo-list">
                        {lockedItems.filter(matchesSearch).map(v => (
                          <VtxoRow
                            key={v.id}
                            vtxo={v}
                            provenance={provenanceMap.get(v.id)!}
                            onSelect={setSelectedVtxo}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                )}

                {/* Spent Group */}
                {(filter === 'all' || filter === 'spent') && (
                  <section className="vtxo-group" aria-labelledby="group-spent-title">
                    <div className="vtxo-group-header">
                      <h3 id="group-spent-title">
                        Spent <span className="vtxo-group-count">({spentCount})</span>
                      </h3>
                      <small>Historical inputs consumed on the ledger</small>
                    </div>
                    {spentCount === 0 ? (
                      <p className="vtxo-group-empty">No spent VTXOs in history</p>
                    ) : (
                      <div className="vtxo-list">
                        {spentItems.filter(matchesSearch).map(v => (
                          <VtxoRow
                            key={v.id}
                            vtxo={v}
                            provenance={provenanceMap.get(v.id)!}
                            onSelect={setSelectedVtxo}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                )}
              </div>
            </>
          )}
        </div>
      </details>

      {/* Detail Inspection Sheet */}
      <VtxoDetailSheet vtxo={selectedVtxo} onClose={() => setSelectedVtxo(null)} />
    </>
  );
}
