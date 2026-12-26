import type { JsonApiDoc } from '../api/mbta';
import { formatClock } from './time';

/**
 * "Next move": where a consist goes after its current trip.
 *
 * MBTA predictions carry a vehicle relationship, and the vehicle for a trip
 * that hasn't departed yet is usually already assigned — it appears while the
 * consist is mid-cycle, exposing its next one or two trips about an hour ahead.
 * There is nothing beyond that (no next-day data; the horizon ends with
 * service), so this answers "where does this consist go next" and is never a
 * schedule forecast. An absent answer means "not assigned YET", not "done".
 *
 * Assignments inherit the feed's vehicle identity, so a zombie trip's
 * wrongness passes straight through. It is shown as data, unvalidated.
 */

/** One trip in the predictions response, reduced to what next-move needs. */
export interface PredictedTrip {
  tripId: string;
  /** Trip name = timetable train number. */
  train: string | null;
  /** The included trip's headsign. */
  dest: string | null;
  route: string | null;
  /** The assigned vehicle's LABEL (from the included vehicle), or null. */
  label: string | null;
  /** Earliest departure_time among the trip's predictions (ms). */
  departsMs: number;
  /** This trip is the one its vehicle is running right now. */
  isCurrent: boolean;
}

export interface NextMove {
  tripId: string;
  train: string | null;
  dest: string | null;
  route: string | null;
  departsMs: number;
}

/** How many upcoming trips are worth showing. */
export const MAX_NEXT_MOVES = 2;

/**
 * Predictions (with `include=vehicle,trip`) -> one entry per trip.
 *
 * The vehicle LABEL is read from the included vehicle resource; the
 * relationship id is only a key into `included` and is never assumed to equal
 * the label. A trip with no departure time at all is dropped.
 *
 * Grouping is by trip id alone, never by route: a multi-route trip (Franklin
 * via Fairmount, Foxboro) comes back once per listed route, and must still be
 * a single entry so it cannot appear twice in "After this".
 */
export function reducePredictions(doc: JsonApiDoc): PredictedTrip[] {
  const trips = new Map<string, { name: string | null; headsign: string | null }>();
  const vehicles = new Map<string, { label: string | null; tripId: string | null }>();
  for (const inc of doc.included ?? []) {
    if (inc.type === 'trip') {
      trips.set(inc.id, {
        name: typeof inc.attributes?.name === 'string' ? inc.attributes.name : null,
        headsign: typeof inc.attributes?.headsign === 'string' ? inc.attributes.headsign : null,
      });
    } else if (inc.type === 'vehicle') {
      const label = inc.attributes?.label;
      vehicles.set(inc.id, {
        label: typeof label === 'string' && label.trim() ? label.trim() : null,
        tripId: inc.relationships?.trip?.data?.id ?? null,
      });
    }
  }

  interface Acc {
    route: string | null;
    vehicleId: string | null;
    departsMs: number;
  }
  const byTrip = new Map<string, Acc>();
  for (const p of Array.isArray(doc.data) ? doc.data : []) {
    if (p.type !== 'prediction') continue;
    const tripId = p.relationships?.trip?.data?.id;
    if (!tripId) continue;
    let acc = byTrip.get(tripId);
    if (!acc) {
      acc = { route: null, vehicleId: null, departsMs: Infinity };
      byTrip.set(tripId, acc);
    }
    if (!acc.route) acc.route = p.relationships?.route?.data?.id ?? null;
    if (!acc.vehicleId) acc.vehicleId = p.relationships?.vehicle?.data?.id ?? null;
    const dep = p.attributes?.departure_time;
    const ms = typeof dep === 'string' ? Date.parse(dep) : NaN;
    if (Number.isFinite(ms)) acc.departsMs = Math.min(acc.departsMs, ms);
  }

  const out: PredictedTrip[] = [];
  for (const [tripId, acc] of byTrip) {
    if (!Number.isFinite(acc.departsMs)) continue;
    const trip = trips.get(tripId);
    const vehicle = acc.vehicleId ? vehicles.get(acc.vehicleId) : undefined;
    out.push({
      tripId,
      train: trip?.name ?? null,
      dest: trip?.headsign ?? null,
      route: acc.route,
      label: vehicle?.label ?? null,
      departsMs: acc.departsMs,
      isCurrent: !!vehicle && vehicle.tripId === tripId,
    });
  }
  return out;
}

/**
 * The next moves for the vehicle labelled `label`: its trips that have not
 * departed yet and are not the trip it is on now, soonest first, at most two.
 * Ordered on the parsed instant (ms), never on the timestamp text.
 */
export function nextMovesFor(
  label: string | null | undefined,
  trips: readonly PredictedTrip[] | null | undefined,
  nowMs: number = Date.now(),
): NextMove[] {
  if (!label || !trips) return [];
  return trips
    .filter((t) => t.label === label && !t.isCurrent && t.departsMs > nowMs)
    .sort((a, b) => a.departsMs - b.departsMs)
    .slice(0, MAX_NEXT_MOVES)
    .map(({ tripId, train, dest, route, departsMs }) => ({ tripId, train, dest, route, departsMs }));
}

/** Shown where a next-move row would have been — never "done for the day". */
export const NO_NEXT_MOVE_TEXT = 'No upcoming assignment yet';

/** "After this: Trn 6434 → Rockport · dep 10:15pm" (index 0) / "Then: …". */
export function nextMoveLine(move: NextMove, index: number = 0): string {
  const lead = index === 0 ? 'After this' : 'Then';
  const where = move.dest ? ` → ${move.dest}` : '';
  return `${lead}: Trn ${move.train ?? '—'}${where} · dep ${formatClock(move.departsMs)}`;
}
