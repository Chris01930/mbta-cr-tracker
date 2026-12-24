/// <reference types="jest" />
import React from 'react';
import { Switch, Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import type { JsonApiDoc } from '../api/mbta';
import { DEFAULT_CONFIG } from '../config/defaults';
import { useConfigStore } from '../config/configStore';
import { normalizeConfig, type RawConfig } from '../config/schema';
import { InspectCard } from '../components/InspectCard';
import { NextMoveLine } from '../components/NextMove';
import { SettingsSheet } from '../components/SettingsSheet';
import { UnitsSheet } from '../components/UnitsSheet';
import { useHeritageNotifications } from '../hooks/useHeritageNotifications';
import { NO_NEXT_MOVE_TEXT, nextMoveLine, nextMovesFor, reducePredictions } from '../lib/nextMove';
import { presentNotification } from '../lib/notify';
import { groupState, routeAlertsEnabled, routeGroups, toggleGroup, withRoutes } from '../lib/routeFilters';
import { trainChipTitle, trainHeaderTitle } from '../lib/trains';
import { resetLastSeenStore, useLastSeenStore } from '../state/lastSeenStore';
import { NEXT_MOVE_TTL_MS, resetNextMoveStore, useNextMoveStore } from '../state/nextMoveStore';
import { feedAlertsEnabledFor, useSettingsStore } from '../state/settingsStore';
import { useStore } from '../state/store';
import type { Train } from '../types';
import rawConfig from '../config/config.default.json';
import predictionsFixture from './fixtures/predictions.nextmove.json';

jest.mock('../lib/notify', () => ({
  configureNotifications: jest.fn(),
  ensureNotifyPermission: jest.fn().mockResolvedValue(true),
  presentNotification: jest.fn().mockResolvedValue(undefined),
}));

/**
 * Next move (predictions-based upcoming assignment), the Settings screen's
 * per-route notification filters, and the destination-first / route-name
 * labels on the train tap cycle.
 */

// --- helpers ----------------------------------------------------------------

const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.parse('2026-12-24T16:26:00-05:00'); // just before the fixture was captured

interface P { trip: string; vehicle?: string | null; dep?: number | null; arr?: number | null; route?: string }
function doc(preds: P[], vehicles: { id: string; label: string | null; trip?: string | null }[], trips: { id: string; name: string; headsign: string }[]): JsonApiDoc {
  return {
    data: preds.map((p, i) => ({
      type: 'prediction',
      id: `p${i}`,
      attributes: { departure_time: p.dep != null ? iso(p.dep) : null, arrival_time: p.arr != null ? iso(p.arr) : null },
      relationships: {
        trip: { data: { id: p.trip, type: 'trip' } },
        route: { data: { id: p.route ?? 'CR-Newburyport', type: 'route' } },
        vehicle: { data: p.vehicle ? { id: p.vehicle, type: 'vehicle' } : null },
      },
    })),
    included: [
      ...vehicles.map((v) => ({
        type: 'vehicle',
        id: v.id,
        attributes: { label: v.label },
        relationships: { trip: { data: v.trip ? { id: v.trip, type: 'trip' } : null } },
      })),
      ...trips.map((t) => ({ type: 'trip', id: t.id, attributes: { name: t.name, headsign: t.headsign } })),
    ],
  };
}
const T0 = 1_800_000_000_000;
const MIN = 60_000;

function train(cab: string | null, over: Partial<Train> = {}): Train {
  return {
    cab, train: '1041', dest: 'Rockport', route: 'CR-Newburyport', status: 'IN_TRANSIT_TO',
    lat: 42.3655, lon: -71.0611, brg: 0, upd: null, isNonRevenue: false, isGhost: cab == null,
    ...over,
  };
}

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
const textOf = (r: ReactTestRenderer, id: string): string | null => {
  const hit = r.root.findAll((n) => n.props.testID === id && typeof n.type === 'string')[0];
  return hit ? flat(hit) : null;
};
const flush = () =>
  act(async () => {
    await new Promise((res) => setTimeout(res, 0));
  });

const realFetch = globalThis.fetch;
const respond = (body: unknown) => jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body });

