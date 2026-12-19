/// <reference types="jest" />
import fixture from './fixtures/config.v6.json';
import vendored from '../config/config.default.json';
import { DEFAULT_CONFIG } from '../config/defaults';
import { useConfigStore } from '../config/configStore';
import { normalizeConfig, validateRawConfig, type RawConfig, type RuntimeConfig } from '../config/schema';
import { cabPickerRows } from '../lib/cabCars';
import { isIconFailed, markIconFailed, resetIconFailures } from '../lib/iconFallback';
import { notableLabels } from '../state/store';
import {
  classify,
  groupUnitsByCategory,
  kindPrefix,
  labelTitle,
  notableUnits,
  searchUnits,
  unitCategoryLine,
  unitIconUrl,
  unitName,
} from '../lib/units';

/**
 * Config schema v6: unified per-unit rosters (cab_cars.units / locomotives.units,
 * heritage_units gone), label classification, the icon resolution chain, the
 * picker rules and the notable flag.
 */

function cfg(overrides: Record<string, unknown> = {}): RuntimeConfig {
  return normalizeConfig(validateRawConfig({ ...fixture, ...overrides }), 'live', DEFAULT_CONFIG);
}

const LIVE = cfg();

beforeEach(() => {
  useConfigStore.setState({ config: DEFAULT_CONFIG });
  resetIconFailures();
});

describe('the live v6 config parses end-to-end', () => {
  test('schema, endpoints and both rosters', () => {
    expect(fixture.schema_version).toBe(6);
    expect(fixture).not.toHaveProperty('heritage_units');
    expect(LIVE.schemaVersion).toBe(6);
    expect(LIVE.lastSeenUrl).toBe('https://trains.chrisnewell.net/lastseen.json');
    expect(LIVE.routeIds).toHaveLength(fixture.routes.length);

    expect(LIVE.cabCars).toHaveLength(97);
    expect(LIVE.locomotives).toHaveLength(116);
    // Every entry survives, exactly once.
    expect(LIVE.cabCars.map((c) => c.unit).sort()).toEqual(fixture.cab_cars.units.map((u) => u.unit).sort());
    expect(LIVE.locomotives.map((c) => c.unit).sort()).toEqual(
      fixture.locomotives.units.map((u) => u.unit).sort(),
    );
    // Cab and locomotive numbers never overlap — the premise of classify().
    const cabs = new Set(LIVE.cabCars.map((c) => c.unit));
    expect(LIVE.locomotives.filter((l) => cabs.has(l.unit))).toEqual([]);
  });

  test('per-unit fields normalize, with defaults for everything optional', () => {
    expect(LIVE.cabCarByLabel['1700']).toMatchObject({
      unit: '1700', kind: 'cab', model: 'CTC-4', mfg: 'Kawasaki',
      category: 'regular', categoryLabel: 'Standard fleet livery', notable: false, retired: false,
    });
    expect(LIVE.locoByUnit['1002']).toMatchObject({
      kind: 'loco', model: 'F40PH-3C', category: 'lease', categoryLabel: 'Lease power',
      owner: 'RSTX', notable: true,
    });
    expect(unitCategoryLine(LIVE.locoByUnit['1002'])).toBe('Lease power · RSTX');
    expect(LIVE.locoByUnit['9619']).toMatchObject({ category: 'work', categoryLabel: 'Work / non-revenue power' });
    expect(LIVE.locoByUnit['1033'].note).toMatch(/CapeFLYER/);
    // Leading zeros are part of the label.
    expect(LIVE.locoByUnit['010']).toMatchObject({ unit: '010', model: 'MP36PH-3C' });
  });

  test('retired units are flagged and sorted last in both rosters', () => {
    expect(LIVE.cabCars[LIVE.cabCars.length - 1]).toMatchObject({ unit: '1710', retired: true });
    expect(LIVE.locomotives[LIVE.locomotives.length - 1]).toMatchObject({ unit: '1073', retired: true });
    expect(LIVE.cabCars.slice(0, -1).some((c) => c.retired)).toBe(false);
  });

  test('unit_categories gained regular and work, in the server order', () => {
    expect(Object.keys(LIVE.unitCategories)).toEqual([
      'heritage', 'commemorative', 'lease', 'custom', 'regular', 'work',
    ]);
  });

  test('the vendored fallback is the same v6 roster, with the API keys blanked', () => {
    expect(vendored.schema_version).toBe(6);
    expect(DEFAULT_CONFIG.cabCars).toHaveLength(LIVE.cabCars.length);
    expect(DEFAULT_CONFIG.locomotives).toHaveLength(LIVE.locomotives.length);
    expect(DEFAULT_CONFIG.locoIcons).toEqual(LIVE.locoIcons);
    // Keys must never ship in the binary (or sit in the repo): values are blank
    // in both the vendored copy and the test fixture.
    expect(vendored.mbta_keys.web_stream).toBe('');
    expect(vendored.mbta_keys.mobile_stream).toBe('');
    expect(fixture.mbta_keys.web_stream).toBe('');
    expect(fixture.mbta_keys.mobile_stream).toBe('');
    expect(DEFAULT_CONFIG.mobileStreamKey).toBe('');
  });
});

