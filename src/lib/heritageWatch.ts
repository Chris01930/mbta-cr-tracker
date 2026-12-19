import type { Train } from '../types';
import type { RuntimeConfig } from '../config/schema';
import { enginesForLabel, type HeritagePairs, type ProvenanceByUnit } from './pairing';
import { classify } from './units';

/**
 * An identified locomotive currently present in the live feed, with the
 * details a notification needs. A locomotive is identified either because the
 * user paired it to the consist's cab, or because the consist is registered
 * under the locomotive's own number (the label IS the engine).
 */
export interface HeritageSighting {
  cab: string; // the registered vehicle label (a cab car, or the loco itself)
  unit: string; // the locomotive's road number
  route: string | null;
  dest: string | null;
  /** `notable: true` on the unit's roster entry. */
  notable: boolean;
  /**
   * The user explicitly paired this unit by hand (vs. it merely self-
   * registering, or the pairing arriving in a bulk community import).
   */
  paired: boolean;
}

type Rosters = Pick<RuntimeConfig, 'cabCarByLabel' | 'locoByUnit'>;

/**
 * Every identified locomotive in this set of trains, one sighting PER UNIT. A
 * cab can carry two, and both deserve their own alert — keying by cab alone
 * would silently announce only one of a doubleheader.
 */
export function heritageSightings(
  trains: Train[],
  heritage: HeritagePairs,
  cfg: Rosters,
  provenance: ProvenanceByUnit = {},
): HeritageSighting[] {
  // Keyed by label+unit; last occurrence wins (freshest route/dest for a label
  // that appears more than once in the set).
  const seen = new Map<string, HeritageSighting>();
  for (const t of trains) {
    if (!t.cab) continue;
    const { engines } = enginesForLabel(t.cab, classify(t.cab, cfg) === 'loco', heritage);
    for (const unit of engines) {
      seen.set(`${t.cab}:${unit}`, {
        cab: t.cab,
        unit,
        route: t.route,
        dest: t.dest,
        notable: cfg.locoByUnit[unit]?.notable === true,
        paired: unit in heritage && provenance[unit]?.source !== 'lightningStripes',
      });
    }
  }
  return Array.from(seen.values());
}

/**
 * Whether a sighting is worth a notification.
 *
 * Notable units always are. A regular unit the user went out of their way to
 * pair is too — unless "Notable only" is on, which hides everything that isn't
 * notable, alerts included. A regular locomotive merely running under its own
 * number (the whole HSP46 fleet does, daily) never is.
 */
export function shouldAnnounce(s: HeritageSighting, notableOnly: boolean): boolean {
  if (s.notable) return true;
  return s.paired && !notableOnly;
}

/**
 * Announcement identity: label AND unit, so adding a second unit to a cab that
 * was already announced still alerts for the newcomer.
 */
export function sightingKey(s: HeritageSighting): string {
  return `${s.cab}:${s.unit}`;
}

/**
 * Given the currently visible locomotives and the set already announced this
 * live session, return the newly-arrived ones. Pure: the caller owns the
 * `seen` set and adds the returned keys to it. The first call after entering
 * live mode should be treated as a silent baseline (see the hook) so a unit
 * already out at launch doesn't trigger a burst of alerts.
 */
export function newHeritageArrivals(
  sightings: HeritageSighting[],
  seen: ReadonlySet<string>,
): HeritageSighting[] {
  return sightings.filter((s) => !seen.has(sightingKey(s)));
}

/**
 * Notification copy for an arrival: the locomotive name as the title, the
 * route it's on plus its destination as the body. Destination is omitted
 * gracefully when the trip has no headsign (e.g. a non-revenue move).
 */
export function heritageMessage(
  name: string,
  routeLabel: string,
  dest: string | null,
): { title: string; body: string } {
  return {
    title: `🚂 ${name}`,
    body: dest ? `${routeLabel} · to ${dest}` : routeLabel,
  };
}
