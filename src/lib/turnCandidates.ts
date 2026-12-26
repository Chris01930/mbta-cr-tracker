import type { JsonApiDoc } from '../api/mbta';
import { CONFIG } from '../config';
import type { RouteInfo, RouteSide } from '../config/schema';
import { routeName } from '../constants/routes';
import type { NextMove, PredictedTrip } from './nextMove';
import { formatClock } from './time';
import { labelTitle } from './units';

/**
 * "Possible next runs": a schedule-based guess at a consist's next trip, for
 * when the feed has not assigned one yet.
 *
 * A train arriving at North or South Station usually turns for one of the
 * next outbound departures, so the plausible turns are simply every outbound
 * commuter-rail departure scheduled from that terminal shortly after this
 * train's scheduled arrival. It is a HEURISTIC candidate list — never a
 * confirmed assignment (that is the predictions-based "After this:" line) —
 * and the UI must read as such.
 */

/** How long after arrival a departure still counts as a plausible turn. */
export const TURN_WINDOW_MIN = 70;
/** A cached candidate window is reused for this long. */
export const TURN_CACHE_TTL_MS = 5 * 60_000;

/**
 * The MBTA service day runs past midnight: a trip at 12:40am belongs to the
 * PREVIOUS service date and is clocked "24:40". Clock times before this hour
 * belong to the previous service date.
 */
export const SERVICE_DAY_START_HOUR = 3;

export interface Terminal {
  side: RouteSide;
  /** Parent-station stop id used for schedule lookups. */
  stopId: string;
  name: string;
}

export const TERMINALS: Record<RouteSide, Terminal> = {
  north: { side: 'north', stopId: 'place-north', name: 'North Station' },
  south: { side: 'south', stopId: 'place-sstat', name: 'South Station' },
};

/** The terminal a destination (trip headsign) resolves to, or null. */
export function terminalForDest(dest: string | null | undefined): Terminal | null {
  const d = dest?.trim().toLowerCase();
  if (!d) return null;
  return Object.values(TERMINALS).find((t) => t.name.toLowerCase() === d) ?? null;
}

/** Config routes on the terminal's side — the routes that depart from it. */
export function terminalRouteIds(terminal: Terminal, routes: readonly Pick<RouteInfo, 'id' | 'side'>[]): string[] {
  return routes.filter((r) => r.side === terminal.side).map((r) => r.id);
}

// --- Service-day time -------------------------------------------------------

export interface ServiceTime {
  /** Service date, YYYY-MM-DD. */
  date: string;
  /** Minutes since that service date's midnight; 24:10 = 1450. */
  minutes: number;
}

