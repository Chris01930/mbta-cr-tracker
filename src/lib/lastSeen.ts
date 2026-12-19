import type { Train } from '../types';
import { routeName } from '../constants/routes';
import { nearestStation } from './stations';
import { coarseAgoLabel, formatShortTimestamp, formatTimestamp } from './time';

/**
 * The backend's last-seen feed (lastseen.json): the last known report of every
 * labeled vehicle, persisting across dark periods and overnight. See
 * MOBILE_APP_INTEGRATION.md "Last-seen feed".
 *
 * Display rule (live-aware): when a cab is present in the CURRENT live data it
 * renders live as usual; last-seen is the fallback whenever it is not — the cab
 * isn't reporting, or the app is browsing the archive.
 *
 * Trust ordering: `time` / `lat` / `lon` are sensor truth keyed to the physical
 * cab. `train` / `dest` / `direction` inherit zombie-trip wrongness, and a unit
 * pairing may itself be stale — so everything here is labeled as the CAB's
 * report, never the unit's.
 *
 * Lookups are by raw label and work for EVERY label — cab, locomotive and
 * unknown alike (classify the feed's keys with the same rules as live labels).
 * A locomotive-registered unit's own entry is first-class: for a set like 1029
 * it is the only record there is.
 */

export interface LastSeenEntry {
  cab: string;
  /** Vehicle updated_at as served (ISO 8601, Eastern offset). */
  time: string;
  timeMs: number;
  /** null when the feed entry carries no usable coordinate. */
  lat: number | null;
  lon: number | null;
  route: string | null;
  train: string | null;
  dest: string | null;
  direction: string | null;
  status: string | null;
  priorStation: string | null;
  nextStation: string | null;
}