describe('optional fields', () => {
  test('an entry with only `unit` is a complete, classifiable entry', () => {
    const c = cfg({
      cab_cars: { units: [{ unit: '1871' }] },
      locomotives: { icons: {}, units: [{ unit: '2040' }] },
    });
    expect(c.cabCarByLabel['1871']).toEqual({
      unit: '1871', kind: 'cab', model: '', mfg: '', scheme: '', category: 'regular',
      categoryLabel: 'Standard fleet livery', owner: undefined, icon: undefined, note: undefined,
      notable: false, retired: false,
    });
    expect(classify('1871', c)).toBe('cab');
    expect(classify('2040', c)).toBe('loco');
    expect(unitName('2040', c)).toBe('Loco 2040');
  });

  test('junk entries are skipped individually, never fatal', () => {
    const c = cfg({
      cab_cars: { units: [{ unit: '1700' }, { model: 'no unit' }, null, 'nope', { unit: '' }, { unit: 1701 }, { unit: '1700' }] },
    });
    expect(c.cabCars.map((u) => u.unit)).toEqual(['1700', '1701']);
  });

  test('wrong-typed optional fields degrade to defaults', () => {
    const c = cfg({
      locomotives: { icons: { default: 'd.png', bad: 5 }, units: [{ unit: '1', model: 7, notable: 'yes', retired: 1, icon: '  ' }] },
    });
    expect(c.locoByUnit['1']).toMatchObject({ model: '', notable: false, retired: false, icon: undefined });
    expect(c.locoIcons).toEqual({ default: 'd.png' });
  });

  test('a config with no rosters keeps the fallback rosters (never empty)', () => {
    const { cab_cars: _c, locomotives: _l, ...bare } = fixture;
    const c = normalizeConfig(validateRawConfig(bare), 'cached', DEFAULT_CONFIG);
    expect(c.cabCars).toBe(DEFAULT_CONFIG.cabCars);
    expect(c.locomotives).toBe(DEFAULT_CONFIG.locomotives);
    expect(c.locoIcons).toBe(DEFAULT_CONFIG.locoIcons);
  });

  test('a malformed roster block falls back instead of rejecting the config', () => {
    const c = cfg({ cab_cars: { units: 'nope' }, locomotives: 7 });
    expect(c.cabCars).toBe(DEFAULT_CONFIG.cabCars);
    expect(c.locomotives).toBe(DEFAULT_CONFIG.locomotives);
    expect(c.routeIds).toEqual(DEFAULT_CONFIG.routeIds);
  });

  test('heritage_units is neither required nor read', () => {
    const c = cfg({ heritage_units: [{ unit: '7777', model: 'Ghost', scheme: 'Old' }] } as Partial<RawConfig>);
    expect(classify('7777', c)).toBe('unknown');
  });

  test('a newer schema_version still loads — additive bumps must not strand clients', () => {
    expect(cfg({ schema_version: 99, future_block: { x: 1 } }).locomotives).toHaveLength(116);
  });
});

