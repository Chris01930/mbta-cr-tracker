/// <reference types="jest" />
import sample from './fixtures/lastseen.sample.json';
import { DEFAULT_CONFIG } from '../config/defaults';
import { useConfigStore } from '../config/configStore';
import {
  cabStatus,
  isLastSeenStale,
  lastSeenDetail,
  lastSeenLine,
  lastSeenPlace,
  parseLastSeen,
  unitStatus,
  type LastSeenEntry,
  type LiveContext,
} from '../lib/lastSeen';
import { LAST_SEEN_TTL_MS, resetLastSeenStore, useLastSeenStore } from '../state/lastSeenStore';
import { classify } from '../lib/units';
import type { Train } from '../types';

/**
 * The last-seen feed: parsing (against a captured copy of the real
 * lastseen.json), the display lines, the live-aware status rule, and the one
 * shared fetch/cache.
 */

const NOW = Date.parse('2026-12-01T23:00:00-05:00');
const HOUR = 60 * 60 * 1000;

function entry(overrides: Partial<Record<string, unknown>> = {}): LastSeenEntry {
  const doc = {
    schema_version: 1,
    cabs: {
      '1704': {
        time: '2026-12-01T21:47:00-05:00',
        lat: 42.60952,
        lon: -70.66151,
        route: 'CR-Newburyport',
        train: '58',
        dest: 'North Station',
        direction: 'inbound',
        status: 'IN_TRANSIT_TO',
        prior_station: 'Gloucester',
        next_station: 'Rockport',
        ...overrides,
      },
    },
  };
  return parseLastSeen(doc).cabs['1704'];
}

function train(cab: string): Train {
  return {
    cab, train: '58', dest: 'North Station', route: 'CR-Newburyport', status: 'IN_TRANSIT_TO',
    lat: 42.6, lon: -70.7, brg: null, upd: null, isNonRevenue: false, isGhost: false,
  };
}

function ctx(overrides: Partial<LiveContext> = {}): LiveContext {
  return { mode: 'live', liveTrains: [], feed: parseLastSeen(sample), feedState: 'ready', ...overrides };
}

beforeEach(() => {
  useConfigStore.setState({ config: DEFAULT_CONFIG });
  resetLastSeenStore();
});

describe('parseLastSeen', () => {
  test('the real feed parses: every cab keeps its time, position and stations', () => {
    const feed = parseLastSeen(sample);
    expect(feed.schemaVersion).toBe(1);
    expect(feed.updated).toBe(sample.updated);
    expect(Object.keys(feed.cabs)).toHaveLength(Object.keys(sample.cabs).length);

    const e = feed.cabs['1800'];
    expect(e).toMatchObject({
      cab: '1800',
      route: 'CR-Newburyport',
      train: '1258',
      dest: 'North Station',
      direction: 'inbound',
      priorStation: 'Salem',
      nextStation: 'Beverly',
    });
    expect(e.timeMs).toBe(Date.parse(sample.cabs['1800'].time));
    expect(e.lat).toBeCloseTo(42.55194);

    // prior_station is null until the backend has watched a transition.
    expect(feed.cabs['1716']).toMatchObject({ priorStation: null, nextStation: 'North Station' });
  });

  test('unusable documents throw; unusable entries are skipped, not fatal', () => {
    expect(() => parseLastSeen(null)).toThrow();
    expect(() => parseLastSeen({ schema_version: 1 })).toThrow();

    const feed = parseLastSeen({
      schema_version: 7, // newer schema: still read
      future_field: true,
      cabs: {
        good: { time: '2026-12-01T21:47:00-05:00', lat: 1, lon: 2, extra: 'ignored' },
        noTime: { lat: 1, lon: 2 },
        badTime: { time: 'not a date' },
        notObject: 5,
        halfCoord: { time: '2026-12-01T21:47:00-05:00', lat: 42.1 },
      },
    });
    expect(Object.keys(feed.cabs).sort()).toEqual(['good', 'halfCoord']);
    expect(feed.cabs.good).toMatchObject({ route: null, train: null, priorStation: null, nextStation: null });
    // Half a coordinate is no coordinate.
    expect(feed.cabs.halfCoord).toMatchObject({ lat: null, lon: null });
  });
});