export interface LastSeenFeed {
  schemaVersion: number;
  updated: string | null;
  cabs: Record<string, LastSeenEntry>;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Parse a lastseen.json document. Throws only when the document itself is
 * unusable (no `cabs` map); individual entries without a parsable time are
 * skipped, and every other field degrades to null. Unknown fields and newer
 * schema versions are ignored, so additive changes never break the app.
 */
export function parseLastSeen(raw: unknown): LastSeenFeed {
  if (!raw || typeof raw !== 'object') throw new Error('lastseen not an object');
  const doc = raw as { schema_version?: unknown; updated?: unknown; cabs?: unknown };
  if (!doc.cabs || typeof doc.cabs !== 'object' || Array.isArray(doc.cabs)) {
    throw new Error('lastseen: cabs missing');
  }

  const cabs: Record<string, LastSeenEntry> = {};
  for (const [cab, value] of Object.entries(doc.cabs as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const e = value as Record<string, unknown>;
    const time = str(e.time);
    const timeMs = time ? Date.parse(time) : NaN;
    if (!time || !Number.isFinite(timeMs)) continue;
    const lat = num(e.lat);
    const lon = num(e.lon);
    cabs[cab] = {
      cab,
      time,
      timeMs,
      // A coordinate is only useful as a pair.
      lat: lat != null && lon != null ? lat : null,
      lon: lat != null && lon != null ? lon : null,
      route: str(e.route),
      train: str(e.train),
      dest: str(e.dest),
      direction: str(e.direction),
      status: str(e.status),
      priorStation: str(e.prior_station),
      nextStation: str(e.next_station),
    };
  }

  return {
    schemaVersion: typeof doc.schema_version === 'number' ? doc.schema_version : 0,
    updated: str(doc.updated),
    cabs,
  };
}

/** A report older than this is rendered softened — the age IS the information. */
export const LAST_SEEN_STALE_MS = 24 * 60 * 60 * 1000;

export function isLastSeenStale(entry: LastSeenEntry, nowMs: number = Date.now()): boolean {
  return nowMs - entry.timeMs > LAST_SEEN_STALE_MS;
}

/**
 * Where the cab was: "between <prior> and <next>", degrading to "near <next>"
 * when the backend hasn't yet watched a station-to-station transition. With no
 * station at all, fall back to the nearest bundled station to the coordinate.
 */
export function lastSeenPlace(entry: LastSeenEntry): string | null {
  const { priorStation: prior, nextStation: next } = entry;
  if (prior && next && prior !== next) return `between ${prior} and ${next}`;
  if (next || prior) return `near ${next ?? prior}`;
  if (entry.lat != null && entry.lon != null) {
    const st = nearestStation(entry.lat, entry.lon);
    if (st) return `near ${st.name}`;
  }
  return null;
}

/** Compact roster line: "Last seen 12/1 9:47pm · between Gloucester and Rockport". */
export function lastSeenLine(entry: LastSeenEntry, nowMs: number = Date.now()): string {
  const place = lastSeenPlace(entry);
  const when = formatShortTimestamp(entry.timeMs, nowMs);
  return place ? `Last seen ${when} · ${place}` : `Last seen ${when}`;
}

export const NEVER_OBSERVED_TEXT = 'Never observed';

export interface LastSeenDetail {
  /** Full M/D/YYYY h:mma timestamp. */
  when: string;
  /** "4h ago" / "6d ago". */
  age: string;
  /** Capitalized place ("Between Gloucester and West Gloucester"), or null. */
  place: string | null;
  /** Route display name (the branch, where the route is one), or null. */
  route: string | null;
  train: string | null;
  /** "Inbound" / "Outbound", or null when unknown. */
  direction: string | null;
  dest: string | null;
  stale: boolean;
  canCenter: boolean;
}

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The fuller record for unit / cab detail views. */
export function lastSeenDetail(entry: LastSeenEntry, nowMs: number = Date.now()): LastSeenDetail {
  const place = lastSeenPlace(entry);
  return {
    when: formatTimestamp(entry.timeMs),
    age: coarseAgoLabel(entry.timeMs, nowMs),
    place: place ? capitalize(place) : null,
    route: entry.route ? routeName(entry.route) : null,
    train: entry.train,
    direction: entry.direction ? capitalize(entry.direction) : null,
    dest: entry.dest,
    stale: isLastSeenStale(entry, nowMs),
    canCenter: entry.lat != null && entry.lon != null,
  };
}

// --- Live-aware status ------------------------------------------------------

/** Whether the last-seen feed has been loaded yet. */
export type FeedState = 'pending' | 'ready' | 'unavailable';

export interface LiveContext {
  mode: 'live' | 'playback';
  /** The CURRENT live vehicles (never the scrubbed archive frame). */
  liveTrains: Train[];
  feed: LastSeenFeed | null;
  feedState: FeedState;
}

/** The cab's train in the current live data, if it is reporting right now. */
export function liveTrainForCab(cab: string, ctx: Pick<LiveContext, 'mode' | 'liveTrains'>): Train | undefined {
  if (ctx.mode !== 'live') return undefined; // archive/browse mode is never "live"
  return ctx.liveTrains.find((t) => t.cab === cab && Number.isFinite(t.lat) && Number.isFinite(t.lon));
}

export type CabStatus =
  /** In the current live data — render the live state, unchanged. */
  | { kind: 'live'; train: Train }
  /** Not live; the feed has a report for this cab. */
  | { kind: 'lastSeen'; entry: LastSeenEntry; line: string; stale: boolean }
  /** Not live; the feed is loaded and has no entry for this cab. */
  | { kind: 'neverObserved' }
  /** Not live; the feed hasn't loaded yet / couldn't be loaded. */
  | { kind: 'pending' }
  | { kind: 'unavailable' };

/** Live if the cab is reporting now, otherwise its last-seen fallback. */
export function cabStatus(cab: string, ctx: LiveContext, nowMs: number = Date.now()): CabStatus {
  const train = liveTrainForCab(cab, ctx);
  if (train) return { kind: 'live', train };
  if (!ctx.feed) return { kind: ctx.feedState === 'unavailable' ? 'unavailable' : 'pending' };
  const entry = ctx.feed.cabs[cab];
  if (!entry) return { kind: 'neverObserved' };
  return { kind: 'lastSeen', entry, line: lastSeenLine(entry, nowMs), stale: isLastSeenStale(entry, nowMs) };
}

export type UnitStatus = { kind: 'unpaired' } | CabStatus;

/**
 * A locomotive's status line source. A unit can be found two ways, and both
 * count:
 *
 *   - under its OWN number, when its consist is locomotive-registered — no
 *     pairing needed;
 *   - under the cab it is paired to.
 *
 * Live under either label wins. Otherwise the most recent last-seen report of
 * the two is shown. With neither, an unpaired unit keeps the no-pairing state
 * and a paired one falls back to its cab's never-observed / pending state.
 */
export function unitStatus(
  unit: string,
  pairedCab: string | readonly string[] | null | undefined,
  ctx: LiveContext,
  nowMs: number = Date.now(),
): UnitStatus {
  // A set with a cab coach at each end is paired to both; either may report.
  const cabs = pairedCab == null ? [] : typeof pairedCab === 'string' ? [pairedCab] : pairedCab;
  const labels = [unit, ...cabs.filter(Boolean)];

  for (const label of labels) {
    const train = liveTrainForCab(label, ctx);
    if (train) return { kind: 'live', train };
  }

  if (ctx.feed) {
    const feed = ctx.feed;
    const entry = labels
      .map((label) => feed.cabs[label])
      .filter((e): e is LastSeenEntry => !!e)
      .sort((a, b) => b.timeMs - a.timeMs)[0];
    if (entry) {
      return { kind: 'lastSeen', entry, line: lastSeenLine(entry, nowMs), stale: isLastSeenStale(entry, nowMs) };
    }
  }

  if (labels.length === 1) return { kind: 'unpaired' };
  return cabStatus(labels[1], ctx, nowMs);
}
