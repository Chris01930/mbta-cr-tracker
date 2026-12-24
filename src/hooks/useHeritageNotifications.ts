import { useEffect, useRef } from 'react';
import { useStore } from '../state/store';
import { unitName } from '../lib/units';
import { useConfigStore } from '../config/configStore';
import { routeName } from '../constants/routes';
import {
  heritageMessage,
  heritageSightings,
  newHeritageArrivals,
  shouldAnnounce,
  sightingKey,
} from '../lib/heritageWatch';
import { ensureNotifyPermission, presentNotification } from '../lib/notify';
import { feedAlertsEnabledFor } from '../state/settingsStore';

/**
 * Fires a local notification when a locomotive worth announcing newly appears
 * in the live feed: a notable unit (paired to a cab, or running under its own
 * number), or any unit the user paired — unless "Notable only" is on, which
 * limits alerts to notable units. "New" is per live session: the first live poll after entering live
 * mode is a silent baseline (locos already out don't alert), and each cab is
 * announced at most once until the user leaves and re-enters live mode.
 *
 * Alerts for a train on a route switched off in Settings are suppressed.
 *
 * Only active in live mode — history scrubbing never notifies. Requests
 * notification permission lazily the first time there's anything to announce.
 */
export function useHeritageNotifications(): void {
  const mode = useStore((s) => s.mode);
  const trains = useStore((s) => s.trains);
  const heritage = useStore((s) => s.heritage);
  const provenance = useStore((s) => s.provenance);
  const notableOnly = useStore((s) => s.notableOnly);
  const config = useConfigStore((s) => s.config);

  const seen = useRef<Set<string>>(new Set());
  const baselined = useRef(false);

  // Reset the session baseline whenever we leave live mode.
  useEffect(() => {
    if (mode !== 'live') {
      seen.current = new Set();
      baselined.current = false;
    }
  }, [mode]);

  useEffect(() => {
    if (mode !== 'live') return;
    // Everything identified is tracked as seen (so toggling the filter later
    // doesn't replay old arrivals); only the announce-worthy ones alert.
    const sightings = heritageSightings(trains, heritage, config, provenance);

    // First live pass: record what's already out, announce nothing.
    if (!baselined.current) {
      baselined.current = true;
      for (const s of sightings) seen.current.add(sightingKey(s));
      return;
    }

    const fresh = newHeritageArrivals(sightings, seen.current);
    for (const s of fresh) seen.current.add(sightingKey(s));
    // Settings -> Notifications -> route filters: an arrival on a switched-off
    // route is not announced. Checked here, at notification time — it stays
    // marked as seen, so switching the route back on doesn't replay it.
    const arrivals = fresh.filter((s) => shouldAnnounce(s, notableOnly) && feedAlertsEnabledFor(s.route));
    if (arrivals.length === 0) return;

    void (async () => {
      if (!(await ensureNotifyPermission())) return;
      for (const s of arrivals) {
        const { title, body } = heritageMessage(unitName(s.unit), routeName(s.route), s.dest);
        await presentNotification(title, body);
      }
    })();
  }, [mode, trains, heritage, provenance, notableOnly, config]);
}