describe('last-seen line', () => {
  test('both stations: "Last seen 12/1 9:47pm · between Gloucester and Rockport"', () => {
    expect(lastSeenLine(entry(), NOW)).toBe('Last seen 12/1 9:47pm · between Gloucester and Rockport');
  });

  test('null prior degrades to "near <next>"', () => {
    expect(lastSeenLine(entry({ prior_station: null }), NOW)).toBe('Last seen 12/1 9:47pm · near Rockport');
  });

  test('prior equal to next reads "near", never "between X and X"', () => {
    expect(lastSeenPlace(entry({ prior_station: 'Rockport' }))).toBe('near Rockport');
  });

  test('no stations at all: falls back to the nearest bundled station', () => {
    // North Station, Boston.
    const e = entry({ prior_station: null, next_station: null, lat: 42.3655, lon: -71.0611 });
    expect(lastSeenPlace(e)?.toLowerCase()).toBe('near north station');
  });

  test('no stations and no coordinate: just the time', () => {
    const e = entry({ prior_station: null, next_station: null, lat: null, lon: null });
    expect(lastSeenLine(e, NOW)).toBe('Last seen 12/1 9:47pm');
  });

  test('a report from a previous year shows its year', () => {
    const e = entry({ time: '2025-12-01T21:47:00-05:00' });
    expect(lastSeenLine(e, NOW)).toBe('Last seen 12/1/2025 9:47pm · between Gloucester and Rockport');
  });

  test('times are Eastern regardless of the feed offset', () => {
    // 02:47Z on 12/2 is 9:47pm Eastern on 12/1.
    expect(lastSeenLine(entry({ time: '2026-12-02T02:47:00Z' }), NOW)).toContain('12/1 9:47pm');
  });
});

describe('staleness (> 24h)', () => {
  test('fresh up to 24h, stale after', () => {
    const e = entry();
    expect(isLastSeenStale(e, e.timeMs + 24 * HOUR)).toBe(false);
    expect(isLastSeenStale(e, e.timeMs + 24 * HOUR + 1)).toBe(true);
  });

  test('status carries the stale flag for styling', () => {
    const feed = parseLastSeen(sample);
    const fresh = cabStatus('1800', ctx({ feed }), feed.cabs['1800'].timeMs + HOUR);
    const stale = cabStatus('1800', ctx({ feed }), feed.cabs['1800'].timeMs + 6 * 24 * HOUR);
    expect(fresh).toMatchObject({ kind: 'lastSeen', stale: false });
    expect(stale).toMatchObject({ kind: 'lastSeen', stale: true });
  });
});

describe('detail record (the fuller line)', () => {
  test('carries route, train, direction, destination, full timestamp and age', () => {
    expect(lastSeenDetail(entry(), NOW)).toEqual({
      when: '12/1/2026 9:47pm',
      age: '1h ago',
      place: 'Between Gloucester and Rockport',
      route: DEFAULT_CONFIG.routeById['CR-Newburyport'].name,
      train: '58',
      direction: 'Inbound',
      dest: 'North Station',
      stale: false,
      canCenter: true,
    });
  });

  test('a dark consist reads in days and is flagged stale', () => {
    expect(lastSeenDetail(entry(), NOW + 6 * 24 * HOUR)).toMatchObject({ age: '6d ago', stale: true });
  });

  test('null trip fields stay null; no coordinate means nothing to center on', () => {
    const d = lastSeenDetail(entry({ train: null, dest: null, direction: null, lat: null, lon: null }), NOW);
    expect(d).toMatchObject({ train: null, dest: null, direction: null, canCenter: false });
  });
});

