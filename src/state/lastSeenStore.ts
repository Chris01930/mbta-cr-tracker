import { create } from 'zustand';
import { getConfig } from '../config/configStore';
import { parseLastSeen, type FeedState, type LastSeenFeed } from '../lib/lastSeen';

/**
 * The one shared fetch + cache for lastseen.json. Every consumer (unit rows,
 * unit / cab detail, the cab picker) reads this store and calls ensureFresh()
 * when it comes on screen; nothing polls on a timer of its own.
 *
 * The feed is served with max-age=60, so a copy younger than that is reused and
 * concurrent callers share a single in-flight request. A failed refresh keeps
 * the previous copy — a slightly old "last seen" still beats none.
 */

/** Matches the feed's Cache-Control: max-age=60. */
export const LAST_SEEN_TTL_MS = 60_000;
/** Don't hammer the endpoint after a failure. */
const RETRY_AFTER_MS = 15_000;

interface LastSeenState {
  feed: LastSeenFeed | null;
  /** When `feed` was fetched (ms), or null before the first success. */
  fetchedAt: number | null;
  feedState: FeedState;
  /** Fetch unless the cached copy is still fresh. Never throws. */
  ensureFresh: () => Promise<void>;
}

let inFlight: Promise<void> | null = null;
let lastAttemptAt = 0;

export const useLastSeenStore = create<LastSeenState>((set, get) => ({
  feed: null,
  fetchedAt: null,
  feedState: 'pending',

  ensureFresh: () => {
    if (inFlight) return inFlight;
    const now = Date.now();
    const { fetchedAt } = get();
    if (fetchedAt != null && now - fetchedAt < LAST_SEEN_TTL_MS) return Promise.resolve();
    if (now - lastAttemptAt < RETRY_AFTER_MS) return Promise.resolve();
    lastAttemptAt = now;

    inFlight = (async () => {
      try {
        const url = getConfig().lastSeenUrl;
        if (!url) throw new Error('no lastseen endpoint');
        const res = await fetch(url, { headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`lastseen: HTTP ${res.status}`);
        const feed = parseLastSeen(await res.json());
        set({ feed, fetchedAt: Date.now(), feedState: 'ready' });
      } catch {
        // Keep whatever we had; only report "unavailable" when there's nothing.
        if (!get().feed) set({ feedState: 'unavailable' });
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  },
}));

/** Test hook: drop the cache and any throttle state. */
export function resetLastSeenStore(): void {
  inFlight = null;
  lastAttemptAt = 0;
  useLastSeenStore.setState({ feed: null, fetchedAt: null, feedState: 'pending' });
}
