/// <reference types="jest" />
import React from 'react';
import { Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import type { JsonApiDoc } from '../api/mbta';
import { DEFAULT_CONFIG } from '../config/defaults';
import { useConfigStore } from '../config/configStore';
import { InspectCard } from '../components/InspectCard';
import type { PredictedTrip } from '../lib/nextMove';
import {
  DEPARTS_BEFORE_ARRIVAL,
  TERMINALS,
  TURN_WINDOW_MIN,
  annotateCandidates,
  predictedArrivals,
  reduceCandidates,
  scheduledArrival,
  serviceTime,
  terminalForDest,
  terminalRouteIds,
  tiesUpText,
  turnCandidateLine,
  turnWindow,
} from '../lib/turnCandidates';
import { resetLastSeenStore, useLastSeenStore } from '../state/lastSeenStore';
import { resetNextMoveStore, useNextMoveStore } from '../state/nextMoveStore';
import { resetTurnCandidatesStore, useTurnCandidatesStore } from '../state/turnCandidatesStore';
import { useStore } from '../state/store';
import type { Train } from '../types';
import windowFixture from './fixtures/schedules.southStation.window.json';
import tripFixture from './fixtures/schedules.trip5036.json';

/**
 * "Possible next runs": the schedule-based fallback for a terminal-bound train
 * with no assigned next move. Fixtures are real MBTA responses for Monday
 * 12/28/2026: inbound Trn 5036 (scheduled into South Station 8:06pm) and the
 * South Station outbound departures 20:06-21:16 that follow it.
 */

const windowDoc = windowFixture as unknown as JsonApiDoc;
const tripDoc = tripFixture as unknown as JsonApiDoc;
const at = (s: string) => Date.parse(s);
const ARRIVAL = at('2026-12-28T20:06:00-05:00');
const NOW = at('2026-12-28T19:40:00-05:00');
const TRIP = 'BaseSouthWeekday-877342-5036';
const MIN = 60_000;

const mounted: ReactTestRenderer[] = [];
function render(el: React.ReactElement): ReactTestRenderer {
  let r!: ReactTestRenderer;
  act(() => {
    r = create(el);
  });
  mounted.push(r);
  return r;
}
const flat = (n: ReactTestInstance | string): string =>
  typeof n === 'string' ? n : n.children.map(flat).join('');
const texts = (r: ReactTestRenderer): string[] => r.root.findAllByType(Text).map(flat);
const byId = (r: ReactTestRenderer, id: string): string[] =>
  r.root.findAll((n) => n.props.testID === id && typeof n.type === 'string').map(flat);
const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((res) => setTimeout(res, 0));
  });

const realFetch = globalThis.fetch;
/** Route the two schedule lookups; record every URL asked for. */
function mockSchedules(opts: { trip?: unknown | 'fail'; window?: unknown } = {}): { urls: URL[] } {
  const urls: URL[] = [];
  globalThis.fetch = jest.fn(async (input: unknown) => {
    const url = new URL(String(input));
    urls.push(url);
    if (!url.pathname.endsWith('/schedules')) throw new Error(`unexpected fetch ${url.pathname}`);
    const body = url.searchParams.has('filter[trip]') ? (opts.trip ?? tripDoc) : (opts.window ?? windowDoc);
    if (body === 'fail') return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => body };
  }) as unknown as typeof fetch;
  return { urls };
}

const train = (extra: Partial<Train> = {}): Train =>
  ({ cab: '1814', train: '5036', dest: 'South Station', route: 'CR-Worcester', lat: 42.3, lon: -71.2, brg: 0, tripId: TRIP, ...extra }) as Train;
const predicted = (p: Partial<PredictedTrip> & { tripId: string }): PredictedTrip => ({
  train: null, dest: null, route: null, label: null, departsMs: NOW + 30 * MIN, isCurrent: false, ...p,
});

