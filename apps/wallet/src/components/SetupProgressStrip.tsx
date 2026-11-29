/**
 * Setup progress, slim strip. The old full progress card listed all four
 * checks with subtext (~230px tall) on top of every create screen, so the
 * Create flow scrolled over a thousand pixels before the user even saw
 * the form. The strip carries the same real state, step number, orange
 * bar and four step labels, in about half the height, with the same
 * 15px type, 20px gaps and mockup colours. Nothing is shrunk to fit.
 */
export function SetupProgressStrip({ step, done, labels = true }: { step: number; done: number; labels?: boolean }) {
  const stepLabels = ['Network', 'Backup', 'Confirm', 'Vault'];
  return (
    <div className="rc-setup-strip" aria-label={`Setup progress, step ${step} of 4`}>
      <div className="rc-card-head">
        <h3>Setup progress</h3>
        <span className="rc-badge-rip">Step {step} of 4</span>
      </div>
      <div className="rc-progress-track" aria-label={`Setup progress ${done} of 4`}>
        <div className="rc-progress-fill" style={{ width: `${(done / 4) * 100}%` }} />
      </div>
      {labels && (
        <div className="rc-setup-steps" aria-label="Setup steps">
          {stepLabels.map((label, i) => (
            <span key={label} className={`rc-setup-step ${i + 1 === step ? 'current' : ''} ${i + 1 < step || done > i ? 'done' : ''}`}>
              <i>{i + 1}</i>
              {label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
