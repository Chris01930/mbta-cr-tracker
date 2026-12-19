import { useEffect, useMemo } from 'react';
import { useStore } from '../state/store';
import { useLastSeenStore } from '../state/lastSeenStore';
import { cabStatus, unitStatus, type CabStatus, type LiveContext, type UnitStatus } from '../lib/lastSeen';

/**
 * What the live-aware status rule needs: the app mode, the CURRENT live
 * vehicles (not the scrubbed archive frame), and the shared last-seen feed.
 */
export function useLiveContext(): LiveContext {
  const mode = useStore((s) => s.mode);
  const liveTrains = useStore((s) => s.trains);
  const feed = useLastSeenStore((s) => s.feed);
  const feedState = useLastSeenStore((s) => s.feedState);
  return useMemo(() => ({ mode, liveTrains, feed, feedState }), [mode, liveTrains, feed, feedState]);
}

/** Live state if the cab is reporting now, else its last-seen fallback. */
export function useCabStatus(cab: string): CabStatus {
  const ctx = useLiveContext();
  return useMemo(() => cabStatus(cab, ctx), [cab, ctx]);
}

/**
 * Same, for a locomotive: found under its own number (locomotive-registered)
 * or under its paired cab. Unpaired units with no report keep the no-pairing
 * state.
 */
export function useUnitStatus(
  unit: string,
  pairedCab: string | readonly string[] | null | undefined,
): UnitStatus {
  const ctx = useLiveContext();
  return useMemo(() => unitStatus(unit, pairedCab, ctx), [unit, pairedCab, ctx]);
}

/**
 * Fetch the last-seen feed on demand while `active` (a consumer is on screen).
 * The store dedupes and honors the feed's 60s cache, so many consumers calling
 * this cost one request. `trigger` re-checks when something relevant changes —
 * e.g. a cab dropping out of live data, which is exactly when the fallback
 * line is about to be shown.
 */
export function useEnsureLastSeen(active: boolean, trigger?: string): void {
  const ensureFresh = useLastSeenStore((s) => s.ensureFresh);
  useEffect(() => {
    if (active) void ensureFresh();
  }, [active, trigger, ensureFresh]);
}