function open(t: Train, next: { trips?: PredictedTrip[]; arrivals?: Record<string, number> } = {}, stage = 2) {
  useNextMoveStore.setState({ trips: next.trips ?? [], arrivals: next.arrivals ?? {}, fetchedAt: Date.now(), state: 'ready' });
  useStore.setState({ trains: [t], selectedKey: `cab:${t.cab}`, inspectStage: stage });
  return render(<InspectCard />);
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  useConfigStore.setState({ config: DEFAULT_CONFIG });
  resetLastSeenStore();
  useLastSeenStore.setState({ feed: { schemaVersion: 1, updated: null, cabs: {} }, fetchedAt: NOW, feedState: 'ready' });
  resetNextMoveStore();
  resetTurnCandidatesStore();
  useStore.setState({
    mode: 'live', trains: [], heritage: {}, assignedAt: {}, primaryByCab: {}, provenance: {}, lastImport: null,
    selectedKey: null, inspectStage: 0, notableOnly: false, predictions: {}, predictionsAsOf: NOW, predictionsLoading: false,
  });
});
afterEach(() => {
  act(() => mounted.splice(0).forEach((r) => r.unmount()));
  globalThis.fetch = realFetch;
  jest.restoreAllMocks();
});

// --- Window math ------------------------------------------------------------

describe('service-day window', () => {
  test('ordinary evening arrival', () => {
    expect(turnWindow(at('2026-12-28T20:06:00-05:00'))).toEqual({ date: '2026-12-28', minTime: '20:06', maxTime: '21:16' });
  });
  test('a 23:40 arrival runs past midnight as 24:xx on the SAME service date', () => {
    expect(turnWindow(at('2026-12-28T23:40:00-05:00'))).toEqual({ date: '2026-12-28', minTime: '23:40', maxTime: '24:50' });
  });
  test('a 00:10 arrival belongs to the previous service date', () => {
    expect(serviceTime(at('2026-12-29T00:10:00-05:00'))).toEqual({ date: '2026-12-28', minutes: 24 * 60 + 10 });
    expect(turnWindow(at('2026-12-29T00:10:00-05:00'))).toEqual({ date: '2026-12-28', minTime: '24:10', maxTime: '25:20' });
  });
  test('the previous service date rolls back across a month and a year', () => {
    expect(turnWindow(at('2027-01-01T01:30:00-05:00'))).toEqual({ date: '2026-12-31', minTime: '25:30', maxTime: '26:40' });
  });
  test('a morning arrival is on its own date, in summer time too', () => {
    expect(turnWindow(at('2026-07-06T07:55:00-04:00'))).toEqual({ date: '2026-07-06', minTime: '07:55', maxTime: '09:05' });
    expect(turnWindow(at('2026-07-07T00:20:00-04:00'))).toEqual({ date: '2026-07-06', minTime: '24:20', maxTime: '25:30' });
  });
  test('the window length is the one named constant', () => {
    expect(TURN_WINDOW_MIN).toBe(70);
    expect(turnWindow(ARRIVAL, 30).maxTime).toBe('20:36');
  });
});

// --- Terminal gating --------------------------------------------------------

describe('terminal gating', () => {
  test('only North and South Station destinations resolve to a terminal', () => {
    expect(terminalForDest('North Station')).toBe(TERMINALS.north);
    expect(terminalForDest(' south station ')).toBe(TERMINALS.south);
    expect(terminalForDest('Rockport')).toBeNull();
    expect(terminalForDest(null)).toBeNull();
  });
  test('each terminal uses only its own side\'s routes from config', () => {
    const north = terminalRouteIds(TERMINALS.north, DEFAULT_CONFIG.routes);
    expect([...north].sort()).toEqual(['CR-Fitchburg', 'CR-Haverhill', 'CR-Lowell', 'CR-Newburyport']);
    const south = terminalRouteIds(TERMINALS.south, DEFAULT_CONFIG.routes);
    expect(south).toEqual(expect.arrayContaining(['CR-Worcester', 'CR-Providence', 'CR-Fairmount']));
    expect(south.some((id) => north.includes(id))).toBe(false);
  });
  test('a Rockport-bound train shows nothing and asks for nothing', async () => {
    const { urls } = mockSchedules();
    const card = open(train({ cab: '1801', dest: 'Rockport', route: 'CR-Newburyport' }));
    await flush();
    expect(urls).toEqual([]);
    expect(byId(card, 'turn-candidates')).toEqual([]);
    expect(byId(card, 'next-move')).toEqual(['No upcoming assignment yet']);
  });
  test('a North Station-bound train queries place-north with north-side routes only', async () => {
    const { urls } = mockSchedules({ window: { data: [] } });
    open(train({ dest: 'North Station', route: 'CR-Lowell' }));
    await flush();
    const q = urls.find((u) => u.searchParams.has('filter[stop]'))!.searchParams;
    expect(q.get('filter[stop]')).toBe('place-north');
    expect(q.get('filter[direction_id]')).toBe('0');
    expect(q.get('filter[route]')!.split(',').sort()).toEqual(['CR-Fitchburg', 'CR-Haverhill', 'CR-Lowell', 'CR-Newburyport']);
    expect(q.get('include')).toBe('trip');
  });
});

