import { ActivityFeed } from '../components/ActivityFeed';
import { PullToRefresh } from '../components/PullToRefresh';
import { useWallet } from '../context/WalletContext';

/**
 * Mockup Activity screen: screen head, search, filter chips with a
 * black selected state, rows and Export. The feed itself (search,
 * filters, export) is unchanged; only the frame is mockup.
 * P0 UX 2026-11-30: the screen used to mount a second search (the
 * protocol SearchDrawer) directly above the feed's own search, two
 * boxes with two scopes and nothing labelling the difference. Protocol
 * search lives on the header icon only now; this screen keeps the
 * list filter.
 */
export function ActivityScreen() {
  const wallet = useWallet();
  return (
    <section className="activity-section">
      <div className="rc-screen-head">
        <h2>Activity</h2>
        <p>Every movement in and out of your vault, searchable and exportable.</p>
      </div>
      <PullToRefresh onRefresh={() => wallet.refresh()}>
        <ActivityFeed />
      </PullToRefresh>
    </section>
  );
}
