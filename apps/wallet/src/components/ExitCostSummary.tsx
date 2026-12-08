/**
 * Exit cost summary (fix 6, 2026-12-07): the fee and maturity a user
 * should see BEFORE committing to an exit.
 *
 * Pure presentational box: it takes its rows as props and renders them in
 * the Fund screen's fee-box style. It makes no network call, signs nothing,
 * and changes no flow. The numbers come from the caller, which reads them
 * from core's fixed fee defaults (the exact fees the exit will charge) and
 * from the already-polled exit maturity.
 */
export interface ExitCostRow {
  readonly label: string;
  readonly value: string;
}

export function ExitCostSummary({
  title,
  rows,
  note,
}: {
  readonly title: string;
  readonly rows: readonly ExitCostRow[];
  readonly note?: string;
}) {
  return (
    <div className="exit-cost-summary">
      <div className="send-summary fund-fee-box" aria-label={title}>
        {rows.map((row) => (
          <div className="fund-fee-row" key={row.label}>
            <span>{row.label}</span>
            <strong>{row.value}</strong>
          </div>
        ))}
      </div>
      {note && <p className="form-help">{note}</p>}
    </div>
  );
}