describe('live-aware status', () => {
  test('cab in the current live data -> live (lastseen is ignored)', () => {
    const s = unitStatus('1060', '1800', ctx({ liveTrains: [train('1800')] }), NOW);
    expect(s.kind).toBe('live');
  });

  test('the row switches live -> lastseen when the cab drops out of live data', () => {
    const live = unitStatus('1060', '1800', ctx({ liveTrains: [train('1800'), train('1714')] }), NOW);
    expect(live.kind).toBe('live');

    const dropped = unitStatus('1060', '1800', ctx({ liveTrains: [train('1714')] }), NOW);
    expect(dropped).toMatchObject({
      kind: 'lastSeen',
      line: 'Last seen 12/1 10:28pm · between Salem and Beverly',
    });
  });

  test('archive/browse mode is never live, even if the cab is in the live set', () => {
    const s = unitStatus('1060', '1800', ctx({ mode: 'playback', liveTrains: [train('1800')] }), NOW);
    expect(s.kind).toBe('lastSeen');
  });

  test('a non-plottable live row does not count as reporting', () => {
    const ghost = { ...train('1800'), lat: NaN };
    expect(unitStatus('1060', '1800', ctx({ liveTrains: [ghost] }), NOW).kind).toBe('lastSeen');
  });

  test('unpaired unit keeps the no-pairing state', () => {
    expect(unitStatus('1060', undefined, ctx(), NOW)).toEqual({ kind: 'unpaired' });
    expect(unitStatus('1060', null, ctx(), NOW)).toEqual({ kind: 'unpaired' });
  });

  test('paired cab absent from lastseen -> never observed', () => {
    expect(unitStatus('1060', '1799', ctx(), NOW)).toEqual({ kind: 'neverObserved' });
  });

  test('"never observed" is only claimed once the feed has actually loaded', () => {
    expect(unitStatus('1060', '1799', ctx({ feed: null, feedState: 'pending' }), NOW)).toEqual({ kind: 'pending' });
    expect(unitStatus('1060', '1799', ctx({ feed: null, feedState: 'unavailable' }), NOW)).toEqual({ kind: 'unavailable' });
  });

  test('lookups work for every label: locomotive-registered and unknown alike', () => {
    // 1033 (CapeFLYER's locomotive-registered set) is a locomotive, and 4242 is
    // in neither roster — the backend tracks every labeled vehicle regardless.
    expect(classify('1033')).toBe('loco');
    expect(classify('4242')).toBe('unknown');

    const feed = parseLastSeen({
      schema_version: 1,
      cabs: {
        '1033': { time: '2026-11-29T17:05:00-05:00', lat: 41.66, lon: -70.28, route: 'CapeFlyer', prior_station: 'Bourne', next_station: 'Hyannis' },
        '4242': { time: '2026-11-20T08:15:00-05:00', lat: 42.55, lon: -70.88, next_station: 'Beverly' },
      },
    });
    expect(cabStatus('1033', ctx({ feed }), NOW)).toMatchObject({
      kind: 'lastSeen',
      line: 'Last seen 11/29 5:05pm · between Bourne and Hyannis',
      stale: true,
    });
    expect(cabStatus('4242', ctx({ feed }), NOW)).toMatchObject({
      kind: 'lastSeen',
      line: 'Last seen 11/20 8:15am · near Beverly',
    });
  });
});