// --- Reduction --------------------------------------------------------------

describe('reduction', () => {
  test('scheduled arrival is the trip\'s arrival at its last stop', () => {
    expect(scheduledArrival(tripDoc)).toBe(ARRIVAL);
    expect(scheduledArrival({ data: [] })).toBeNull();
  });
  test('the real window: one row per trip, earliest first', () => {
    const c = reduceCandidates(windowDoc, ARRIVAL);
    expect(c.map((x) => x.train)).toEqual(['7037', '7253', '6035', '7255', '5039', '6329', '8027']);
    expect(turnCandidateLine(c[0])).toBe('Trn 7037 → Forge Park/495 · dep 8:10pm · Franklin/Foxboro Line');
    expect(turnCandidateLine(c[6])).toBe('Trn 8027 → New Bedford · dep 9:08pm · Fall River/New Bedford Line');
  });
  test('a multi-route trip listed under two routes appears once', () => {
    const rows = windowDoc.data as { id: string; relationships: Record<string, { data: { id: string; type: string } }> }[];
    const franklin = rows.find((r) => r.relationships.trip.data.id.endsWith('7037'))!;
    const twin = { ...franklin, id: `${franklin.id}-CR-Fairmount`, relationships: { ...franklin.relationships, route: { data: { id: 'CR-Fairmount', type: 'route' } } } };
    const doc = { ...windowDoc, data: [...rows, twin] } as unknown as JsonApiDoc;
    const c = reduceCandidates(doc, ARRIVAL);
    expect(c).toHaveLength(7);
    expect(c.filter((x) => x.train === '7037')).toHaveLength(1);
    expect(c[0].route).toBe('CR-Franklin'); // first occurrence wins
  });
  test('departures outside the window are dropped even if the API returns them', () => {
    expect(reduceCandidates(windowDoc, ARRIVAL, 30).map((x) => x.train)).toEqual(['7037', '7253', '6035']);
  });
  test('predicted arrival is each trip\'s arrival prediction at its last stop', () => {
    const p = (trip: string, seq: number, arr: string | null) => ({
      type: 'prediction', id: `${trip}-${seq}`, attributes: { arrival_time: arr, departure_time: null, stop_sequence: seq },
      relationships: { trip: { data: { id: trip, type: 'trip' } } },
    });
    const doc = { data: [p('a', 10, '2026-12-28T20:00:00-05:00'), p('a', 20, '2026-12-28T20:15:00-05:00'), p('b', 5, null)] } as unknown as JsonApiDoc;
    expect(predictedArrivals(doc)).toEqual({ a: at('2026-12-28T20:15:00-05:00') });
  });
});

// --- Pruning ----------------------------------------------------------------

