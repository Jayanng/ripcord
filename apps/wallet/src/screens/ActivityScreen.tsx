import { SearchDrawer } from '../components/SearchDrawer';
import { ActivityFeed } from '../components/ActivityFeed';
import { PullToRefresh } from '../components/PullToRefresh';
import { useWallet } from '../context/WalletContext';

/**
 * Mockup Activity screen: screen head, search, filter chips with a
 * black selected state, rows and Export. The feed itself (search,
 * filters, export) is unchanged; only the frame is mockup.
 */
export function ActivityScreen() {
  const wallet = useWallet();
  return (
    <section className="activity-section">
      <div className="rc-screen-head">
        <h2>Activity</h2>
        <p>Every movement in and out of your vault, searchable and exportable.</p>
      </div>
      <SearchDrawer />
      <PullToRefresh onRefresh={() => wallet.refresh()}>
        <ActivityFeed />
      </PullToRefresh>
    </section>
  );
}