const wallClock = new Intl.DateTimeFormat('en-US', {
  timeZone: CONFIG.timeZone,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/**
 * An instant as MBTA service-day time. 11:40pm on the 25th is 23:40 on the
 * 25th; 12:10am on the 26th is 24:10 on the 25th.
 */
export function serviceTime(ms: number): ServiceTime {
  const p: Record<string, string> = {};
  for (const part of wallClock.formatToParts(new Date(ms))) p[part.type] = part.value;
  const hour = Number(p.hour) % 24;
  const minute = Number(p.minute);
  let date = `${p.year}-${p.month}-${p.day}`;
  let minutes = hour * 60 + minute;
  if (hour < SERVICE_DAY_START_HOUR) {
    // Calendar arithmetic at noon UTC: clear of every DST boundary.
    const prev = new Date(`${date}T12:00:00Z`);
    prev.setUTCDate(prev.getUTCDate() - 1);
    date = prev.toISOString().slice(0, 10);
    minutes += 24 * 60;
  }
  return { date, minutes };
}

/** Service-day minutes as the API's clock text: 1450 -> "24:10". */
export function serviceClock(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export interface TurnWindow {
  date: string;
  minTime: string;
  maxTime: string;
}

/**
 * The schedule query window for an arrival: [arrival, arrival + 70 min], kept
 * on the arrival's ONE service date — a 23:40 arrival runs to 24:50 that same
 * date, never 00:50 the next day.
 */
export function turnWindow(arrivalMs: number, windowMin: number = TURN_WINDOW_MIN): TurnWindow {
  const { date, minutes } = serviceTime(arrivalMs);
  return { date, minTime: serviceClock(minutes), maxTime: serviceClock(minutes + windowMin) };
}

// --- Reading the API --------------------------------------------------------

const list = (doc: JsonApiDoc) => (Array.isArray(doc.data) ? doc.data : []);
const parseMs = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN);
const seqOf = (v: unknown): number => (typeof v === 'number' ? v : -1);

/** A trip's `/schedules`: its scheduled arrival at the last stop (ms), or null. */
export function scheduledArrival(doc: JsonApiDoc): number | null {
  let best: { seq: number; ms: number } | null = null;
  for (const s of list(doc)) {
    const ms = parseMs(s.attributes?.arrival_time);
    const seq = seqOf(s.attributes?.stop_sequence);
    if (Number.isFinite(ms) && (!best || seq > best.seq)) best = { seq, ms };
  }
  return best?.ms ?? null;
}

/**
 * From the shared route-wide predictions: each trip's currently predicted
 * arrival at its last stop (ms). Used as the arrival when the schedule lookup
 * fails, and to spot departures a late train can no longer make.
 */
export function predictedArrivals(doc: JsonApiDoc): Record<string, number> {
  const best = new Map<string, { seq: number; ms: number }>();
  for (const p of list(doc)) {
    if (p.type !== 'prediction') continue;
    const tripId = p.relationships?.trip?.data?.id;
    const ms = parseMs(p.attributes?.arrival_time);
    if (!tripId || !Number.isFinite(ms)) continue;
    const seq = seqOf(p.attributes?.stop_sequence);
    const cur = best.get(tripId);
    if (!cur || seq > cur.seq) best.set(tripId, { seq, ms });
  }
  const out: Record<string, number> = {};
  for (const [tripId, b] of best) out[tripId] = b.ms;
  return out;
}

/** One scheduled outbound departure from the terminal. */
export interface TurnCandidate {
  tripId: string;
  train: string | null;
  dest: string | null;
  route: string | null;
  departsMs: number;
}

/**
 * Terminal `/schedules` (with `include=trip`) -> one candidate per trip,
 * earliest first. A multi-route trip is listed once per route, so rows are
 * deduped by trip id (first occurrence wins), the same pattern as the stops
 * list. `arrivalMs` bounds the result to the turn window as a guard against a
 * loosely-filtered response.
 */
export function reduceCandidates(
  doc: JsonApiDoc,
  arrivalMs?: number,
  windowMin: number = TURN_WINDOW_MIN,
): TurnCandidate[] {
  const trips = new Map<string, { name: string | null; headsign: string | null }>();
  for (const inc of doc.included ?? []) {
    if (inc.type !== 'trip') continue;
    trips.set(inc.id, {
      name: typeof inc.attributes?.name === 'string' ? inc.attributes.name : null,
      headsign: typeof inc.attributes?.headsign === 'string' ? inc.attributes.headsign : null,
    });
  }
  const byTrip = new Map<string, TurnCandidate>();
  for (const s of list(doc)) {
    const tripId = s.relationships?.trip?.data?.id;
    const departsMs = parseMs(s.attributes?.departure_time);
    if (!tripId || !Number.isFinite(departsMs) || byTrip.has(tripId)) continue;
    if (arrivalMs != null && (departsMs < arrivalMs || departsMs > arrivalMs + windowMin * 60_000)) continue;
    const trip = trips.get(tripId);
    byTrip.set(tripId, {
      tripId,
      train: trip?.name ?? null,
      dest: trip?.headsign ?? null,
      route: s.relationships?.route?.data?.id ?? null,
      departsMs,
    });
  }
  return [...byTrip.values()].sort((a, b) => a.departsMs - b.departsMs);
}

// --- Pruning ----------------------------------------------------------------

export interface TurnRow extends TurnCandidate {
  /** Effectively eliminated, but still informative. */
  dimmed: boolean;
  /** Why it is dimmed: "assigned to Cab 1812" / "departs before arrival". */
  note: string | null;
}

export interface TurnView {
  /** Candidates the feed has assigned to THIS label: confirmed next moves. */
  promoted: NextMove[];
  rows: TurnRow[];
}

export const DEPARTS_BEFORE_ARRIVAL = 'departs before arrival';

/**
 * Weigh the candidates against what the shared predictions cache already
 * knows (no extra fetch):
 * - assigned to a different label -> dimmed, naming who has it;
 * - assigned to this label -> promoted out of the list (it is a confirmed
 *   "After this:", not a candidate);
 * - departing before this train's currently predicted arrival (it is running
 *   late) -> dimmed.
 */
export function annotateCandidates(
  candidates: readonly TurnCandidate[],
  ctx: {
    label: string;
    trips: readonly PredictedTrip[] | null | undefined;
    /** This train's currently predicted arrival at the terminal, if known. */
    predictedArrivalMs?: number | null;
  },
): TurnView {
  const assigned = new Map<string, string>();
  for (const t of ctx.trips ?? []) if (t.label) assigned.set(t.tripId, t.label);

  const promoted: NextMove[] = [];
  const rows: TurnRow[] = [];
  for (const c of candidates) {
    const who = assigned.get(c.tripId);
    if (who === ctx.label) {
      promoted.push({ tripId: c.tripId, train: c.train, dest: c.dest, route: c.route, departsMs: c.departsMs });
    } else if (who) {
      rows.push({ ...c, dimmed: true, note: `assigned to ${labelTitle(who)}` });
    } else if (ctx.predictedArrivalMs != null && c.departsMs < ctx.predictedArrivalMs) {
      rows.push({ ...c, dimmed: true, note: DEPARTS_BEFORE_ARRIVAL });
    } else {
      rows.push({ ...c, dimmed: false, note: null });
    }
  }
  return { promoted, rows };
}

// --- Text -------------------------------------------------------------------

export const TURN_HEADER = 'Possible next runs';

export function turnSubline(terminal: Terminal): string {
  return `scheduled departures from ${terminal.name} within ${TURN_WINDOW_MIN} min of arrival`;
}

export function tiesUpText(terminal: Terminal): string {
  return `No departures within ${TURN_WINDOW_MIN} min — likely ties up at ${terminal.name}`;
}

/** "Trn 1041 → Rockport · dep 9:30pm · Newburyport/Rockport Line[ · assigned to Cab 1812]". */
export function turnCandidateLine(row: TurnCandidate & { note?: string | null }): string {
  const where = row.dest ? ` → ${row.dest}` : '';
  const parts = [`Trn ${row.train ?? '—'}${where}`, `dep ${formatClock(row.departsMs)}`];
  if (row.route) parts.push(routeName(row.route));
  if (row.note) parts.push(row.note);
  return parts.join(' · ');
}
