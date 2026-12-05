/// <reference types="jest" />
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import sample from './fixtures/lastseen.sample.json';
import { DEFAULT_CONFIG } from '../config/defaults';
import { useConfigStore } from '../config/configStore';
import { normalizeConfig, validateRawConfig } from '../config/schema';
import vendored from '../config/config.default.json';
import { CabRosterRow, RETIRED_TEXT_COLOR } from '../components/CabRosterRow';
import { CabLastReport, CabLastSeenLine, CabStatusLine, UnitStatusLine } from '../components/LastSeen';
import { parseLastSeen } from '../lib/lastSeen';
import { resetLastSeenStore, useLastSeenStore } from '../state/lastSeenStore';
import { useStore } from '../state/store';
import type { Train } from '../types';

/**
 * Rendered behavior: the config-driven cab picker rows (retired graying, a
 * config-only label) and the live-aware status line / last-report block.
 */

const FEED = parseLastSeen(sample);
const SEEN_AT = FEED.cabs['1800'].timeMs;
const HOUR = 60 * 60 * 1000;

function train(cab: string): Train {
  return {
    cab, train: '1258', dest: 'North Station', route: 'CR-Newburyport', status: 'IN_TRANSIT_TO',
    lat: 42.3655, lon: -71.0611, brg: null, upd: null, isNonRevenue: false, isGhost: false,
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

/** Flattened text of one node. */
const flat = (n: ReactTestInstance | string): string =>
  typeof n === 'string' ? n : n.children.map(flat).join('');

/** All rendered text, flattened ("Cab 1700", "CTC-4 · Kawasaki", …). */
function texts(r: ReactTestRenderer): string[] {
  return r.root.findAllByType(Text).map(flat);
}

const styleOf = (n: ReactTestInstance) => StyleSheet.flatten(n.props.style) as Record<string, unknown>;

let nowSpy: jest.SpyInstance<number, []>;
let clock: number;

beforeEach(() => {
  clock = SEEN_AT + HOUR;
  nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => clock);
  useConfigStore.setState({ config: DEFAULT_CONFIG });
  resetLastSeenStore();
  // The feed is already loaded and fresh, so nothing here touches the network.
  useLastSeenStore.setState({ feed: FEED, fetchedAt: clock, feedState: 'ready' });
  useStore.setState({ mode: 'live', trains: [] });
});

afterEach(() => {
  // Unmount so a finished test's components stop listening to the stores.
  act(() => mounted.splice(0).forEach((r) => r.unmount()));
  nowSpy.mockRestore();
});

describe('cab picker rows render from config', () => {
  const config = normalizeConfig(
    validateRawConfig({
      ...vendored,
      cab_cars: {
        units: [
          { unit: '1700', model: 'CTC-4', mfg: 'Kawasaki' },
          { unit: '1710', model: 'CTC-4', mfg: 'Kawasaki', retired: true },
          { unit: '1999', model: 'CTC-6', mfg: 'Acme' }, // exists only in this config
        ],
      },
    }),
    'live',
    DEFAULT_CONFIG,
  );

  test('every config label renders with its model next to the number', () => {
    const r = render(
      <>
        {config.cabCars.map((car) => (
          <CabRosterRow key={car.unit} car={car} onPress={() => {}} />
        ))}
      </>,
    );
    const all = texts(r);
    expect(all).toEqual(expect.arrayContaining(['Cab 1700', 'Cab 1710', 'Cab 1999', 'CTC-6 · Acme']));
    // Retired sorts last.
    expect(all.filter((t) => t.startsWith('Cab '))).toEqual(['Cab 1700', 'Cab 1999', 'Cab 1710']);
  });

  test('a retired cab is grayed out and badged; an in-service cab is not', () => {
    const r = render(
      <>
        {config.cabCars.map((car) => (
          <CabRosterRow key={car.unit} car={car} onPress={() => {}} />
        ))}
      </>,
    );
    const num = (cab: string) => r.root.findAllByProps({ testID: `cab-num-${cab}` })[0];
    expect(styleOf(num('1710')).color).toBe(RETIRED_TEXT_COLOR);
    expect(styleOf(num('1700')).color).toBe('#fff');
    expect(texts(r).filter((t) => t === 'Retired')).toHaveLength(1);
  });

  test('a retired cab is still pickable', () => {
    const onPress = jest.fn();
    const r = render(<CabRosterRow car={config.cabCarByLabel['1710']} onPress={onPress} />);
    act(() => r.root.findAllByProps({ testID: 'cab-row-1710' })[0].props.onPress());
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe('unit row status line', () => {
  test('switches live -> last seen when the cab drops out of live data', () => {
    useStore.setState({ trains: [train('1800'), train('1714')] });
    const r = render(<UnitStatusLine unit="1060" cab="1800" />);

    // Live: the existing live line, and no last-seen line.
    expect(texts(r).join(' ')).toMatch(/^◉ (At|Near) /);
    expect(r.root.findAllByProps({ testID: 'last-seen-line' })).toHaveLength(0);

    // 1800 stops reporting.
    act(() => useStore.setState({ trains: [train('1714')] }));
    expect(texts(r)).toEqual(['Last seen 12/1 10:28pm · between Salem and Beverly']);

    // …and comes back.
    act(() => useStore.setState({ trains: [train('1800')] }));
    expect(texts(r).join(' ')).toMatch(/^◉ /);
  });

  test('archive/browse mode shows last seen even while the cab is live', () => {
    useStore.setState({ mode: 'playback', trains: [train('1800')] });
    const r = render(<UnitStatusLine unit="1060" cab="1800" />);
    expect(texts(r)).toEqual(['Last seen 12/1 10:28pm · between Salem and Beverly']);
  });

  test('null prior station renders "near <next>"', () => {
    const r = render(<UnitStatusLine unit="1060" cab="1716" />);
    expect(texts(r)[0]).toMatch(/^Last seen 12\/1 \d+:\d\d(am|pm) · near North Station$/);
  });

  test('a paired cab absent from the feed renders "Never observed"', () => {
    const r = render(<UnitStatusLine unit="1060" cab="1799" />);
    expect(texts(r)).toEqual(['Never observed']);
  });

  test('an unpaired unit renders no status line (the row keeps "Not assigned")', () => {
    const r = render(<UnitStatusLine unit="1060" cab={undefined} />);
    expect(r.toJSON()).toBeNull();
  });

  test('older than 24h is softened; fresher is not', () => {
    const line = (r: ReactTestRenderer) => r.root.findAllByProps({ testID: 'last-seen-line' })[0];

    const fresh = render(<UnitStatusLine unit="1060" cab="1800" />);
    expect(styleOf(line(fresh)).fontStyle).toBeUndefined();
    const freshColor = styleOf(line(fresh)).color;

    clock = SEEN_AT + 25 * HOUR;
    const stale = render(<UnitStatusLine unit="1060" cab="1800" />);
    expect(styleOf(line(stale)).fontStyle).toBe('italic');
    expect(styleOf(line(stale)).color).not.toBe(freshColor);
  });

  test('a label outside the cab roster still resolves', () => {
    expect(DEFAULT_CONFIG.cabCarByLabel['4242']).toBeUndefined();
    expect(DEFAULT_CONFIG.locoByUnit['4242']).toBeUndefined();
    useLastSeenStore.setState({
      feed: parseLastSeen({
        schema_version: 1,
        cabs: { '4242': { time: sample.cabs['1800'].time, lat: 41.66, lon: -70.28, prior_station: 'Bourne', next_station: 'Hyannis' } },
      }),
    });
    const r = render(<CabLastSeenLine cab="4242" />);
    expect(texts(r)).toEqual(['Last seen 12/1 10:28pm · between Bourne and Hyannis']);
  });
});

describe('cab last report (detail views)', () => {
  test('labels it as the CAB report and shows route, train, direction, stations', () => {
    const r = render(<CabLastReport cab="1800" onCenter={() => {}} />);
    const all = texts(r);
    expect(all[0]).toBe('CAB 1800 · LAST REPORT');
    expect(all).toEqual(
      expect.arrayContaining([
        'Between Salem and Beverly',
        `${DEFAULT_CONFIG.routeById['CR-Newburyport'].name} · Trn 1258 · Inbound · to North Station`,
      ]),
    );
    expect(all.join(' ')).toContain('12/1/2026 10:28pm · 1h ago');
    expect(all.join(' ')).toMatch(/Train, destination and direction can be stale/);
  });

  test('tap centers the map on the stored lat/lon', () => {
    const onCenter = jest.fn();
    const r = render(<CabLastReport cab="1800" onCenter={onCenter} />);
    const button = r.root.findAll(
      (n) => typeof n.props.onPress === 'function' && flat(n) === 'Center map on last position',
    )[0];
    act(() => button.props.onPress());
    expect(onCenter).toHaveBeenCalledWith(sample.cabs['1800'].lat, sample.cabs['1800'].lon, 'Cab 1800 · last seen');
  });

  test('renders nothing while the cab is live', () => {
    useStore.setState({ trains: [train('1800')] });
    expect(render(<CabLastReport cab="1800" onCenter={() => {}} />).toJSON()).toBeNull();
  });

  test('never-observed cab says so instead of showing a record', () => {
    const all = texts(render(<CabLastReport cab="1799" onCenter={() => {}} />));
    expect(all.join(' ')).toMatch(/Never observed/);
    expect(all).not.toContain('Center map on last position');
  });
});

describe('map focus request', () => {
  test('focusMap stores the target; repeat requests are distinct; clear removes it', () => {
    useStore.getState().focusMap(42.5, -70.9, 'Cab 1800 · last seen');
    const first = useStore.getState().mapFocus;
    expect(first).toMatchObject({ lat: 42.5, lon: -70.9, label: 'Cab 1800 · last seen' });

    useStore.getState().focusMap(42.5, -70.9, 'Cab 1800 · last seen');
    expect(useStore.getState().mapFocus?.seq).toBe((first?.seq ?? 0) + 1);

    useStore.getState().clearMapFocus();
    expect(useStore.getState().mapFocus).toBeNull();
  });
});

describe('Cabs tab rows (any cab, paired or not)', () => {
  const car = DEFAULT_CONFIG.cabCarByLabel['1800'];

  test('a cab that is not live shows its last-seen line under the model', () => {
    const r = render(<CabRosterRow car={car} footer={<CabStatusLine cab="1800" />} onPress={() => {}} />);
    expect(texts(r)).toEqual(
      expect.arrayContaining(['Cab 1800', 'Last seen 12/1 10:28pm · between Salem and Beverly']),
    );
  });

  test('a live cab shows the live line instead', () => {
    useStore.setState({ trains: [train('1800')] });
    const r = render(<CabRosterRow car={car} footer={<CabStatusLine cab="1800" />} onPress={() => {}} />);
    expect(texts(r).some((t) => t.startsWith('◉ '))).toBe(true);
    expect(r.root.findAllByProps({ testID: 'last-seen-line' })).toHaveLength(0);
  });

  test('a roster cab the feed has never reported says so', () => {
    const r = render(<CabStatusLine cab="1799" />);
    expect(texts(r)).toEqual(['Never observed']);
  });
});

describe('last report is titled by what the label IS', () => {
  const feed = parseLastSeen({
    schema_version: 1,
    cabs: {
      '1029': { time: sample.cabs['1800'].time, lat: 42.63, lon: -71.31, prior_station: 'North Billerica', next_station: 'Lowell' },
      '4242': { time: sample.cabs['1800'].time, lat: 42.5, lon: -71.0, next_station: 'Reading' },
    },
  });

  test('a locomotive-registered label reads "LOCO ####", an unknown one "UNIT ####"', () => {
    useLastSeenStore.setState({ feed });
    expect(texts(render(<CabLastReport cab="1029" onCenter={() => {}} />))[0]).toBe('LOCO 1029 · LAST REPORT');
    expect(texts(render(<CabLastReport cab="4242" onCenter={() => {}} />))[0]).toBe('UNIT 4242 · LAST REPORT');
  });

  test("an unpaired locomotive's row shows its own last-seen line", () => {
    useLastSeenStore.setState({ feed });
    const r = render(<UnitStatusLine unit="1029" cab={undefined} />);
    expect(texts(r)).toEqual(['Last seen 12/1 10:28pm · between North Billerica and Lowell']);
  });
});