describe('shared fetch + 60s cache', () => {
  const realFetch = globalThis.fetch;
  let calls: string[];
  let nowSpy: jest.SpyInstance<number, []>;
  let clock: number;

  beforeEach(() => {
    calls = [];
    clock = NOW;
    nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
    globalThis.fetch = jest.fn(async (url: unknown) => {
      calls.push(String(url));
      return { ok: true, status: 200, json: async () => sample } as Response;
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    nowSpy.mockRestore();
    globalThis.fetch = realFetch;
  });

  test('fetches endpoints.lastseen from config and stores the parsed feed', async () => {
    await useLastSeenStore.getState().ensureFresh();
    expect(calls).toEqual([DEFAULT_CONFIG.lastSeenUrl]);
    expect(useLastSeenStore.getState()).toMatchObject({ feedState: 'ready', fetchedAt: NOW });
    expect(useLastSeenStore.getState().feed?.cabs['1800']).toBeDefined();
  });

  test('concurrent consumers share one request', async () => {
    const { ensureFresh } = useLastSeenStore.getState();
    await Promise.all([ensureFresh(), ensureFresh(), ensureFresh()]);
    expect(calls).toHaveLength(1);
  });

  test('a copy younger than 60s is reused; an older one is refetched', async () => {
    const { ensureFresh } = useLastSeenStore.getState();
    await ensureFresh();
    clock = NOW + LAST_SEEN_TTL_MS - 1;
    await ensureFresh();
    expect(calls).toHaveLength(1);

    clock = NOW + LAST_SEEN_TTL_MS;
    await ensureFresh();
    expect(calls).toHaveLength(2);
  });

  test('a failed refresh keeps the previous copy', async () => {
    const { ensureFresh } = useLastSeenStore.getState();
    await ensureFresh();
    const before = useLastSeenStore.getState().feed;

    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 503 }) as Response) as unknown as typeof fetch;
    clock = NOW + 5 * LAST_SEEN_TTL_MS;
    await ensureFresh();
    expect(useLastSeenStore.getState()).toMatchObject({ feed: before, feedState: 'ready' });
  });

  test('a first-load failure reports unavailable, and does not hammer the endpoint', async () => {
    globalThis.fetch = jest.fn(async () => {
      calls.push('fail');
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const { ensureFresh } = useLastSeenStore.getState();
    await ensureFresh();
    expect(useLastSeenStore.getState()).toMatchObject({ feed: null, feedState: 'unavailable' });

    clock = NOW + 1000;
    await ensureFresh();
    expect(calls).toHaveLength(1); // throttled

    clock = NOW + 20_000;
    await ensureFresh();
    expect(calls).toHaveLength(2);
  });
});

describe('a locomotive is found under its own number too', () => {
  const feed = parseLastSeen({
    schema_version: 1,
    cabs: {
      // 1029 runs locomotive-registered; cab 1800 is what it happens to be paired to.
      '1029': { time: '2026-12-01T20:00:00-05:00', lat: 42.63, lon: -71.31, prior_station: 'North Billerica', next_station: 'Lowell' },
      '1800': { time: '2026-12-01T22:28:00-05:00', lat: 42.55, lon: -70.88, prior_station: 'Salem', next_station: 'Beverly' },
    },
  });

  test('an unpaired locomotive-registered unit still has a first-class last-seen row', () => {
    expect(unitStatus('1029', undefined, ctx({ feed }), NOW)).toMatchObject({
      kind: 'lastSeen',
      line: 'Last seen 12/1 8:00pm · between North Billerica and Lowell',
    });
  });

  test('live under its own label needs no pairing', () => {
    const s = unitStatus('1029', undefined, ctx({ feed, liveTrains: [train('1029')] }), NOW);
    expect(s).toMatchObject({ kind: 'live', train: { cab: '1029' } });
  });

  test('paired: live under the cab counts, and the newer of the two reports wins', () => {
    expect(unitStatus('1029', '1800', ctx({ feed, liveTrains: [train('1800')] }), NOW)).toMatchObject({
      kind: 'live',
      train: { cab: '1800' },
    });
    expect(unitStatus('1029', '1800', ctx({ feed }), NOW)).toMatchObject({
      kind: 'lastSeen',
      entry: { cab: '1800' },
    });
  });

  test('an unpaired unit with no report of its own keeps the no-pairing state', () => {
    expect(unitStatus('1030', undefined, ctx({ feed }), NOW)).toEqual({ kind: 'unpaired' });
    // ...even before the feed has loaded (116 rows must not all say "checking").
    expect(unitStatus('1030', undefined, ctx({ feed: null, feedState: 'pending' }), NOW)).toEqual({ kind: 'unpaired' });
  });
});