beforeEach(async () => {
  await AsyncStorage.clear();
  useConfigStore.setState({ config: DEFAULT_CONFIG });
  resetNextMoveStore();
  resetLastSeenStore();
  useLastSeenStore.setState({ feed: { schemaVersion: 1, updated: null, cabs: {} }, fetchedAt: Date.now(), feedState: 'ready' });
  useSettingsStore.setState({ disabledRoutes: [], hydrated: false });
  useStore.setState({
    mode: 'live', trains: [], heritage: {}, assignedAt: {}, primaryByCab: {}, provenance: {}, lastImport: null,
    selectedKey: null, inspectStage: 0, notableOnly: false,
  });
  (presentNotification as jest.Mock).mockClear();
});
afterEach(() => {
  act(() => mounted.splice(0).forEach((r) => r.unmount()));
  globalThis.fetch = realFetch;
  jest.restoreAllMocks();
});

// --- 1. Next move -----------------------------------------------------------

describe('next-move reduction', () => {
  test('future-departure filtering: a trip that has already left is not a next move', () => {
    const trips = reducePredictions(
      doc(
        [
          { trip: 'cur', vehicle: 'v1', dep: T0 + 5 * MIN },
          { trip: 'gone', vehicle: 'v1', dep: T0 - 2 * MIN },
          { trip: 'gone', vehicle: 'v1', dep: T0 + 20 * MIN }, // a later stop of the same departed trip
          { trip: 'next', vehicle: 'v1', dep: T0 + 40 * MIN },
        ],
        [{ id: 'v1', label: '1801', trip: 'cur' }],
        [
          { id: 'cur', name: '1041', headsign: 'Rockport' },
          { id: 'gone', name: '1000', headsign: 'Nowhere' },
          { id: 'next', name: '6434', headsign: 'North Station' },
        ],
      ),
    );
    expect(nextMovesFor('1801', trips, T0).map((m) => m.train)).toEqual(['6434']);
    // ...and once its departure time passes, "next" stops being a next move.
    expect(nextMovesFor('1801', trips, T0 + 41 * MIN)).toEqual([]);
  });

  test("a trip's departure is its EARLIEST departure_time; arrival-only rows don't count", () => {
    const trips = reducePredictions(
      doc(
        [
          { trip: 'next', vehicle: 'v1', dep: T0 + 50 * MIN },
          { trip: 'next', vehicle: 'v1', dep: T0 + 40 * MIN },
          { trip: 'next', vehicle: 'v1', dep: null, arr: T0 + 10 * MIN }, // terminal arrival
        ],
        [{ id: 'v1', label: '1801', trip: 'cur' }],
        [{ id: 'next', name: '6434', headsign: 'Rockport' }],
      ),
    );
    expect(nextMovesFor('1801', trips, T0)).toEqual([
      { tripId: 'next', train: '6434', dest: 'Rockport', route: 'CR-Newburyport', departsMs: T0 + 40 * MIN },
    ]);
  });

  test('the current trip is excluded, even though it has future departures', () => {
    const trips = reducePredictions(
      doc(
        [{ trip: 'cur', vehicle: 'v1', dep: T0 + 5 * MIN }],
        [{ id: 'v1', label: '1801', trip: 'cur' }],
        [{ id: 'cur', name: '1041', headsign: 'Rockport' }],
      ),
    );
    expect(trips[0]).toMatchObject({ label: '1801', isCurrent: true });
    expect(nextMovesFor('1801', trips, T0)).toEqual([]);
  });

  test('the vehicle label comes from the included resource, not the relationship id', () => {
    const trips = reducePredictions(
      doc(
        [{ trip: 'next', vehicle: 'y1801-internal', dep: T0 + 40 * MIN }],
        [{ id: 'y1801-internal', label: '1801', trip: 'cur' }],
        [{ id: 'next', name: '6434', headsign: 'Rockport' }],
      ),
    );
    expect(nextMovesFor('1801', trips, T0)).toHaveLength(1);
    expect(nextMovesFor('y1801-internal', trips, T0)).toEqual([]);
    // A relationship pointing at a vehicle that wasn't included has no label.
    const orphan = reducePredictions(doc([{ trip: 'next', vehicle: '1801', dep: T0 + MIN }], [], []));
    expect(orphan[0].label).toBeNull();
    expect(nextMovesFor('1801', orphan, T0)).toEqual([]);
  });

  test('two-trip cap, soonest first', () => {
    const trips = reducePredictions(
      doc(
        [
          { trip: 'c', vehicle: 'v1', dep: T0 + 190 * MIN },
          { trip: 'a', vehicle: 'v1', dep: T0 + 40 * MIN },
          { trip: 'b', vehicle: 'v1', dep: T0 + 120 * MIN },
        ],
        [{ id: 'v1', label: '1801', trip: 'cur' }],
        [],
      ),
    );
    expect(nextMovesFor('1801', trips, T0).map((m) => m.tripId)).toEqual(['a', 'b']);
  });

  test('ordering is on the instant, to the millisecond — not on the timestamp text', () => {
    const early = T0 + 40 * MIN;
    const d = doc(
      [
        { trip: 'late', vehicle: 'v1', dep: early + 1 },
        { trip: 'early', vehicle: 'v1', dep: early },
      ],
      [{ id: 'v1', label: '1801', trip: 'cur' }],
      [],
    );
    expect(nextMovesFor('1801', reducePredictions(d), T0).map((m) => m.tripId)).toEqual(['early', 'late']);

    // Same instants written in different UTC offsets: text order is wrong, time order is right.
    const list = d.data as { attributes: Record<string, unknown> }[];
    list[0].attributes.departure_time = '2027-01-15T04:00:00.000-05:00'; // 09:00Z
    list[1].attributes.departure_time = '2027-01-15T08:59:59.999Z';
    expect(nextMovesFor('1801', reducePredictions(d), T0).map((m) => m.tripId)).toEqual(['early', 'late']);
  });

  test('labels are matched as-is: cab, locomotive and unknown alike', () => {
    const trips = reducePredictions(
      doc(
        [
          { trip: 'a', vehicle: 'v1', dep: T0 + MIN },
          { trip: 'b', vehicle: 'v2', dep: T0 + MIN },
        ],
        [
          { id: 'v1', label: '1029', trip: null }, // a locomotive-registered consist
          { id: 'v2', label: '99999', trip: null }, // in neither roster
        ],
        [],
      ),
    );
    expect(nextMovesFor('1029', trips, T0)).toHaveLength(1);
    expect(nextMovesFor('99999', trips, T0)).toHaveLength(1);
    expect(nextMovesFor(null, trips, T0)).toEqual([]);
  });

  test('wording', () => {
    const dep = Date.parse('2026-12-24T22:15:00-05:00');
    const m = { tripId: 't', train: '6434', dest: 'Rockport', route: 'CR-Newburyport', departsMs: dep };
    expect(nextMoveLine(m)).toBe('After this: Trn 6434 → Rockport · dep 10:15pm');
    expect(nextMoveLine(m, 1)).toBe('Then: Trn 6434 → Rockport · dep 10:15pm');
    expect(nextMoveLine({ ...m, train: null, dest: null })).toBe('After this: Trn — · dep 10:15pm');
    expect(NO_NEXT_MOVE_TEXT).toBe('No upcoming assignment yet');
  });
});

