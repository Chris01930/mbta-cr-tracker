import { create } from 'zustand';
import { loadRoutePredictions } from '../api/mbta';
import { reducePredictions, type PredictedTrip } from '../lib/nextMove';

/**
 * The one shared fetch + cache for next-move predictions — the same pattern as
 * the last-seen feed. Every screen that shows a next move reads this store and
 * calls ensureFresh() when it comes on screen; nothing polls in the background.
 *
 * A copy younger than 60s is reused and concurrent callers share one in-flight
 * request, so the train detail and the units manager opening together cost a
 * single call. A failed refresh keeps the previous copy.
 */
export const NEXT_MOVE_TTL_MS = 60_000;
/** Don't hammer the API after a failure. */
const RETRY_AFTER_MS = 15_000;

export type NextMoveState = 'pending' | 'ready' | 'unavailable';

interface NextMoveStoreState {
  trips: PredictedTrip[] | null;
  /** When `trips` was fetched (ms), or null before the first success. */
  fetchedAt: number | null;
  state: NextMoveState;
  /** Fetch unless the cached copy is still fresh. Never throws. */
  ensureFresh: () => Promise<void>;
}

let inFlight: Promise<void> | null = null;
let lastAttemptAt = 0;

export const useNextMoveStore = create<NextMoveStoreState>((set, get) => ({
  trips: null,
  fetchedAt: null,
  state: 'pending',

  ensureFresh: () => {
    if (inFlight) return inFlight;
    const now = Date.now();
    const { fetchedAt } = get();
    if (fetchedAt != null && now - fetchedAt < NEXT_MOVE_TTL_MS) return Promise.resolve();
    if (now - lastAttemptAt < RETRY_AFTER_MS) return Promise.resolve();
    lastAttemptAt = now;

    inFlight = (async () => {
      try {
        const trips = reducePredictions(await loadRoutePredictions());
        set({ trips, fetchedAt: Date.now(), state: 'ready' });
      } catch {
        // Keep whatever we had; only report "unavailable" when there's nothing.
        if (!get().trips) set({ state: 'unavailable' });
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  },
}));

/** Test hook: drop the cache and any throttle state. */
export function resetNextMoveStore(): void {
  inFlight = null;
  lastAttemptAt = 0;
  useNextMoveStore.setState({ trips: null, fetchedAt: null, state: 'pending' });
}
