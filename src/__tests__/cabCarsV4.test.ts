/// <reference types="jest" />
import vendored from '../config/config.default.json';
import { DEFAULT_CONFIG } from '../config/defaults';
import { normalizeConfig, validateRawConfig, type RawConfig } from '../config/schema';
import { cabPickerRows } from '../lib/cabCars';

/**
 * Config schema v4: the cab car roster (`cab_cars`) and the last-seen endpoint.
 * The picker is driven by config alone — no static cab list remains in the app.
 */

function cfg(overrides: Partial<RawConfig> = {}) {
  return normalizeConfig(validateRawConfig({ ...vendored, ...overrides }), 'live', DEFAULT_CONFIG);
}

describe('schema v4 parsing', () => {
  test('the vendored fallback is the live v4 file: full roster + lastseen endpoint', () => {
    expect(vendored.schema_version).toBe(4);
    expect(DEFAULT_CONFIG.lastSeenUrl).toBe('https://trains.chrisnewell.net/lastseen.json');

    // Every config label lists exactly once, with its details.
    expect(DEFAULT_CONFIG.cabCars).toHaveLength(vendored.cab_cars.labels.length);
    expect(DEFAULT_CONFIG.cabCars.map((c) => c.cab).sort()).toEqual([...vendored.cab_cars.labels].sort());
    expect(DEFAULT_CONFIG.cabCarByLabel['1700']).toEqual({
      cab: '1700',
      model: 'CTC-4',
      mfg: 'Kawasaki',
      retired: false,
    });
    // 1634 is a config-only oddity (single-level Comet cab) — it must list.
    expect(DEFAULT_CONFIG.cabCarByLabel['1634']).toBeDefined();
  });

  test('retired cabs are flagged and sorted last, in-service order preserved', () => {
    const c = cfg({
      cab_cars: {
        labels: ['1700', '1701', '1702', '1703'],
        retired: ['1701'],
        details: { '1700': { model: 'CTC-4', mfg: 'Kawasaki' } },
      },
    });
    expect(c.cabCars.map((x) => x.cab)).toEqual(['1700', '1702', '1703', '1701']);
    expect(c.cabCars.map((x) => x.retired)).toEqual([false, false, false, true]);

    // The real file: every retired label is at the tail.
    const retired = DEFAULT_CONFIG.cabCars.filter((x) => x.retired).map((x) => x.cab);
    expect(retired.sort()).toEqual([...vendored.cab_cars.retired].sort());
    expect(DEFAULT_CONFIG.cabCars.slice(-retired.length).every((x) => x.retired)).toBe(true);
  });

  test('a label that exists only in config appears with zero code changes', () => {
    const c = cfg({
      cab_cars: {
        labels: ['1700', '1999'],
        retired: [],
        details: { '1999': { model: 'CTC-6', mfg: 'Acme' } },
      },
    });
    expect(c.cabCarByLabel['1999']).toEqual({ cab: '1999', model: 'CTC-6', mfg: 'Acme', retired: false });
    expect(cabPickerRows(c.cabCars, '').rows.map((x) => x.cab)).toEqual(['1700', '1999']);
  });

  test('a label without details still lists (blank model, never dropped)', () => {
    const c = cfg({ cab_cars: { labels: ['1700', 1701 as unknown as string], retired: [] } });
    expect(c.cabCars).toEqual([
      { cab: '1700', model: '', mfg: '', retired: false },
      { cab: '1701', model: '', mfg: '', retired: false },
    ]);
  });

  test('a pre-v4 config (no cab_cars / lastseen) keeps the fallback roster and endpoint', () => {
    const { cab_cars: _dropped, ...v3 } = vendored;
    const raw = validateRawConfig({
      ...v3,
      schema_version: 3,
      endpoints: { frames_base: vendored.endpoints.frames_base, mbta_api: vendored.endpoints.mbta_api },
    });
    const c = normalizeConfig(raw, 'cached', DEFAULT_CONFIG);
    expect(c.cabCars).toBe(DEFAULT_CONFIG.cabCars);
    expect(c.lastSeenUrl).toBe(DEFAULT_CONFIG.lastSeenUrl);
  });

  test('a malformed cab_cars block falls back instead of rejecting the config', () => {
    const c = cfg({ cab_cars: { labels: 'nope' } as never });
    expect(c.cabCars).toBe(DEFAULT_CONFIG.cabCars);
    expect(c.routeIds).toEqual(DEFAULT_CONFIG.routeIds);
  });
});

describe('cab picker rows', () => {
  const cars = cfg({
    cab_cars: { labels: ['1634', '1700', '1710', '1800'], retired: ['1710'], details: {} },
  }).cabCars;

  test('no search: the whole roster, retired last, no manual entry', () => {
    expect(cabPickerRows(cars, '  ')).toEqual({ rows: cars, manual: null });
    expect(cars[cars.length - 1]).toMatchObject({ cab: '1710', retired: true });
  });

  test('search filters by substring', () => {
    expect(cabPickerRows(cars, '17').rows.map((c) => c.cab)).toEqual(['1700', '1710']);
  });

  test('an exact roster label offers no manual entry', () => {
    expect(cabPickerRows(cars, '1800')).toMatchObject({ manual: null });
  });

  test('free text stays the escape hatch for labels outside the roster', () => {
    // CapeFLYER's locomotive-registered 1033: not a cab car, but in the feed.
    expect(cabPickerRows(cars, '1033')).toEqual({ rows: [], manual: '1033' });
    // A partial match still offers the typed label as-is.
    expect(cabPickerRows(cars, '170')).toMatchObject({ manual: '170' });
  });
});