describe('vendored real predictions response (trimmed)', () => {
  const trips = reducePredictions(predictionsFixture as unknown as JsonApiDoc);

  test('reduces end to end', () => {
    expect(trips).toHaveLength(15);
    expect(trips.filter((t) => t.label == null)).toHaveLength(2); // no vehicle assigned yet
    expect(trips.filter((t) => t.isCurrent)).toHaveLength(8);
  });

  test('a mid-cycle consist exposes its next trip', () => {
    expect(nextMovesFor('1802', trips, NOW)).toEqual([
      {
        tripId: expect.any(String),
        train: '1146',
        dest: 'North Station',
        route: 'CR-Newburyport',
        departsMs: Date.parse('2026-12-24T17:07:00-05:00'),
      },
    ]);
    expect(nextMoveLine(nextMovesFor('1816', trips, NOW)[0])).toBe('After this: Trn 1048 → North Station · dep 5:47pm');
  });

  test('a consist with only its current trip has no next move yet', () => {
    expect(nextMovesFor('1705', trips, NOW)).toEqual([]);
  });
});

describe('next-move display and cache', () => {
  const useFixture = () => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    const fetchMock = respond(predictionsFixture);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  test('the request is the one-shot network-wide predictions query', async () => {
    const fetchMock = useFixture();
    render(<NextMoveLine label="1802" showAbsence />);
    await flush();
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe(`${DEFAULT_CONFIG.mbtaApi}/predictions`);
    expect(url.searchParams.get('filter[route]')).toBe(DEFAULT_CONFIG.routeIds.join(','));
    expect(url.searchParams.get('include')).toBe('vehicle,trip');
    expect(url.searchParams.get('page[limit]')).toBe('600');
  });

  test('one network call feeds multiple screens within 60s; a stale cache refetches', async () => {
    const fetchMock = useFixture();
    const now = jest.spyOn(Date, 'now');
    useStore.setState({ trains: [train('1802', { train: '1131', dest: 'Newburyport' })], selectedKey: 'cab:1802', inspectStage: 2, heritage: { '1030': ['1802'] } });

    const card = render(<InspectCard />); // train detail
    const sheet = render(<UnitsSheet visible onClose={() => {}} />); // unit rows
    render(<NextMoveLine label="1816" />);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(textOf(card, 'next-move')).toBe('After this: Trn 1146 → North Station · dep 5:07pm');
    expect(texts(sheet)).toContain('After this: Trn 1146 → North Station · dep 5:07pm'); // paired unit 1030, live on 1802

    // 59s later another screen appears: still the cached copy.
    now.mockReturnValue(NOW + NEXT_MOVE_TTL_MS - 1000);
    render(<NextMoveLine label="1724" />);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Past 60s, the next screen to appear refreshes it — nothing polled meanwhile.
    now.mockReturnValue(NOW + NEXT_MOVE_TTL_MS + 1);
    render(<NextMoveLine label="1724" />);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('nothing is fetched until a screen that shows next-move appears', async () => {
    const fetchMock = useFixture();
    useStore.setState({ trains: [train('1802')], selectedKey: 'cab:1802', inspectStage: 1 });
    render(<InspectCard />); // the compact chip has no next-move row
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('empty result renders the "yet" wording — never "done for the day"', async () => {
    useFixture();
    useStore.setState({ trains: [train('1705', { train: '1044', dest: 'North Station' })], selectedKey: 'cab:1705', inspectStage: 2 });
    const card = render(<InspectCard />);
    await flush();
    expect(textOf(card, 'next-move')).toBe('No upcoming assignment yet');
    expect(texts(card).join(' ')).not.toMatch(/done|finished|no more/i);
  });

  test('compact rows omit the absence entirely', async () => {
    useFixture();
    const r = render(<NextMoveLine label="1705" />);
    await flush();
    expect(r.toJSON()).toBeNull();
  });

  test('a failed fetch does not claim "no assignment"', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed')) as unknown as typeof fetch;
    const r = render(<NextMoveLine label="1802" showAbsence />);
    await flush();
    expect(textOf(r, 'next-move')).toBe('Upcoming assignment unavailable');
  });

  test('the second next move appears on the fullest screen only', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(T0);
    useNextMoveStore.setState({
      state: 'ready',
      fetchedAt: T0,
      trips: [
        { tripId: 'a', train: '6434', dest: 'Rockport', route: 'CR-Newburyport', label: '1801', departsMs: T0 + 40 * MIN, isCurrent: false },
        { tripId: 'b', train: '6437', dest: 'North Station', route: 'CR-Newburyport', label: '1801', departsMs: T0 + 130 * MIN, isCurrent: false },
      ],
    });
    useStore.setState({ trains: [train('1801')], selectedKey: 'cab:1801', inspectStage: 2, predictionsAsOf: T0, predictions: {} });
    const card = render(<InspectCard />);
    const lines = () => texts(card).filter((t) => /^(After this|Then):/.test(t));
    expect(lines()).toHaveLength(1);
    act(() => useStore.setState({ inspectStage: 3 }));
    expect(lines().map((l) => l.split(':')[0])).toEqual(['After this', 'Then']);
  });

  test('archive playback shows no next move (a past frame has no "next")', async () => {
    const fetchMock = useFixture();
    useStore.setState({
      mode: 'playback', playbackDate: '2026-12-01', playbackIndex: 0,
      playbackDay: { date: '2026-12-01', updated: '', frames: [{ key: '120000', time: '', trains: [train('1802')] }] },
      selectedKey: 'cab:1802', inspectStage: 2,
    });
    const card = render(<InspectCard />);
    await flush();
    expect(textOf(card, 'next-move')).toBeNull();
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/predictions'))).toHaveLength(0);
  });
});

// --- 2. Settings: route notification filters --------------------------------

describe('config: routes carry a side', () => {
  test('the vendored config marks every route north or south, keys blank', () => {
    expect(DEFAULT_CONFIG.routes.every((r) => r.side === 'north' || r.side === 'south')).toBe(true);
    expect(DEFAULT_CONFIG.routeById['CR-Newburyport'].side).toBe('north');
    expect(DEFAULT_CONFIG.routeById['CR-Worcester'].side).toBe('south');
    expect(DEFAULT_CONFIG.mobileStreamKey).toBe('');
    expect((rawConfig as unknown as RawConfig).mbta_keys?.web_stream).toBe('');
  });

  test('side is additive: absent or unrecognized is null, never a failure', () => {
    const raw = JSON.parse(JSON.stringify(rawConfig)) as RawConfig;
    delete raw.routes[0].side;
    raw.routes[1].side = 'west';
    const cfg = normalizeConfig(raw, 'live', DEFAULT_CONFIG);
    expect(cfg.routes[0].side).toBeNull();
    expect(cfg.routes[1].side).toBeNull();
    expect(routeGroups(cfg.routes).map((g) => g.key)).toEqual(['north', 'south', 'other']);
  });
});

describe('route filters', () => {
  const NORTH = DEFAULT_CONFIG.routes.filter((r) => r.side === 'north').map((r) => r.id);

  test('groups: north and south, config names in config order, event and seasonal included', () => {
    const groups = routeGroups(DEFAULT_CONFIG.routes);
    expect(groups.map((g) => g.title)).toEqual(['North side', 'South side']);
    expect(groups[0].routes.map((r) => r.name)).toEqual([
      'Newburyport/Rockport Line', 'Fitchburg Line', 'Lowell Line', 'Haverhill Line',
    ]);
    const south = groups[1].routes.map((r) => r.id);
    expect(south).toEqual(DEFAULT_CONFIG.routes.filter((r) => r.side === 'south').map((r) => r.id));
    expect(south).toEqual(expect.arrayContaining(['CR-Foxboro', 'CapeFlyer']));
  });

  test('default is every route enabled', () => {
    expect(groupState(NORTH, [])).toBe('on');
    expect(DEFAULT_CONFIG.routeIds.every((id) => routeAlertsEnabled(id, []))).toBe(true);
  });

  test('group toggle flips all its children; mixed turns everything on', () => {
    const off = toggleGroup([], NORTH);
    expect(groupState(NORTH, off)).toBe('off');
    expect(off.sort()).toEqual([...NORTH].sort());
    expect(toggleGroup(off, NORTH)).toEqual([]);

    const mixed = withRoutes([], ['CR-Lowell'], false);
    expect(groupState(NORTH, mixed)).toBe('mixed');
    expect(toggleGroup(mixed, NORTH)).toEqual([]);
  });

  test('a group toggle leaves the other side alone', () => {
    const start = ['CR-Worcester'];
    expect(toggleGroup(start, NORTH)).toEqual(expect.arrayContaining(['CR-Worcester', ...NORTH]));
    expect(toggleGroup(toggleGroup(start, NORTH), NORTH)).toEqual(['CR-Worcester']);
  });

  test('an unknown route id (new in the feed) defaults enabled; no route is enabled', () => {
    const everythingOff = [...DEFAULT_CONFIG.routeIds];
    expect(routeAlertsEnabled('CR-BrandNew', everythingOff)).toBe(true);
    expect(routeAlertsEnabled(null, everythingOff)).toBe(true);
    expect(routeAlertsEnabled('CR-Lowell', everythingOff)).toBe(false);
  });

  test('persistence round-trip', async () => {
    const s = useSettingsStore.getState();
    s.toggleRouteGroup(NORTH);
    s.setRouteAlerts('CR-Lowell', true);
    s.setRouteAlerts('CR-Needham', false);
    await new Promise((res) => setTimeout(res, 0));
    const saved = [...useSettingsStore.getState().disabledRoutes].sort();
    expect(saved).toEqual(['CR-Fitchburg', 'CR-Haverhill', 'CR-Needham', 'CR-Newburyport']);

    useSettingsStore.setState({ disabledRoutes: [], hydrated: false });
    await useSettingsStore.getState().hydrateSettings();
    expect([...useSettingsStore.getState().disabledRoutes].sort()).toEqual(saved);
    expect(useSettingsStore.getState().hydrated).toBe(true);
    expect(feedAlertsEnabledFor('CR-Needham')).toBe(false);
    expect(feedAlertsEnabledFor('CR-Lowell')).toBe(true);
  });

  test('nothing stored, or corrupt storage: every route enabled', async () => {
    await useSettingsStore.getState().hydrateSettings();
    expect(useSettingsStore.getState().disabledRoutes).toEqual([]);
    await AsyncStorage.setItem('settings.v1', '{not json');
    await useSettingsStore.getState().hydrateSettings();
    expect(useSettingsStore.getState().disabledRoutes).toEqual([]);
  });
});

describe('Settings screen', () => {
  const sw = (r: ReactTestRenderer, id: string) => r.root.findAllByType(Switch).find((s) => s.props.testID === id);
  const flip = (r: ReactTestRenderer, id: string, v: boolean) => act(() => sw(r, id)!.props.onValueChange(v));
  const pressId = (r: ReactTestRenderer, id: string) =>
    act(() => r.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function')[0].props.onPress());

  test('a grouped list: Notifications -> Route filters, with a toggle per side', () => {
    const r = render(<SettingsSheet visible onClose={() => {}} />);
    const all = texts(r);
    expect(all).toEqual(expect.arrayContaining(['Settings', 'Notifications', 'Route filters', 'North side', 'South side']));
    expect(sw(r, 'route-group-toggle-north')!.props.value).toBe(true);
    expect(sw(r, 'route-group-toggle-south')!.props.value).toBe(true);
    expect(all).not.toContain('Lowell Line'); // collapsed until expanded
  });

  test('expanding a side lists its routes; the group toggle flips them all', () => {
    const r = render(<SettingsSheet visible onClose={() => {}} />);
    pressId(r, 'route-group-expand-north');
    expect(texts(r)).toEqual(expect.arrayContaining(['Newburyport/Rockport Line', 'Fitchburg Line', 'Lowell Line', 'Haverhill Line']));
    expect(texts(r)).not.toContain('Needham Line');

    flip(r, 'route-group-toggle-north', false);
    expect(sw(r, 'route-toggle-CR-Lowell')!.props.value).toBe(false);
    expect(sw(r, 'route-toggle-CR-Haverhill')!.props.value).toBe(false);
    expect(textOf(r, 'route-group-state-north')).toBe('All off · 0 of 4 routes');
    expect(sw(r, 'route-group-toggle-south')!.props.value).toBe(true); // the other side is untouched
  });

  test('mixed state is shown when routes within a side differ', () => {
    const r = render(<SettingsSheet visible onClose={() => {}} />);
    pressId(r, 'route-group-expand-north');
    flip(r, 'route-toggle-CR-Lowell', false);
    expect(textOf(r, 'route-group-state-north')).toBe('Some on · 3 of 4 routes');
    const group = sw(r, 'route-group-toggle-north')!;
    expect(group.props.value).toBe(false);
    expect(group.props.accessibilityState).toEqual({ checked: 'mixed' });

    // Tapping the mixed group turns everything on.
    flip(r, 'route-group-toggle-north', true);
    expect(textOf(r, 'route-group-state-north')).toBe('All on · 4 of 4 routes');
    expect(useSettingsStore.getState().disabledRoutes).toEqual([]);
  });

  test('event and seasonal routes are listed on the south side', () => {
    const r = render(<SettingsSheet visible onClose={() => {}} />);
    pressId(r, 'route-group-expand-south');
    expect(texts(r)).toEqual(expect.arrayContaining(['Foxboro Event Service', 'CapeFLYER', 'Event service', 'Seasonal']));
  });
});

describe('notifications honor the route filters', () => {
  function Watcher() {
    useHeritageNotifications();
    return null;
  }
  // Notable unit 1030 is paired to cab 1800; it is not out yet at baseline.
  const arrive = async (route: string) => {
    useStore.setState({ heritage: { '1030': ['1800'] }, trains: [train('1714', { route: 'CR-Lowell' })] });
    render(<Watcher />); // first live pass = silent baseline
    await flush();
    act(() => useStore.setState({ trains: [train('1714', { route: 'CR-Lowell' }), train('1800', { route, dest: 'Rockport' })] }));
    await flush();
  };

  test('raised for an enabled route', async () => {
    await arrive('CR-Newburyport');
    expect(presentNotification).toHaveBeenCalledTimes(1);
    expect((presentNotification as jest.Mock).mock.calls[0][1]).toBe('Newburyport/Rockport Line · to Rockport');
  });

  test('suppressed for a disabled route — and the map still shows the train', async () => {
    useSettingsStore.getState().setRouteAlerts('CR-Newburyport', false);
    await arrive('CR-Newburyport');
    expect(presentNotification).not.toHaveBeenCalled();
    expect(useStore.getState().trains.map((t) => t.cab)).toContain('1800'); // filtering is at notification time only
  });

  test('disabling a whole side suppresses its routes and no others', async () => {
    useSettingsStore.getState().toggleRouteGroup(['CR-Worcester', 'CR-Needham']);
    await arrive('CR-Newburyport');
    expect(presentNotification).toHaveBeenCalledTimes(1);
  });

  test('a route id not in config is enabled by default', async () => {
    useSettingsStore.setState({ disabledRoutes: [...DEFAULT_CONFIG.routeIds] });
    await arrive('CR-BrandNew');
    expect(presentNotification).toHaveBeenCalledTimes(1);
  });

  test('re-enabling a route does not replay an arrival that was suppressed', async () => {
    useSettingsStore.getState().setRouteAlerts('CR-Newburyport', false);
    await arrive('CR-Newburyport');
    act(() => useSettingsStore.getState().setRouteAlerts('CR-Newburyport', true));
    act(() => useStore.setState({ trains: [...useStore.getState().trains] })); // next poll, same trains
    await flush();
    expect(presentNotification).not.toHaveBeenCalled();
  });
});

// --- 3 & 4. Labels ----------------------------------------------------------

describe('tap-cycle labels', () => {
  beforeEach(() => {
    useNextMoveStore.setState({ trips: [], fetchedAt: Date.now(), state: 'ready' });
  });
  const open = (t: Train, stage: number) => {
    useStore.setState({ trains: [t], selectedKey: t.cab ? `cab:${t.cab}` : `vid:${t.vid}`, inspectStage: stage, predictionsAsOf: Date.now(), predictions: {} });
    return render(<InspectCard />);
  };

  test('first-tap chip uses the destination, not the line name', () => {
    const r = open(train('1801'), 1);
    expect(textOf(r, 'inspect-title')).toBe('Cab 1801 · Trn 1041 → Rockport');
    expect(texts(r).join(' | ')).not.toMatch(/Newburyport/);
  });

  test('falls back to the route display name when dest is null', () => {
    const r = open(train('1801', { dest: null }), 1);
    expect(textOf(r, 'inspect-title')).toBe('Cab 1801 · Trn 1041 · Newburyport/Rockport Line');
    expect(trainChipTitle(train(null, { dest: null, vid: 'y9', route: 'CR-Lowell' }))).toBe('Ghost y9 · Lowell Line');
    expect(trainChipTitle(train(null, { dest: null, vid: 'y9', route: null }))).toBe('Ghost y9');
  });

  test('classification still drives the prefix', () => {
    expect(trainChipTitle(train('1029', { train: '3045', dest: 'Lowell' }))).toBe('Loco 1029 · Trn 3045 → Lowell');
    expect(trainChipTitle(train('9999'))).toBe('Unit 9999 · Trn 1041 → Rockport');
  });

  test.each([2, 3])('expanded screen (stage %i): destination header, route display name beneath', (stage) => {
    const r = open(train('1801'), stage);
    expect(textOf(r, 'inspect-title')).toBe('Cab 1801 · Trn 1041 → Rockport');
    expect(textOf(r, 'inspect-route')).toBe('Newburyport/Rockport Line');
  });

  test('the compact chip has no route subline', () => {
    expect(textOf(open(train('1801'), 1), 'inspect-route')).toBeNull();
  });

  test('expanded with no destination: the route name appears once, as the subline', () => {
    const r = open(train('1801', { dest: null }), 2);
    expect(textOf(r, 'inspect-title')).toBe('Cab 1801 · Trn 1041');
    expect(textOf(r, 'inspect-route')).toBe('Newburyport/Rockport Line');
    expect(trainHeaderTitle(train('1801', { dest: null }))).toBe('Cab 1801 · Trn 1041');
  });

  test('a route id the config does not know still renders', () => {
    expect(textOf(open(train('1801', { route: 'CR-BrandNew' }), 2), 'inspect-route')).toBe('BrandNew');
  });
});