describe('classify(label)', () => {
  test('cab label', () => {
    expect(classify('1812', LIVE)).toBe('cab');
    expect(labelTitle('1812', LIVE)).toBe('Cab 1812');
  });

  test('locomotive label', () => {
    for (const label of ['1029', '1033', '2027', '9619']) expect(classify(label, LIVE)).toBe('loco');
    expect(labelTitle('1029', LIVE)).toBe('Loco 1029');
  });

  test('unknown label', () => {
    expect(classify('9999', LIVE)).toBe('unknown');
    expect(labelTitle('9999', LIVE)).toBe('Unit 9999');
    expect(kindPrefix('unknown')).toBe('Unit');
  });

  test('empty / missing labels are unknown; object keys are not labels', () => {
    expect(classify(null, LIVE)).toBe('unknown');
    expect(classify('', LIVE)).toBe('unknown');
    expect(classify('toString', LIVE)).toBe('unknown');
    expect(classify('constructor', LIVE)).toBe('unknown');
  });

  test('defaults to the app config', () => {
    expect(classify('1812')).toBe('cab');
    expect(classify('1029')).toBe('loco');
  });
});

describe('icon resolution: unit.icon -> icons[model] -> icons.default', () => {
  const c = cfg({
    locomotives: {
      icons: { HSP46: 'https://x/generic-hsp46.png', default: 'https://x/generic-loco.png' },
      units: [
        { unit: '1030', model: 'F40PH-3C', icon: 'https://x/1030.png' },
        { unit: '2027', model: 'HSP46' },
        { unit: '010', model: 'MP36PH-3C' },
        { unit: '5', },
      ],
    },
  });

  test('the unit’s own icon wins', () => {
    expect(unitIconUrl('1030', c)).toBe('https://x/1030.png');
  });

  test('no unit icon: the generic for its model', () => {
    expect(unitIconUrl('2027', c)).toBe('https://x/generic-hsp46.png');
  });

  test('no generic for the model (or no model): the default', () => {
    expect(unitIconUrl('010', c)).toBe('https://x/generic-loco.png');
    expect(unitIconUrl('5', c)).toBe('https://x/generic-loco.png');
  });

  test('a paired number that is not on the roster still gets the default', () => {
    expect(unitIconUrl('4242', c)).toBe('https://x/generic-loco.png');
  });

  test('no icons configured at all: no icon (standard marker)', () => {
    expect(
      unitIconUrl('2027', cfg({ locomotives: { icons: {}, units: [{ unit: '2027', model: 'HSP46' }] } })),
    ).toBeUndefined();
    expect(unitIconUrl(null, c)).toBeUndefined();
  });

  test('the live config: notable units use their livery, regular units the model generic', () => {
    expect(unitIconUrl('1030', LIVE)).toBe(LIVE.locoByUnit['1030'].icon);
    expect(unitIconUrl('2027', LIVE)).toBe(fixture.locomotives.icons.HSP46);
    expect(unitIconUrl('010', LIVE)).toBe(fixture.locomotives.icons.default);
  });

  test('a 404 is remembered per URL and that URL stops being used', () => {
    const generic = unitIconUrl('2027', LIVE)!;
    expect(isIconFailed(generic)).toBe(false);
    markIconFailed(generic); // <Image onError>
    expect(isIconFailed(generic)).toBe(true);
    // One missing generic must not blank units with their own artwork.
    expect(isIconFailed(unitIconUrl('1030', LIVE))).toBe(false);
  });
});

describe('cab pickers', () => {
  test('populated from cab_cars.units, retired grayed-flagged and last', () => {
    const { rows, manual } = cabPickerRows(LIVE, '');
    expect(rows).toHaveLength(97);
    expect(manual).toBeNull();
    expect(rows[rows.length - 1]).toMatchObject({ unit: '1710', retired: true });
    expect(rows[0].model).toBeTruthy(); // model is the secondary line
  });

  test('search matches number or model', () => {
    expect(cabPickerRows(LIVE, '171').rows.map((c) => c.unit)).toEqual(
      expect.arrayContaining(['1711', '1712', '1710']),
    );
    expect(cabPickerRows(LIVE, 'ctc-4').rows).toHaveLength(25);
  });

  test('a free-text label in neither roster is classified unknown and offered', () => {
    expect(cabPickerRows(LIVE, '9999')).toMatchObject({ rows: [], manual: '9999', manualKind: 'unknown' });
  });

  test('a typed locomotive number is recognized as a locomotive, not offered as a cab', () => {
    expect(cabPickerRows(LIVE, '1029')).toMatchObject({ manual: '1029', manualKind: 'loco' });
  });

  test('an exact roster cab offers no manual entry', () => {
    expect(cabPickerRows(LIVE, '1800')).toMatchObject({ manual: null, manualKind: null });
  });
});

