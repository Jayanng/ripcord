/**
 * Skeleton loader (Phase 9, #22): honest placeholders while the first data
 * load runs. Purely visual; never hides a known value.
 */
export function Skeleton({ width = '100%', height = 14, radius = 6 }: { width?: string | number; height?: string | number; radius?: number }) {
  return (
    <span
      className="skeleton-line"
      style={{ width, height, borderRadius: radius }}
      aria-hidden="true"
    />
  );
}

/**
 * Boot loading state, mockup style: the orange logo, the mockup headline
 * and an orange progress shimmer, centred in the phone. Never grey bars
 * shaped like a balance card: a first-time user has no balance yet, and
 * the live check showed those bars sitting on screen for over 20 seconds.
 */
export function WalletSkeleton() {
  return (
    <div className="rc-boot" aria-busy="true" aria-label="Loading wallet">
      <img className="rc-logo-img" src="/ripcord-mark-light.svg" alt="" width="64" height="64" aria-hidden="true" />
      <h2 className="rc-headline">Your Bitcoin vault.</h2>
      <p>Setting up your vault…</p>
      <div className="rc-progress-track" aria-hidden="true">
        <div className="rc-progress-fill rc-progress-loading" />
      </div>
    </div>
  );
}