describe('pruning against the shared predictions cache', () => {
  const candidates = reduceCandidates(windowDoc, ARRIVAL);
  const tripOf = (n: string) => candidates.find((c) => c.train === n)!.tripId;

  test('a candidate assigned to another label dims and names it', () => {
    const v = annotateCandidates(candidates, { label: '1814', trips: [predicted({ tripId: tripOf('7253'), label: '1700' })] });
    const row = v.rows.find((r) => r.train === '7253')!;
    expect(row.dimmed).toBe(true);
    expect(turnCandidateLine(row)).toBe('Trn 7253 → Fairmount · dep 8:17pm · Fairmount Line · assigned to Cab 1700');
    expect(v.rows.filter((r) => r.dimmed)).toHaveLength(1);
    expect(v.rows).toHaveLength(7); // dimmed rows stay in place, in departure order
    expect(v.promoted).toEqual([]);
  });
  test('a candidate assigned to THIS label is promoted out of the list', () => {
    const v = annotateCandidates(candidates, { label: '1814', trips: [predicted({ tripId: tripOf('6035'), label: '1814' })] });
    expect(v.promoted.map((m) => m.train)).toEqual(['6035']);
    expect(v.rows.some((r) => r.train === '6035')).toBe(false);
  });
  test('running late: departures before the predicted arrival dim', () => {
    const v = annotateCandidates(candidates, { label: '1814', trips: [], predictedArrivalMs: at('2026-12-28T20:20:00-05:00') });
    expect(v.rows.filter((r) => r.dimmed).map((r) => r.train)).toEqual(['7037', '7253']);
    expect(v.rows[0].note).toBe(DEPARTS_BEFORE_ARRIVAL);
    expect(v.rows[2].dimmed).toBe(false);
  });
  test('on time: nothing dims', () => {
    const v = annotateCandidates(candidates, { label: '1814', trips: [], predictedArrivalMs: ARRIVAL });
    expect(v.rows.some((r) => r.dimmed)).toBe(false);
  });
});

// --- On the train detail ----------------------------------------------------