describe('notable is the explicit flag — category is never consulted', () => {
  const c = cfg({
    locomotives: {
      icons: {},
      units: [
        { unit: '1030', category: 'heritage', notable: true },
        { unit: '1031', category: 'heritage' }, // heritage category, NOT flagged
        { unit: '2000' }, // regular, not notable
        { unit: '2001', notable: true }, // regular category, flagged notable
        { unit: '9619', category: 'work', notable: true }, // work unit, notable
        { unit: '3247', category: 'work' }, // work unit, not notable
      ],
    },
  });

  test('the Notable Units list is exactly the flagged entries', () => {
    expect(notableUnits(c.locomotives).map((u) => u.unit)).toEqual(['1030', '2001', '9619']);
  });

  test('a notable work unit is present, captioned by its category', () => {
    const groups = groupUnitsByCategory(notableUnits(c.locomotives), c.unitCategories);
    expect(groups.map((g) => [g.label, g.units.map((u) => u.unit)])).toEqual([
      ['Heritage livery', ['1030']],
      ['Standard fleet livery', ['2001']],
      ['Work / non-revenue power', ['9619']],
    ]);
  });

  test('a regular-category unit that is not flagged is absent', () => {
    expect(notableUnits(c.locomotives).some((u) => u.unit === '2000')).toBe(false);
    expect(notableUnits(c.locomotives).some((u) => u.unit === '1031')).toBe(false);
  });

  test('the notable-only filter keeps flagged units and the cabs they are paired to', () => {
    // 1030 (notable) on cab 1800; 2000 (regular) on cab 1801; 9619 self-registers.
    const labels = notableLabels({ '1030': ['1800'], '2000': ['1801'] }, c.locomotives);
    expect(labels.has('1800')).toBe(true); // cab carrying a notable unit
    expect(labels.has('1801')).toBe(false); // paired, but to a regular unit
    expect(labels.has('9619')).toBe(true); // notable work unit under its own number
    expect(labels.has('2000')).toBe(false); // regular loco under its own number
    expect(labels.has('3247')).toBe(false); // work category alone is not notable
    expect(labels.has('1031')).toBe(false); // heritage category alone is not notable
  });

  test('a regular unit sharing a cab with a notable one is kept (same consist)', () => {
    const labels = notableLabels({ '1030': ['1800'], '2000': ['1800'] }, c.locomotives);
    expect(labels.has('2000')).toBe(true);
  });

  test('the live roster: 19 notable today, none of them inferred', () => {
    expect(notableUnits(LIVE.locomotives)).toHaveLength(
      fixture.locomotives.units.filter((u) => (u as { notable?: boolean }).notable === true).length,
    );
  });
});

describe('Units tab list', () => {
  test('all locomotives, grouped by category in server order, none lost', () => {
    const groups = groupUnitsByCategory(LIVE.locomotives, LIVE.unitCategories);
    expect(groups.flatMap((g) => g.units)).toHaveLength(116);
    expect(groups.map((g) => g.category)).toEqual(['heritage', 'commemorative', 'lease', 'regular', 'work']);
    // Retired stays last within its group.
    const regular = groups.find((g) => g.category === 'regular')!.units;
    expect(regular[regular.length - 1]).toMatchObject({ unit: '1073', retired: true });
  });

  test('search by number and by model', () => {
    expect(searchUnits(LIVE.locomotives, '203').map((u) => u.unit)).toEqual(
      expect.arrayContaining(['2030', '2039']),
    );
    expect(searchUnits(LIVE.locomotives, 'hsp').every((u) => u.model === 'HSP46')).toBe(true);
    expect(searchUnits(LIVE.locomotives, 'hsp')).toHaveLength(40);
    expect(searchUnits(LIVE.locomotives, '  ')).toBe(LIVE.locomotives);
  });

  test('an unknown category sorts last but is never dropped', () => {
    const c = cfg({ locomotives: { icons: {}, units: [{ unit: '1', category: 'zzz' }, { unit: '2' }] } });
    const groups = groupUnitsByCategory(c.locomotives, c.unitCategories);
    expect(groups.map((g) => g.category)).toEqual(['regular', 'zzz']);
    expect(groups[1].label).toBe('zzz');
  });
});
