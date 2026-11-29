import { ExitCertificateCard } from '../components/ExitCertificateCard';
import { ExitRing } from '../components/ExitRing';
import { RipcordPanel } from '../components/RipcordPanel';
import { RefundPanel } from '../components/RefundPanel';

/**
 * Mockup Exit screen: 86px ring, amber warning card, the two exit paths
 * (cooperative refund and unilateral Ripcord exit with its dry-run card
 * and red hold-to-exit), then the Exit Readiness Certificate with its
 * sweep figures. All exit logic lives in the panels, untouched.
 */
export function ExitScreen() {
  return (
    <section className="exit-section">
      <div className="rc-screen-head">
        <h2>Exit to Bitcoin L1</h2>
        <p>
          Two ways out. Both are yours. The fast refund asks the 5-of-7
          quorum to co-sign and settles now. The sovereign exit needs
          nobody, just the timelock to mature.
        </p>
      </div>
      <div className="rc-amber" role="note">
        <strong>Test funds only</strong>
        This exit moves real testnet sats on Tachi. Nothing here touches
        mainnet, and the exit is final once it is broadcast.
      </div>
      <div style={{ marginBottom: '12px' }}>
        <ExitRing />
      </div>
      <div className="exit-console">
        <RefundPanel />
        <RipcordPanel />
      </div>
      <ExitCertificateCard />
    </section>
  );
}