describe('train detail', () => {
  test('no assignment + terminal-bound: the candidate section replaces the next-move line', async () => {
    const { urls } = mockSchedules();
    const card = open(train());
    expect(byId(card, 'next-move')).toEqual(['No upcoming assignment yet']); // until the schedule answers
    await flush();

    const all = texts(card);
    expect(all).toContain('Possible next runs');
    expect(all).toContain('scheduled departures from South Station within 70 min of arrival');
    expect(byId(card, 'turn-row')).toHaveLength(7);
    expect(byId(card, 'turn-row')[0]).toBe('Trn 7037 → Forge Park/495 · dep 8:10pm · Franklin/Foxboro Line');
    expect(byId(card, 'next-move')).toEqual([]); // never both
    expect(all.join(' ')).not.toMatch(/After this/);

    // The requests: this trip's schedule, then the terminal window after its 8:06pm arrival.
    expect(urls).toHaveLength(2);
    expect(urls[0].searchParams.get('filter[trip]')).toBe(TRIP);
    expect(urls[0].searchParams.get('filter[date]')).toBe('2026-12-28');
    const q = urls[1].searchParams;
    expect([q.get('filter[stop]'), q.get('filter[date]'), q.get('filter[min_time]'), q.get('filter[max_time]')]).toEqual([
      'place-sstat', '2026-12-28', '20:06', '21:16',
    ]);
  });

  test('an assigned next move wins: "After this:" shows and nothing is fetched', async () => {
    const { urls } = mockSchedules();
    const card = open(train(), { trips: [predicted({ tripId: 'next', train: '5041', dest: 'Worcester', label: '1814', departsMs: NOW + 40 * MIN })] });
    await flush();
    expect(byId(card, 'next-move')[0]).toMatch(/^After this: Trn 5041 → Worcester/);
    expect(byId(card, 'turn-candidates')).toEqual([]);
    expect(urls).toEqual([]);
  });

  test('dimmed rows render apart, naming the other cab and late departures', async () => {
    mockSchedules();
    const candidates = reduceCandidates(windowDoc, ARRIVAL);
    const card = open(train(), {
      trips: [predicted({ tripId: candidates[2].tripId, label: '1700' })],
      arrivals: { [TRIP]: at('2026-12-28T20:12:00-05:00') }, // six minutes late
    });
    await flush();
    expect(byId(card, 'turn-row-dimmed')).toEqual([
      'Trn 7037 → Forge Park/495 · dep 8:10pm · Franklin/Foxboro Line · departs before arrival',
      'Trn 6035 → Providence · dep 8:35pm · Providence/Stoughton Line · assigned to Cab 1700',
    ]);
    expect(byId(card, 'turn-row')).toHaveLength(5);
  });

  test('a candidate the feed assigned to this cab shows as "After this:", with no section', async () => {
    mockSchedules();
    const candidates = reduceCandidates(windowDoc, ARRIVAL);
    // Assigned, but hidden from the ordinary next-move lookup (flagged current).
    const card = open(train(), { trips: [predicted({ tripId: candidates[1].tripId, label: '1814', isCurrent: true })] });
    await flush();
    expect(byId(card, 'next-move')).toEqual(['After this: Trn 7253 → Fairmount · dep 8:17pm']);
    expect(byId(card, 'turn-candidates')).toEqual([]);
  });

  test('an empty window reads as a likely tie-up', async () => {
    mockSchedules({ window: { data: [] } });
    const card = open(train());
    await flush();
    expect(tiesUpText(TERMINALS.south)).toBe('No departures within 70 min — likely ties up at South Station');
    expect(byId(card, 'turn-empty')).toEqual(['No departures within 70 min — likely ties up at South Station']);
    expect(texts(card)).toContain('Possible next runs');
  });

  test('schedule lookup fails: the predicted arrival builds the window instead', async () => {
    const { urls } = mockSchedules({ trip: 'fail' });
    const card = open(train(), { arrivals: { [TRIP]: at('2026-12-28T23:40:00-05:00') } });
    await flush();
    const q = urls.find((u) => u.searchParams.has('filter[stop]'))!.searchParams;
    expect([q.get('filter[date]'), q.get('filter[min_time]'), q.get('filter[max_time]')]).toEqual(['2026-12-28', '23:40', '24:50']);
    expect(useTurnCandidatesStore.getState().byTrip[TRIP]).toMatchObject({ state: 'ready', arrivalScheduled: false });
    expect(byId(card, 'turn-candidates')).toHaveLength(1);
  });

  test('nothing usable comes back: the ordinary absence line stands', async () => {
    mockSchedules({ trip: 'fail' }); // and no predicted arrival either
    const card = open(train());
    await flush();
    expect(byId(card, 'turn-candidates')).toEqual([]);
    expect(byId(card, 'next-move')).toEqual(['No upcoming assignment yet']);
  });

  test('cached for five minutes per terminal window; trains sharing a window share the request', async () => {
    const { urls } = mockSchedules();
    const now = Date.now as jest.Mock;
    const a = open(train());
    await flush();
    expect(urls).toHaveLength(2);

    // A second train due in the same minute: one more trip lookup, the same window.
    act(() => a.unmount());
    mounted.length = 0;
    const second = mockSchedules();
    open(train({ cab: '1815', tripId: 'another-trip' }));
    await flush();
    expect(second.urls.map((u) => (u.searchParams.has('filter[trip]') ? 'trip' : 'window'))).toEqual(['trip']);

    // Reopening the first within five minutes costs nothing...
    const third = mockSchedules();
    now.mockReturnValue(NOW + 4 * MIN);
    await act(async () => useTurnCandidatesStore.getState().ensure(TRIP, TERMINALS.south));
    expect(third.urls).toEqual([]);
    // ...and after five it refetches the window (the timetable arrival is kept).
    now.mockReturnValue(NOW + 6 * MIN);
    await act(async () => useTurnCandidatesStore.getState().ensure(TRIP, TERMINALS.south));
    expect(third.urls.map((u) => (u.searchParams.has('filter[trip]') ? 'trip' : 'window'))).toEqual(['window']);
  });

  test('never in history mode or on the compact chip', async () => {
    const { urls } = mockSchedules();
    open(train(), {}, 1); // compact chip
    await flush();
    act(() => useStore.setState({ mode: 'playback', inspectStage: 2 }));
    await flush();
    expect(urls).toEqual([]);
  });
});
